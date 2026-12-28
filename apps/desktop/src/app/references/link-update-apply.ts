/**
 * @file link-update-apply.ts
 * @description 链接修复计划的**应用**编排（纯编排，全部依赖注入，不做原生调用也不碰 store）。
 *
 * 严格按 PRD §4.4 的顺序执行，因为顺序本身就是数据安全契约：
 * 1. 只处理用户勾选的项（未勾选的不读取、不写入、不计数）；
 * 2. 逐文档读取当前内容（打开文档取 buffer 快照，其余读磁盘并拿到版本令牌）；
 * 3. 用**当前**正文重新抽取引用，按 `kind + rawTarget + occurrence` 匹配计划项
 *    ——匹配不上说明用户已经手改过，丢弃该项而不是按旧偏移硬写；
 * 4. 每个文档内按 `targetRange.from` **降序**替换，一次构建新内容；
 * 5. **先写未打开的磁盘文件**（单次原生批量写，带 `expectedVersion`）；失败即整批回滚，
 *    此时**不推 buffer、不提交 journal**；
 * 6. 磁盘成功后**立即**把磁盘条目写入 journal；随后才对打开文档走外部编辑预留协议，
 *    等待真实的 `settled` 终态：只有终态 `applied`/`noop` 才记录 buffer 条目并计为已修复，
 *    终态 `stale`/`cancelled`/`reconcile-required` 则整篇跳过（磁盘改动保留）并继续。
 *
 * 因此「一次 apply」= 一笔 journal：即使 applyOpenDocument 抛错，磁盘改动也已经可撤销。
 */

import type { MarkdownReference } from "@md-editor/editor";
import { writePathKey } from "../runtime/window-operation-coordinator";
import { inspectRetainedReference, type LinkRetryStatus } from "./link-retry-proof";
import { createLinkWriteAdmission } from "./link-write-admission";
import type {
  WorkspaceTextEditFailure,
  WorkspaceTextEditResult,
  WorkspaceTextEditRollback,
} from "../../types";
import {
  extractReferenceSource,
  type ReferenceExtraction,
  type ReferenceOccurrence,
} from "./reference-extraction";
import type { LinkUpdateJournalEntry } from "./link-update-journal";
import { linkUpdateEditKey, type LinkUpdateEdit, type LinkUpdatePlan } from "./link-update-plan";
import type {
  LinkUpdateBufferApplyStatus,
  LinkUpdateDocumentPorts,
  LinkUpdateOpenDocument,
} from "./link-update-native-port";

/** apply 需要的全部宿主端口（`markDocumentsChanged` 是连接层注入的索引失效端口）。 */
export type LinkUpdateApplyPorts = LinkUpdateDocumentPorts;

/** 一笔 journal 的追加端口（磁盘条目先提交，buffer 条目随后并进同一笔）。 */
export interface LinkUpdateJournalPort {
  /** 提交一笔新的 journal（一次 apply 的第一批条目）。 */
  readonly commit: (entries: readonly LinkUpdateJournalEntry[]) => void;
  /** 把追加条目并入最近提交的那一笔。 */
  readonly append: (entries: readonly LinkUpdateJournalEntry[]) => void;
}

/** 一次 apply 的统计。 */
export interface LinkUpdateApplyStats {
  /** 实际写入的处数（磁盘 + buffer）。 */
  readonly fixed: number;
  /** 因文档已消失或当前内容已不匹配而丢弃的处数。 */
  readonly dropped: number;
  /** 因编辑器返回 stale/queued 而整篇跳过的**文档**数。 */
  readonly stale: number;
  /** 上述被跳过文档里未进入 buffer 的**处**数。 */
  readonly bufferSkipped: number;
  readonly lockedDocuments?: number;
  readonly lockedEdits?: number;
  /** 磁盘写入失败并触发了回滚。 */
  readonly rolledBack: boolean;
  readonly alreadyCompliant?: number;
}

