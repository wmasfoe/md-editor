/**
 * @file link-update-apply.ts
 * @description 链接修复计划的**应用**编排（纯编排，全部依赖注入，不做原生调用也不碰 store）。
 *
 * 严格按 PRD §4.4 的顺序执行，因为顺序本身就是数据安全契约：
 * 1. 只处理用户勾选的项（未勾选的不读取、不写入、不计数）；
 * 2. 逐文档读取当前内容（打开文档取 buffer 快照，其余读磁盘并拿到版本令牌）；
 * 3. 用**当前**正文重新抽取引用。初次应用按 `kind + rawTarget + occurrence` 匹配，
 *    重试还要证明精确范围及全文基线；已合规的重试项留待最终确认；
 * 4. 每个文档内按 `targetRange.from` **降序**替换，一次构建新内容；
 * 5. **先写未打开的磁盘文件**（单次原生批量写，带 `expectedVersion`）；失败时不推 buffer，
 *    重试只给有明确回执且未被回滚的写入记账；
 * 6. 磁盘成功后**立即**把磁盘条目写入 journal；随后才对打开文档走外部编辑预留协议，
 *    等待真实的 `settled` 终态：只有终态 `applied`/`noop` 才记录 buffer 条目并计为已修复，
 *    终态 `stale`/`cancelled`/`reconcile-required` 则整篇跳过（磁盘改动保留）并继续。
 *
 * 因此「一次 apply」= 一笔 journal：即使 applyOpenDocument 抛错，磁盘改动也已经可撤销。
 */

import type { MarkdownReference } from "@md-editor/editor";
import { writePathKey } from "../runtime/window-operation-coordinator";
import {
  advanceRetryEdits,
  inspectRetainedReference,
  matchesRetryDestination,
  type LinkReplacement,
  type LinkRetryStatus,
} from "./link-retry-proof";
import {
  matchesDiskRevision,
  matchesOpenRevision,
  sourceIsLocked,
  sourceIsOpen,
  type LinkRetrySource,
  type LinkRetryValidation,
} from "./link-retry-settlement";
import { createLinkWriteAdmission } from "./link-write-admission";
import type {
  AppliedWorkspaceTextEdit,
  WorkspaceTextEditFailure,
  WorkspaceTextEditPayload,
  WorkspaceTextEditResult,
  WorkspaceTextEditRollback,
} from "../../types";
import {
  extractReferenceSource,
  referenceRetryDigest,
  type ReferenceExtraction,
  type ReferenceOccurrence,
} from "./reference-extraction";
import type { LinkUpdateJournalEntry } from "./link-update-journal";
import {
  hasReceiptAnomaly,
  linkRollbackIdentityChanges,
  linkWriteRescanPaths,
  matchConfirmedDiskWrites,
  rollbackRestoredKeys,
  type LinkWriteIdentityChange,
} from "./link-write-receipts";
import { type LinkUpdateEdit, type LinkUpdatePlan } from "./link-update-plan";
import { linkUpdateEditKey } from "./link-update-edit-key";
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
  readonly rebaseDiskIdentity?: (change: LinkWriteIdentityChange) => void;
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

/**
 * Pre-write baseline captured when an ordinary apply leaves a source
 * unrecovered or uncertain on disk. Subsequent ordinary applies must prove
 * exact text and target ranges against this baseline instead of matching by
 * `key + ordinal`.
 */
export interface LinkUpdateFrozenSource {
  readonly sourcePath: string;
  readonly path: string;
  readonly before: string;
  readonly matchedRanges: ReadonlyMap<string, MarkdownReference["targetRange"]>;
}