/** apply 结果：统计 + 失败详情（成功时 `failure`/`rollback` 均为 `null`）。 */
export interface LinkUpdateApplyOutcome {
  readonly stats: LinkUpdateApplyStats;
  readonly failure: WorkspaceTextEditFailure | null;
  readonly rollback: WorkspaceTextEditRollback | null;
  readonly lockedEditIds?: ReadonlySet<string>;
  readonly appliedEditIds?: ReadonlySet<string>;
  readonly retryStatuses?: ReadonlyMap<string, LinkRetryStatus>;
}

export interface ApplyLinkUpdatePlanInput {
  readonly plan: LinkUpdatePlan;
  /** 用户在清单里勾选的计划项 id（`linkUpdateEditKey`）；省略表示全选。 */
  readonly selectedEditIds?: ReadonlySet<string>;
  readonly ports: LinkUpdateApplyPorts;
  readonly journal: LinkUpdateJournalPort;
  readonly signal?: AbortSignal;
  readonly admission?: ReturnType<typeof createLinkWriteAdmission>;
  readonly requestOpenDocument?: LinkUpdateOpenDocument | null;
  readonly retryWorkspaceRoot?: string;
}

/** 一个文档的处理状态：当前内容、基线版本与匹配后的替换。 */
interface PreparedDocument {
  readonly path: string;
  readonly sourcePath: string;
  readonly wasOpen: boolean;
  /** 处理前的正文（journal 的 `before`）。 */
  readonly before: string;
  /** 处理后的正文。 */
  readonly after: string;
  /** 磁盘内容版本令牌；打开文档为 `null`。 */
  readonly version: string | null;
  /** 实际生效的替换处数。 */
  readonly matched: number;
  readonly editSignal: AbortSignal | undefined;
  readonly sourceSignal: AbortSignal | undefined;
  readonly matchedEdits: ReadonlySet<string>;
  readonly edits: readonly LinkUpdateEdit[];
}