/** apply 结果：统计 + 失败详情（成功时 `failure`/`rollback` 均为 `null`）。 */
export interface LinkUpdateApplyOutcome {
  readonly stats: LinkUpdateApplyStats;
  readonly failure: WorkspaceTextEditFailure | null;
  readonly rollback: WorkspaceTextEditRollback | null;
  readonly lockedEditIds?: ReadonlySet<string>;
  readonly appliedEditIds?: ReadonlySet<string>;
  readonly retryStatuses?: ReadonlyMap<string, LinkRetryStatus>;
  readonly advancedEdits?: ReadonlyMap<LinkUpdateEdit, LinkUpdateEdit>;
  /** Ordinary-apply sources left unrecovered or uncertain on disk. */
  readonly unrecoveredSources?: readonly LinkUpdateFrozenSource[];
  /** Frozen ordinary-apply sources that could not be proved unchanged. */
  readonly reconfirmationRequired?: readonly string[];
  /** Called synchronously at publication, after the caller's await has completed. */
  readonly settleCompliance?: () => ReadonlyMap<string, LinkRetryStatus>;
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
  readonly retry?: LinkRetryValidation;
  readonly retainedEdits?: readonly LinkUpdateEdit[];
  readonly frozenSources?: ReadonlyMap<string, LinkUpdateFrozenSource>;
}

/** 一个文档的处理状态：当前内容、基线版本与匹配后的替换。 */
interface PreparedSource extends LinkRetrySource {
  readonly wasOpen: boolean;
  readonly edits: readonly LinkUpdateEdit[];
}

interface PreparedDocument extends PreparedSource {
  readonly matches: readonly MatchedReference[];
}

interface RewrittenDocument extends PreparedDocument {
  /** 处理后的正文。 */
  readonly after: string;
  /** 实际生效的替换处数。 */
  readonly matched: number;
  readonly matchedEdits: ReadonlySet<string>;
  readonly replacements: readonly LinkReplacement[];
}

interface MatchedReference {
  readonly edit: LinkUpdateEdit;
  readonly range: MarkdownReference["targetRange"];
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
  const { ports, journal, retry } = input;
  const open =
    input.requestOpenDocument === undefined ? ports.getOpenDocument() : input.requestOpenDocument;
  const grouped = groupEditsByDocument(chosen);
  const locked = new Map<string, readonly LinkUpdateEdit[]>();