interface Replacement {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

const EMPTY_STATS: LinkUpdateApplyStats = {
  fixed: 0,
  dropped: 0,
  stale: 0,
  bufferSkipped: 0,
  rolledBack: false,
};

/**
 * 应用一份（已合并的）链接修复计划。
 *
 * 调用方应先把队列里的多个计划用 `mergeLinkUpdatePlans` 合并成一份：同一 `(sourcePath, targetRange)`
 * 只保留 last-plan-wins 的结论，apply 才能在「用户没有手改」的前提下匹配到正确项。
 */
export async function applyLinkUpdatePlan(
  input: ApplyLinkUpdatePlanInput,
): Promise<LinkUpdateApplyOutcome> {
  const { plan, ports, selectedEditIds } = input;
  const chosen = selectedEditIds
    ? plan.edits.filter((edit) => selectedEditIds.has(linkUpdateEditKey(edit)))
    : plan.edits;
  if (chosen.length === 0) return { stats: EMPTY_STATS, failure: null, rollback: null };
  const admission =
    input.admission ??
    createLinkWriteAdmission(
      ports,
      chosen.map(({ sourcePath }) => sourcePath),
    );
  try {
    return await applyAdmittedLinkUpdate(input, chosen, admission);
  } finally {
    if (!input.admission) admission.release();
  }
}

async function applyAdmittedLinkUpdate(
  input: ApplyLinkUpdatePlanInput,
  chosen: readonly LinkUpdateEdit[],
  admission: ReturnType<typeof createLinkWriteAdmission>,
): Promise<LinkUpdateApplyOutcome> {
  const { ports, journal } = input;
  const open =
    input.requestOpenDocument === undefined ? ports.getOpenDocument() : input.requestOpenDocument;
  const grouped = groupEditsByDocument(chosen);
  const locked = new Map<string, readonly LinkUpdateEdit[]>();

  // 步骤 1–3：读取 → 重新抽取 → 匹配 → 逐文档构建新内容。
  const prepared: PreparedDocument[] = [];
  let dropped = 0;
  const retryStatuses =
    input.retryWorkspaceRoot !== undefined ? new Map<string, LinkRetryStatus>() : undefined;
  const confirmations: {
    path: string;
    writePath: string;
    markdown: string;
    version: string | null;
    ids: readonly string[];
    editSignal?: AbortSignal | undefined;
    sourceSignal?: AbortSignal | undefined;
  }[] = [];
  for (const [path, edits] of grouped) {
    const signal = admission.forSource(path);
    if (input.signal?.aborted) return { stats: EMPTY_STATS, failure: null, rollback: null };
    if (signal?.aborted) {
      locked.set(path, edits);
      continue;
    }
    const wasOpen = open !== null && writePathKey(path) === writePathKey(open.path);
    let markdown: string;
    let version: string | null = null;
    let writePath = path;
    let editSignal = signal;
    if (wasOpen) {
      markdown = open!.markdown;
    } else {
      try {
        const read = await ports.readClosedDocument(path);
        if (read.path) {
          writePath = read.path;
          const resolved = admission.resolve(path, writePath);
          editSignal = resolved.signal;
          if (signal?.aborted || editSignal?.aborted || resolved.changed) {
            locked.set(path, edits);
            continue;
          }
        }
        markdown = read.markdown;
        version = read.version;
      } catch (error) {
        // 单个文档读不到（ENOENT / 被上一个计划挪走）：丢弃它的项并计数，不中止整批。
        dropped += edits.length;
        for (const edit of edits) retryStatuses?.set(linkUpdateEditKey(edit), "temporary");
        console.debug(
          `[link-update] 读取文档失败，丢弃该文档的计划项：${path}（${describeError(error)}）`,
        );
        continue;
      }
    }

    const document = await rewriteDocument(
      markdown,
      path,
      edits,
      input.retryWorkspaceRoot,
      retryStatuses,
    );
    if (retryStatuses) {
      const ids = edits
        .map(linkUpdateEditKey)
        .filter((id) => retryStatuses.get(id) === "compliant");
      if (ids.length)
        confirmations.push({
          path,
          writePath,
          markdown,
          version,
          ids,
          editSignal,
          sourceSignal: signal,
        });
    }
    dropped += document.unmatched;
    if (document.replacements === 0) continue;
    prepared.push({
      path: writePath,
      sourcePath: path,
      wasOpen,
      before: markdown,
      after: document.markdown,
      version,
      matched: document.replacements,
      editSignal,
      sourceSignal: signal,
      matchedEdits: document.matchedEdits,
      edits,
    });
  }

  const closed = prepared.filter((document) => {
    if (document.wasOpen) return false;
    if (document.editSignal?.aborted || document.sourceSignal?.aborted) {
      locked.set(document.path, document.edits);
      return false;
    }
    return true;
  });
  const buffers = prepared.filter((document) => document.wasOpen);

  // 步骤 4：先写未打开文件。任一失败即整批回滚，且不再推 buffer、不提交 journal。
  let writtenVersions = new Map<string, string>();
  if (input.signal?.aborted) return { stats: EMPTY_STATS, failure: null, rollback: null };
  const nowOpen = ports.getOpenDocument();
  const openedBeforeWrite = closed.find(
    (document) => nowOpen && writePathKey(nowOpen.path) === writePathKey(document.path),
  );
  const duplicateTarget =
    new Set(closed.map(({ path }) => writePathKey(path))).size !== closed.length;
  if (openedBeforeWrite || duplicateTarget) {
    return {
      stats: { ...EMPTY_STATS, rolledBack: true },
      failure: {
        path: openedBeforeWrite?.path ?? closed[0]!.path,
        phase: "conflict",
        code: duplicateTarget ? "duplicate-source" : "source-opened",
      },
      rollback: null,
    };
  }
  if (closed.length > 0) {
    let result: WorkspaceTextEditResult;
    try {
      result = await ports.writeClosedDocuments(
        closed.map((document) => ({
          path: document.path,
          expectedVersion: document.version,
          markdown: document.after,
        })),
        new Map(
          closed.flatMap(({ path, sourcePath, editSignal, sourceSignal }) => [
            [sourcePath, sourceSignal] as const,
            [path, editSignal] as const,
          ]),
        ),
      );
    } catch (error) {
      // 传输层失败：磁盘状态未知，按整批失败处理（不提交 journal，撤销不猜测）。
      console.debug(`[link-update] 批量写入失败：${describeError(error)}`);
      return {
        stats: { ...EMPTY_STATS, dropped, rolledBack: true },
        failure: { path: closed[0]!.path, phase: "transport", code: describeError(error) },
        rollback: null,
      };
    }

    if (result.failure) {
      // Failed application keeps its existing batch failure semantics. The index
      // still has to reread the native receipt's unrecovered targets.
      const unrecovered = result.rollback?.failed ?? [];
      if (unrecovered.length) ports.markDocumentsChanged(unrecovered);
      console.debug(
        `[link-update] 写入中断并回滚：${result.failure.path}（${result.failure.code}）；` +
          `未恢复 ${unrecovered.length} 个文件`,
      );
      return {
        stats: { ...EMPTY_STATS, dropped, rolledBack: true },
        failure: result.failure,
        rollback: result.rollback,
      };
    }

    writtenVersions = new Map(
      result.applied.map((entry) => [writePathKey(entry.path), entry.version]),
    );
    // 原生回报的是规范化路径（符号链接根/大小写在个别平台会与树路径不同形）。
    // 成功时 `applied` 与写入顺序一一对应，路径没匹配上就按顺序兜底，绝不丢撤销基线。
    closed.forEach((document, index) => {
      if (writtenVersions.has(writePathKey(document.path))) return;
      const positional = result.applied[index];
      if (positional) writtenVersions.set(writePathKey(document.path), positional.version);
    });
  }

  // 步骤 5：磁盘成功后立即提交磁盘条目——即使下一步 buffer 抛错，磁盘改动也已可撤销。
  const diskEntries = closed.map((document) => buildJournalEntry(document, writtenVersions));
  if (diskEntries.length > 0) journal.commit(diskEntries);

  // 步骤 6：再对打开文档走外部编辑协议；stale 则整篇跳过（磁盘改动保留）。
  let stale = 0;
  let bufferSkipped = 0;
  let fixed = closed.reduce((total, document) => total + document.matched, 0);
  const bufferEntries: LinkUpdateJournalEntry[] = [];
  const bufferWritten: PreparedDocument[] = [];
  for (const document of buffers) {
    if (input.signal?.aborted) break;
    if (document.editSignal?.aborted || document.sourceSignal?.aborted) {
      locked.set(document.path, document.edits);
      continue;
    }
    // 读取期间用户可能已经切换文档或继续输入：绝不能把内容写进另一篇文档的 buffer，
    // 也不该覆盖用户刚敲进去的字。只在「还是同一篇、且内容仍是读取时那份」时写入。
    const current = ports.getOpenDocument();
    if (
      !current ||
      writePathKey(current.path) !== writePathKey(document.path) ||
      current.markdown !== document.before ||
      current.generation !== open?.generation ||
      current.contentRevision !== open.contentRevision
    ) {
      stale += 1;
      bufferSkipped += document.matched;
      console.debug(`[link-update] 打开文档已变化，跳过 ${document.matched} 处：${document.path}`);
      continue;
    }

    let status: LinkUpdateBufferApplyStatus;
    try {
      // 端口只在终态返回：组合输入排队时会等到 `settled`，因此这里拿到的一定是结论，
      // 不是「已排队」。已排队绝不能被当成跳过，否则内容稍后落地但 journal 与索引都漏记。
      status = await ports.applyOpenDocument(
        document.after,
        current,
        [document.editSignal, document.sourceSignal, input.signal].filter(
          (signal): signal is AbortSignal => !!signal,
        ),
      );
    } catch (error) {
      // 渲染器抛错等同于 stale：磁盘条目已在 journal 里，buffer 改动不再尝试。
      status = "skipped";
      console.debug(`[link-update] 打开文档写入失败：${document.path}（${describeError(error)}）`);
    }
    if (status !== "applied") {
      if (document.editSignal?.aborted) {
        locked.set(document.path, document.edits);
        continue;
      }
      stale += 1;
      bufferSkipped += document.matched;
      console.debug(`[link-update] 打开文档已变化，跳过 ${document.matched} 处：${document.path}`);
      continue;
    }
    fixed += document.matched;
    bufferWritten.push(document);
    bufferEntries.push({
      ...buildJournalEntry(document, writtenVersions),
      openGeneration: current.generation,
    });
  }
  if (bufferEntries.length > 0) {
    if (diskEntries.length > 0) journal.append(bufferEntries);
    else journal.commit(bufferEntries);
  }

  // 步骤 7：不依赖文件监听间接触发，显式让索引重读这些文档。
  // 只让真正写入的文档失效：stale 的打开文档内容没有变化，不需要重扫。
  const changedPaths = [...closed, ...bufferWritten].map((document) => document.path);
  if (changedPaths.length > 0) ports.markDocumentsChanged(changedPaths);

  let alreadyCompliant = 0;
  for (const item of confirmations) {
    const ownWrite = [...closed, ...bufferWritten].find((entry) => entry.path === item.writePath);
    const current = ports.getOpenDocument();
    let valid = false;
    if (item.version === null) {
      valid =
        !!current &&
        writePathKey(current.path) === writePathKey(item.path) &&
        current.generation === open?.generation &&
        current.contentRevision === open.contentRevision + (ownWrite ? 1 : 0) &&
        current.markdown === (ownWrite?.after ?? item.markdown);
    } else {
      try {
        const read = await ports.readClosedDocument(item.path);
        valid =
          writePathKey(read.path ?? item.path) === writePathKey(item.writePath) &&
          read.version ===
            (ownWrite ? writtenVersions.get(writePathKey(item.writePath)) : item.version) &&
          read.markdown === (ownWrite?.after ?? item.markdown) &&
          writePathKey(ports.getOpenDocument()?.path ?? "") !== writePathKey(item.writePath);
      } catch {
        valid = false;
      }
    }
    const status =
      item.editSignal?.aborted || item.sourceSignal?.aborted
        ? "locked"
        : valid && !input.signal?.aborted
          ? "compliant"
          : "temporary";
    if (status === "compliant") alreadyCompliant += item.ids.length;
    for (const id of item.ids) retryStatuses?.set(id, status);
  }

  const lockedEditIds = new Set(
    [...locked.values()].flatMap((edits) => edits.map(linkUpdateEditKey)),
  );
  return {
    stats: {
      fixed,
      dropped,
      stale,
      bufferSkipped,
      rolledBack: false,
      ...(locked.size ? { lockedDocuments: locked.size, lockedEdits: lockedEditIds.size } : {}),
      ...(alreadyCompliant ? { alreadyCompliant } : {}),
    },
    ...(retryStatuses ? { retryStatuses } : {}),
    ...(locked.size ? { lockedEditIds } : {}),
    appliedEditIds: new Set(
      [...closed, ...bufferWritten].flatMap(({ matchedEdits }) => [...matchedEdits]),
    ),
    failure: null,
    rollback: null,
  };
}

/** 按源文档分组（保持计划里的稳定顺序）。 */
function groupEditsByDocument(edits: readonly LinkUpdateEdit[]): Map<string, LinkUpdateEdit[]> {
  const grouped = new Map<string, LinkUpdateEdit[]>();
  for (const edit of edits) {
    const path = edit.sourcePath;
    const bucket = grouped.get(path);
    if (bucket) bucket.push(edit);
    else grouped.set(path, [edit]);
  }
  return grouped;
}

/**
 * 用**当前**正文重算这个文档的新内容。
 *
 * 匹配身份是 `kind + rawTarget + occurrence`：行号会随编辑漂移，身份不会；
 * 用重新抽取出的 `targetRange`（而不是计划里的旧偏移）替换，才能容忍用户在前面插入过内容。
 */
async function rewriteDocument(
  markdown: string,
  path: string,
  edits: readonly LinkUpdateEdit[],
  retryWorkspaceRoot?: string,
  retryStatuses?: Map<string, LinkRetryStatus>,
): Promise<{
  readonly markdown: string;
  readonly replacements: number;
  readonly unmatched: number;
  readonly matchedEdits: ReadonlySet<string>;
}> {
  const extraction = extractReferenceSource(markdown);
  const replacements = new Map<string, Replacement>();
  const matchedEdits = new Set<string>();
  let unmatched = 0;

  for (const edit of edits) {
    const inspection =
      retryWorkspaceRoot === undefined
        ? null
        : await inspectRetainedReference(edit, markdown, extraction, retryWorkspaceRoot);
    if (inspection && "status" in inspection) {
      retryStatuses?.set(linkUpdateEditKey(edit), inspection.status);
      if (inspection.status !== "compliant") unmatched++;
      continue;
    }
    const reference = inspection?.reference ?? matchReference(extraction, edit);
    if (!reference) {
      unmatched += 1;
      continue;
    }
    const { from, to } = reference.targetRange;
    const key = `${from}:${to}`;
    // 同一段地址（引用式定义与其使用）只应用一次；冲突时**后项覆盖**。
    // 合并后的计划按「先旧计划、后新计划」排序（`mergeLinkUpdatePlans` 按身份去重），
    // first-wins 会把旧目标写进文件并静默丢掉新计划——用户连续移动两次就修错方向。
    replacements.set(key, { from, to, text: edit.newRawTarget });
    matchedEdits.add(linkUpdateEditKey(edit));
  }

  // 降序替换：先改靠后的偏移，前面替换带来的长度变化就不会让自己的偏移失效。
  const ordered = [...replacements.values()].toSorted((left, right) => right.from - left.from);
  let next = markdown;
  for (const replacement of ordered) {
    next = next.slice(0, replacement.from) + replacement.text + next.slice(replacement.to);
  }
  if (ordered.length === 0) console.debug(`[link-update] 文档已无匹配项：${path}`);
  return { markdown: next, replacements: ordered.length, unmatched, matchedEdits };
}

/** 在重新抽取出的引用里找出计划项对应的那一条；身份不唯一时不猜。 */
function matchReference(
  extraction: ReferenceExtraction,
  edit: LinkUpdateEdit,
): MarkdownReference | null {
  let found: MarkdownReference | null = null;
  for (const [index, reference] of extraction.references.entries()) {
    if (reference.kind !== edit.kind) continue;
    if (reference.rawTarget !== edit.rawTarget) continue;
    const occurrence = extraction.occurrences[index];
    // `count` 不参与匹配：同一目标的另一处被删除后，剩下的 ordinals 仍然有效。
    if (!occurrence || !sameOccurrence(occurrence, edit.occurrence)) continue;
    if (found) return null;
    found = reference;
  }
  return found;
}

function sameOccurrence(left: ReferenceOccurrence, right: ReferenceOccurrence): boolean {
  return left.key === right.key && left.ordinal === right.ordinal;
}

/** 一条 journal 条目：写入前/后全文 + 版本令牌（撤销据此校验磁盘未被外部改动）。 */
function buildJournalEntry(
  document: PreparedDocument,
  writtenVersions: ReadonlyMap<string, string>,
): LinkUpdateJournalEntry {
  const afterVersion = writtenVersions.get(writePathKey(document.path));
  if (!document.wasOpen && !afterVersion) {
    // 没有基线就没有安全的撤销：journal 会拒绝恢复这条，留日志便于定位。
    console.debug(`[link-update] 缺少写入后的版本令牌，撤销将跳过该文件：${document.path}`);
  }
  return {
    path: document.path,
    before: document.before,
    after: document.after,
    wasOpen: document.wasOpen,
    editCount: document.matched,
    ...(document.version ? { beforeVersion: document.version } : {}),
    ...(afterVersion ? { afterVersion } : {}),
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