  // 步骤 1–3：读取 → 重新抽取 → 匹配 → 逐文档构建新内容。
  const prepared: PreparedDocument[] = [];
  let dropped = 0;
  const retryStatuses = retry ? new Map<string, LinkRetryStatus>() : undefined;
  const confirmations: PreparedSource[] = [];
  const unverifiedFrozen: string[] = [];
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
    let identity: string | undefined;
    let writePath = path;
    let editSignal = signal;
    if (wasOpen) {
      markdown = open!.markdown;
    } else {
      try {
        const read = await ports.readClosedDocument(path);
        if (retry && (!read.path || !read.version)) {
          for (const edit of edits) retryStatuses?.set(linkUpdateEditKey(edit), "temporary");
          continue;
        }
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
        identity = read.identity;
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

    const source: PreparedSource = {
      path: writePath,
      sourcePath: path,
      wasOpen,
      before: markdown,
      version,
      ...(identity !== undefined ? { identity } : {}),
      editSignal,
      sourceSignal: signal,
      edits,
    };
    const frozen = !retry
      ? (input.frozenSources?.get(writePathKey(path)) ??
        input.frozenSources?.get(writePathKey(writePath)))
      : undefined;
    if (frozen) {
      const verified = verifyFrozenSource(source, frozen);
      if (!verified) {
        unverifiedFrozen.push(source.path);
        continue;
      }
      if (verified.length) prepared.push({ ...source, matches: verified });
      continue;
    }
    const document = await matchDocument(source, retry, retryStatuses);
    if (document.compliant.length) confirmations.push({ ...source, edits: document.compliant });
    dropped += document.unmatched;
    if (document.matches.length) prepared.push({ ...source, matches: document.matches });
  }

  if (unverifiedFrozen.length > 0) {
    return {
      stats: { ...EMPTY_STATS, rolledBack: true },
      failure: {
        path: unverifiedFrozen[0]!,
        phase: "reconfirm",
        code: "unrecovered-source-requires-reconfirmation",
      },
      rollback: null,
      reconfirmationRequired: unverifiedFrozen,
    };
  }

  const closedSources = prepared.filter((document) => !document.wasOpen);
  const diskStillMatches = new Set<PreparedDocument>();
  if (retry) {
    for (const document of closedSources) {
      if (await matchesDiskRevision(ports, document)) diskStillMatches.add(document);
    }
  }
  const diskDestinations =
    retry && closedSources.length
      ? await retry.checkDestinations(
          closedSources.flatMap(({ matches }) => matches.map(({ edit }) => edit)),
        )
      : undefined;
  const closed = closedSources.flatMap((document) => {
    if (sourceIsLocked(document)) {
      locked.set(document.path, document.edits);
      return [];
    }
    const rewritten = rewriteDocument(
      document,
      retry,
      retryStatuses,
      diskDestinations,
      !retry ||
        (diskStillMatches.has(document) && !sourceIsOpen(document, ports.getOpenDocument())),
    );
    return rewritten ? [rewritten] : [];
  });
  const buffers = prepared.filter((document) => document.wasOpen);

  // 步骤 4：先写未打开文件。失败或回执异常时停止后续 buffer 写入与免写消费，
  // 磁盘账只采信经规范路径与身份校验的唯一回执，绝不按位置兜底。
  let writtenReceipts: ReadonlyMap<string, AppliedWorkspaceTextEdit> = new Map();
  let diskRescanPaths: readonly string[] = [];
  if (input.signal?.aborted) return { stats: EMPTY_STATS, failure: null, rollback: null };
  const nowOpen = ports.getOpenDocument();
  const openedBeforeWrite = closed.find((document) => sourceIsOpen(document, nowOpen));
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
  let diskFailure: WorkspaceTextEditFailure | null = null;
  let diskRollback: WorkspaceTextEditRollback | null = null;
  if (closed.length > 0) {
    const payloads: WorkspaceTextEditPayload[] = closed.map((document) => ({
      path: document.path,
      ...(document.sourcePath !== document.path ? { sourcePath: document.sourcePath } : {}),
      ...(document.identity ? { expectedIdentity: document.identity } : {}),
      expectedVersion: document.version,
      markdown: document.after,
    }));
    let result: WorkspaceTextEditResult;
    try {
      result = await ports.writeClosedDocuments(
        payloads,
        new Map(
          closed.flatMap(({ path, sourcePath, editSignal, sourceSignal }) => [
            [sourcePath, sourceSignal] as const,
            [path, editSignal] as const,
          ]),
        ),
      );
    } catch (error) {
      // 传输层失败：磁盘状态未知，重扫请求内路径，按整批失败处理（不提交 journal，撤销不猜测）。
      console.debug(`[link-update] 批量写入失败：${describeError(error)}`);
      ports.markDocumentsChanged(closed.map(({ path }) => path));
      if (retry) {
        for (const document of closed) {
          for (const { edit } of document.matches)
            retryStatuses?.set(linkUpdateEditKey(edit), "temporary");
        }
      }
      return {
        stats: { ...EMPTY_STATS, dropped, rolledBack: true },
        failure: { path: closed[0]!.path, phase: "transport", code: describeError(error) },
        rollback: null,
        ...(retryStatuses ? { retryStatuses } : {}),
        unrecoveredSources: closed.map(toFrozenSource),
      };
    }

    // 在普通失败提前返回和锁定重试分流之前，先用唯一且版本匹配的恢复回执衔接相邻旧历史。
    for (const change of linkRollbackIdentityChanges(payloads, result.rollback, result.applied)) {
      journal.rebaseDiskIdentity?.(change);
    }

    const confirmed = matchConfirmedDiskWrites(payloads, result);
    const completeSuccess = !result.failure && !hasReceiptAnomaly(payloads, result, confirmed);
    diskRescanPaths = linkWriteRescanPaths(payloads, result);

    if (!retry && !completeSuccess) {
      // Failed ordinary application keeps A6/A6b semantics (fixed=0, queue retained,
      // no new undo batch, no open-buffer writes), rescans only request-scoped
      // unrecovered/uncertain paths, and freezes those sources for exact re-verification.
      if (diskRescanPaths.length) ports.markDocumentsChanged(diskRescanPaths);
      const failure = result.failure ?? {
        path:
          closed.find((document) => !confirmed.has(writePathKey(document.path)))?.path ??
          closed[0]!.path,
        phase: "receipt",
        code: "unconfirmed-workspace-write",
      };
      const unrecoveredSources = collectOrdinaryUnrecoveredSources(closed, result, !result.failure);
      console.debug(
        `[link-update] 写入中断并回滚：${failure.path}（${failure.code}）；` +
          `未恢复或不确定 ${unrecoveredSources.length} 个文件`,
      );
      return {
        stats: { ...EMPTY_STATS, dropped, rolledBack: true },
        failure,
        rollback: result.rollback,
        ...(unrecoveredSources.length ? { unrecoveredSources } : {}),
      };
    }

    diskFailure =
      result.failure ??
      (completeSuccess
        ? null
        : {
            path:
              closed.find((document) => !confirmed.has(writePathKey(document.path)))?.path ??
              closed[0]!.path,
            phase: "receipt",
            code: "unconfirmed-workspace-write",
          });
    diskRollback = result.rollback;
    writtenReceipts = confirmed;
  }

  // 步骤 5：磁盘成功后立即提交磁盘条目——即使下一步 buffer 抛错，磁盘改动也已可撤销。
  const diskWritten = retry
    ? closed.filter((document) => {
        if (writtenReceipts.has(writePathKey(document.path))) return true;
        for (const { edit } of document.matches)
          retryStatuses?.set(linkUpdateEditKey(edit), "temporary");
        return false;
      })
    : closed;
  const diskEntries = diskWritten.map((document) =>
    buildJournalEntry(document, writtenReceipts.get(writePathKey(document.path))),
  );
  if (diskEntries.length > 0) journal.commit(diskEntries);

  // 步骤 6：再对打开文档走外部编辑协议；stale 则整篇跳过（磁盘改动保留）。
  let stale = 0;
  let bufferSkipped = 0;
  let fixed = diskWritten.reduce((total, document) => total + document.matched, 0);
  const bufferEntries: LinkUpdateJournalEntry[] = [];
  const bufferWritten: RewrittenDocument[] = [];
  for (const source of diskFailure ? [] : buffers) {
    const destinations = retry
      ? await retry.checkDestinations(source.matches.map(({ edit }) => edit))
      : undefined;
    if (input.signal?.aborted) break;
    if (sourceIsLocked(source)) {
      locked.set(source.path, source.edits);
      continue;
    }
    const document = rewriteDocument(source, retry, retryStatuses, destinations, true);
    if (!document) continue;
    // 读取期间用户可能已经切换文档或继续输入：绝不能把内容写进另一篇文档的 buffer，
    // 也不该覆盖用户刚敲进去的字。只在「还是同一篇、且内容仍是读取时那份」时写入。
    const current = ports.getOpenDocument();
    if (!current || !matchesOpenRevision(document, current, open)) {
      stale += 1;
      bufferSkipped += document.matched;
      console.debug(`[link-update] 打开文档已变化，跳过 ${document.matched} 处：${document.path}`);
      continue;
    }

    const intent = retry ? new AbortController() : undefined;
    const unsubscribe = retry?.subscribe(() => {
      if (
        document.matches.some(
          ({ edit }) =>
            document.matchedEdits.has(linkUpdateEditKey(edit)) && !retry.isCurrent(edit),
        )
      )
        intent?.abort();
    });
    let status: LinkUpdateBufferApplyStatus;
    try {
      // 端口只在终态返回：组合输入排队时会等到 `settled`，因此这里拿到的一定是结论，
      // 不是「已排队」。已排队绝不能被当成跳过，否则内容稍后落地但 journal 与索引都漏记。
      status = await ports.applyOpenDocument(
        document.after,
        current,
        [document.editSignal, document.sourceSignal, input.signal, intent?.signal].filter(
          (signal): signal is AbortSignal => !!signal,
        ),
      );
    } catch (error) {
      // 渲染器抛错等同于 stale：磁盘条目已在 journal 里，buffer 改动不再尝试。
      status = "skipped";
      console.debug(`[link-update] 打开文档写入失败：${document.path}（${describeError(error)}）`);
    } finally {
      unsubscribe?.();
    }
    if (status !== "applied") {
      if (sourceIsLocked(document)) {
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
      ...buildJournalEntry(document),
      openGeneration: current.generation,
    });
  }
  if (bufferEntries.length > 0) {
    if (diskEntries.length > 0) journal.append(bufferEntries);
    else journal.commit(bufferEntries);
  }

  // 步骤 7：不依赖文件监听间接触发，显式让索引重读这些文档。
  // 只让真正写入或结果不明/回滚失败的请求内文档失效：stale 的打开文档内容没有变化，不需要重扫。
  const changedPaths = [
    ...new Set([
      ...diskRescanPaths,
      ...diskWritten.map(({ path }) => path),
      ...bufferWritten.map(({ path }) => path),
    ]),
  ];
  if (changedPaths.length > 0) ports.markDocumentsChanged(changedPaths);

  const written = [...diskWritten, ...bufferWritten];
  const advancedEdits = new Map<LinkUpdateEdit, LinkUpdateEdit>();
  if (input.retainedEdits?.length) {
    for (const document of written) {
      if (!document.wasOpen && !writtenReceipts.has(writePathKey(document.path))) continue;
      const edits = input.retainedEdits.filter(
        ({ sourcePath }) => sourcePath === document.sourcePath,
      );
      for (const [before, after] of await advanceRetryEdits(
        edits,
        document.before,
        document.after,
        document.replacements,
      ))
        advancedEdits.set(before, after);
    }
  }

  const settleCompliance =
    retry && !diskFailure && confirmations.length
      ? await prepareCompliance(
          confirmations,
          ports,
          retry,
          open,
          written,
          writtenReceipts,
          input.signal,
        )
      : undefined;
  const lockedEditIds = new Set(
    [...locked.values()].flatMap((edits) => edits.map(linkUpdateEditKey)),
  );
  return {
    stats: {
      fixed,
      dropped,
      stale,
      bufferSkipped,
      rolledBack: !!diskFailure,
      ...(locked.size ? { lockedDocuments: locked.size, lockedEdits: lockedEditIds.size } : {}),
    },
    ...(retryStatuses ? { retryStatuses } : {}),
    ...(advancedEdits.size ? { advancedEdits } : {}),
    ...(settleCompliance ? { settleCompliance } : {}),
    ...(locked.size ? { lockedEditIds } : {}),
    appliedEditIds: new Set(written.flatMap(({ matchedEdits }) => [...matchedEdits])),
    failure: diskFailure,
    rollback: diskRollback,
  };
}

async function prepareCompliance(
  sources: readonly PreparedSource[],
  ports: LinkUpdateDocumentPorts,
  retry: LinkRetryValidation,
  open: LinkUpdateOpenDocument | null,
  written: readonly RewrittenDocument[],
  writtenReceipts: ReadonlyMap<string, AppliedWorkspaceTextEdit>,
  signal: AbortSignal | undefined,
) {
  const receipts: {
    readonly source: PreparedSource;
    readonly ownWrite: RewrittenDocument | undefined;
    readonly safeEdits: ReadonlySet<LinkUpdateEdit>;
    readonly diskMatches: boolean;
  }[] = [];
  const sourceCounts = new Map<string, number>();
  for (const source of sources) {
    const key = writePathKey(source.path);
    sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1);
    const ownWrite = written.find((entry) => entry.sourcePath === source.sourcePath);
    // A shared range can change while another row is being checked. Require the
    // final text to still satisfy that compliant row if this operation wrote it.
    const safeEdits = ownWrite
      ? source.edits.filter(
          (edit) =>
            !ownWrite.replacements.some(
              ({ from, to }) => from <= edit.targetRange.from && to > edit.targetRange.from,
            ),
        )
      : source.edits;
    const ownReceipt = ownWrite ? writtenReceipts.get(key) : undefined;
    const diskMatches =
      source.wasOpen ||
      (await matchesDiskRevision(
        ports,
        source,
        ownWrite?.after ?? source.before,
        ownWrite ? (ownReceipt?.version ?? null) : source.version,
        ownWrite ? ownReceipt?.identity : source.identity,
      ));
    receipts.push({ source, ownWrite, safeEdits: new Set(safeEdits), diskMatches });
  }
  const destinations = await retry.checkDestinations(sources.flatMap(({ edits }) => edits));
  return () => {
    const statuses = new Map<string, LinkRetryStatus>();
    const current = ports.getOpenDocument();
    for (const { source, ownWrite, safeEdits, diskMatches } of receipts) {
      const uniqueSource = sourceCounts.get(writePathKey(source.path)) === 1;
      const validSource = source.wasOpen
        ? matchesOpenRevision(source, current, open, ownWrite?.after)
        : diskMatches && !sourceIsOpen(source, current);
      for (const edit of source.edits) {
        const status = sourceIsLocked(source)
          ? "locked"
          : signal?.aborted ||
              !validSource ||
              !uniqueSource ||
              !safeEdits.has(edit) ||
              !retry.isCurrent(edit)
            ? "temporary"
            : (destinations.get(edit) ?? "compliant");
        statuses.set(linkUpdateEditKey(edit), status);
      }
    }
    return statuses;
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
async function matchDocument(
  document: PreparedSource,
  retry?: LinkRetryValidation,
  retryStatuses?: Map<string, LinkRetryStatus>,
) {
  const { before: markdown, sourcePath, edits } = document;
  const extraction = extractReferenceSource(markdown);
  const digest = retry ? referenceRetryDigest(markdown) : undefined;
  const matches: MatchedReference[] = [];
  const compliant: LinkUpdateEdit[] = [];
  let unmatched = 0;

  for (const edit of edits) {
    const inspection = retry
      ? await inspectRetainedReference(edit, markdown, extraction, retry.workspaceRoot, digest)
      : null;
    if (inspection && "status" in inspection) {
      if (inspection.status === "compliant") compliant.push(edit);
      else {
        retryStatuses?.set(linkUpdateEditKey(edit), inspection.status);
        unmatched++;
      }
      continue;
    }
    const reference = inspection?.reference ?? matchReference(extraction, edit);
    if (!reference) {
      unmatched += 1;
      continue;
    }
    matches.push({ edit, range: reference.targetRange });
  }
  if (!matches.length && !compliant.length)
    console.debug(`[link-update] 文档已无匹配项：${sourcePath}`);
  return { matches, compliant, unmatched };
}

function rewriteDocument(
  document: PreparedDocument,
  retry: LinkRetryValidation | undefined,
  statuses: Map<string, LinkRetryStatus> | undefined,
  unavailable: ReadonlyMap<LinkUpdateEdit, LinkRetryStatus> | undefined,
  sourceMatches: boolean,
): RewrittenDocument | null {
  const groups = new Map<number, MatchedReference[]>();
  for (const match of document.matches) {
    const { edit, range } = match;
    const status =
      !sourceMatches || (retry && !retry.isCurrent(edit))
        ? "temporary"
        : (unavailable?.get(edit) ??
          (retry && !matchesRetryDestination(edit, edit.newRawTarget, retry.workspaceRoot)
            ? "unverified"
            : undefined));
    if (status) statuses?.set(linkUpdateEditKey(edit), status);
    else {
      const group = groups.get(range.from);
      if (group) group.push(match);
      else groups.set(range.from, [match]);
    }
  }
  const matchedEdits = new Set<string>();
  const replacements: LinkReplacement[] = [];
  let after = document.before;
  // Shared definitions have one physical replacement. Only rows that agree with
  // the actual winning replacement can be consumed by that write receipt.
  for (const group of [...groups.values()].toSorted(
    (a, b) => b[0]!.range.from - a[0]!.range.from,
  )) {
    const { edit: winner, range } = group.at(-1)!;
    if (group.some((match) => match.range.to !== range.to)) {
      for (const { edit } of group) statuses?.set(linkUpdateEditKey(edit), "unverified");
      continue;
    }
    replacements.push({ ...range, text: winner.newRawTarget });
    after = after.slice(0, range.from) + winner.newRawTarget + after.slice(range.to);
    for (const { edit } of group) {
      const key = linkUpdateEditKey(edit);
      if (
        edit.newRawTarget === winner.newRawTarget &&
        writePathKey(edit.newAbsolute) === writePathKey(winner.newAbsolute)
      )
        matchedEdits.add(key);
      else statuses?.set(key, "unverified");
    }
  }
  return replacements.length
    ? { ...document, after, matched: replacements.length, matchedEdits, replacements }
    : null;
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

function toFrozenSource(document: RewrittenDocument): LinkUpdateFrozenSource {
  return {
    sourcePath: document.sourcePath,
    path: document.path,
    before: document.before,
    matchedRanges: new Map(
      document.matches.map(({ edit, range }) => [linkUpdateEditKey(edit), range] as const),
    ),
  };
}

function collectOrdinaryUnrecoveredSources(
  closed: readonly RewrittenDocument[],
  result: WorkspaceTextEditResult,
  receiptAnomaly: boolean,
): readonly LinkUpdateFrozenSource[] {
  if (
    receiptAnomaly ||
    (result.failure &&
      !result.rollback &&
      result.failure.phase !== "conflict" &&
      result.failure.phase !== "admission")
  ) {
    return closed.map(toFrozenSource);
  }
  const failed = new Set((result.rollback?.failed ?? []).map(writePathKey));
  const applied = new Set(result.applied.map((receipt) => writePathKey(receipt.path)));
  const restored = new Set((result.rollback?.restored ?? []).map(writePathKey));
  const restoredEdits = rollbackRestoredKeys(result.rollback);
  return closed
    .filter((document) => {
      const key = writePathKey(document.path);
      return failed.has(key) || applied.has(key) || (restoredEdits.has(key) && !restored.has(key));
    })
    .map(toFrozenSource);
}

/**
 * Frozen ordinary-apply sources must prove exact pre-write text and exact
 * target ranges; never fall back to `key + ordinal`.
 */
function verifyFrozenSource(
  source: PreparedSource,
  frozen: LinkUpdateFrozenSource,
): readonly MatchedReference[] | null {
  if (source.before !== frozen.before) return null;
  const extraction = extractReferenceSource(source.before);
  const matches: MatchedReference[] = [];
  for (const edit of source.edits) {
    const expectedRange = frozen.matchedRanges.get(linkUpdateEditKey(edit)) ?? edit.targetRange;
    const reference = matchExactReferenceAtRange(extraction, edit, expectedRange);
    if (!reference) return null;
    matches.push({ edit, range: reference.targetRange });
  }
  return matches;
}

function matchExactReferenceAtRange(
  extraction: ReferenceExtraction,
  edit: LinkUpdateEdit,
  expectedRange: MarkdownReference["targetRange"],
): MarkdownReference | null {
  let found: MarkdownReference | null = null;
  for (const [index, reference] of extraction.references.entries()) {
    if (reference.kind !== edit.kind) continue;
    if (reference.rawTarget !== edit.rawTarget) continue;
    if (
      reference.targetRange.from !== expectedRange.from ||
      reference.targetRange.to !== expectedRange.to
    )
      continue;
    const occurrence = extraction.occurrences[index];
    if (!occurrence || !sameOccurrence(occurrence, edit.occurrence)) continue;
    if (found) return null;
    found = reference;
  }
  return found;
}

/** 一条 journal 条目：写入前/后全文 + 版本令牌（撤销据此校验磁盘未被外部改动）。 */
function buildJournalEntry(
  document: RewrittenDocument,
  receipt?: AppliedWorkspaceTextEdit,
): LinkUpdateJournalEntry {
  return {
    path: receipt?.path ?? document.path,
    before: document.before,
    after: document.after,
    wasOpen: document.wasOpen,
    editCount: document.matched,
    ...(document.version ? { beforeVersion: document.version } : {}),
    ...(document.identity ? { beforeIdentity: document.identity } : {}),
    ...(receipt
      ? {
          afterVersion: receipt.version,
          ...(receipt.identity ? { afterIdentity: receipt.identity } : {}),
        }
      : {}),
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
