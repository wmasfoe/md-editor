/**
 * @file link-update-journal.ts
 * @description 链接修复的**会话内撤销栈**（纯编排，端口注入）。
 *
 * 语义（PRD §4.4 撤销）：
 * - 一次「应用」= 一笔 journal。连续两次独立应用是两笔，{@link LinkUpdateJournal.undoLast} 只撤最近一笔；
 * - 打开文档：只有 buffer 内容仍等于当初写入的 `after` 时才恢复 `before`（走同一条外部编辑协议），
 *   否则视为用户又改过，跳过并计入冲突；
 * - 未打开文档：用 `expectedVersion = afterVersion` 批量恢复 `before`。整批被原生拒绝时逐条重试，
 *   把「路径已不存在 / 版本不匹配」隔离成冲突，其余照常恢复；
 * - 撤销不触碰文件位置，也不触发风格学习。
 *
 * 已恢复及冲突条目消费一次；锁定和可重试的失败条目保留在原批次。
 */

import { createLinkWriteAdmission } from "./link-write-admission";
import { writePathKey } from "../runtime/window-operation-coordinator";
import type { WorkspaceTextEditResult } from "../../types";
import type { LinkUpdateDocumentPorts } from "./link-update-native-port";

/** 一笔 journal 里的一条记录：一个文档改写前后的全文与版本令牌。 */
export interface LinkUpdateJournalEntry {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  /** `true` 表示这条改动只在编辑器 buffer 里（磁盘本来就未变）。 */
  readonly wasOpen: boolean;
  readonly openGeneration?: number;
  readonly editCount?: number;
  /** 磁盘写入前的版本令牌（诊断用）。 */
  readonly beforeVersion?: string;
  /** 磁盘写入后的版本令牌；撤销时作为 `expectedVersion`，防止覆盖外部改动。 */
  readonly afterVersion?: string;
}

/** 撤销需要的宿主端口（与 apply 共用同一批端口）。 */
export type LinkUpdateUndoPorts = Pick<
  LinkUpdateDocumentPorts,
  | "getOpenDocument"
  | "getWriteSignal"
  | "captureWrite"
  | "getPathEpoch"
  | "pathChangedSince"
  | "writeClosedDocuments"
  | "applyOpenDocument"
  | "markDocumentsChanged"
>;

/** 一次撤销的结果。 */
export interface LinkUpdateUndoResult {
  /** 这一笔 journal 的条目数。 */
  readonly entries: number;
  /** 已恢复的文档路径。 */
  readonly restored: readonly string[];
  /** 跳过的文档路径：内容已被外部/用户改动，或路径已不存在。 */
  readonly conflicts: readonly string[];
  /** 报告为写入失败的文档路径（传输层或权限问题）。 */
  readonly failed: readonly string[];
  readonly locked?: readonly string[];
  readonly lockedEdits?: number;
  readonly temporarilyBlocked?: readonly string[];
}

export interface LinkUpdateJournal {
  /** 栈里的 journal 笔数。 */
  readonly size: () => number;
  /** 最近一笔（栈顶）的条目；空栈为 `null`。 */
  readonly peek: () => readonly LinkUpdateJournalEntry[] | null;
  /** 提交一笔新的 journal。 */
  readonly commit: (entries: readonly LinkUpdateJournalEntry[]) => void;
  /** 把条目并入最近提交的那一笔（一次 apply 的 buffer 条目追加到磁盘条目之后）。 */
  readonly append: (entries: readonly LinkUpdateJournalEntry[]) => void;
  /** 撤销最近一笔；空栈返回 `null`。 */
  readonly undoLast: (
    ports: LinkUpdateUndoPorts,
    signal?: AbortSignal,
  ) => Promise<LinkUpdateUndoResult | null>;
  /** 清空整栈（换工作区 / 断开连接）。 */
  readonly clear: () => void;
}

/** 单条写入的尝试结果：冲突与失败要分开，撤销的文案不同。 */
type WriteAttempt =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly conflict: boolean;
      readonly uncertain?: boolean;
      readonly confirmed?: ReadonlySet<string>;
    };

/**
 * 创建会话内的撤销栈。
 *
 * 只存在内存里：撤销跨应用重启无效（PRD 明确列为非目标）。
 */
export function createLinkUpdateJournal(): LinkUpdateJournal {
  const batches: LinkUpdateJournalEntry[][] = [];
  let undoing = false;

  return {
    size: () => batches.length,

    peek: () => batches.at(-1) ?? null,

    commit: (entries) => {
      if (entries.length === 0) return;
      batches.push([...entries]);
    },

    append: (entries) => {
      if (entries.length === 0) return;
      const top = batches.at(-1);
      if (top) top.push(...entries);
      else batches.push([...entries]);
    },

    undoLast: async (ports, signal) => {
      const batch = batches.at(-1);
      if (!batch || undoing || signal?.aborted) return null;
      undoing = true;
      const admission = createLinkWriteAdmission(
        ports,
        batch.map(({ path }) => path),
      );
      try {
        const result = await undoBatch(batch, ports, admission, signal);
        if (!result || batches.at(-1) !== batch) return null;
        const retained = new Set([
          ...result.failed,
          ...(result.locked ?? []),
          ...(result.temporarilyBlocked ?? []),
        ]);
        if (retained.size === 0) batches.pop();
        else batch.splice(0, batch.length, ...batch.filter((entry) => retained.has(entry.path)));
        if (result.restored.length > 0) ports.markDocumentsChanged(result.restored);
        return result;
      } finally {
        admission.release();
        undoing = false;
      }
    },

    clear: () => {
      batches.length = 0;
    },
  };
}

async function undoBatch(
  batch: readonly LinkUpdateJournalEntry[],
  ports: LinkUpdateUndoPorts,
  admission: ReturnType<typeof createLinkWriteAdmission>,
  operationSignal?: AbortSignal,
): Promise<LinkUpdateUndoResult | null> {
  const signals = new Map(batch.map(({ path }) => [path, admission.forSource(path)]));

  const restored: string[] = [];
  const conflicts: string[] = [];
  const temporarilyBlocked: string[] = [];
  const failed: string[] = [];
  const locked: string[] = [];

  // 打开文档：只恢复 buffer，并且只在 buffer 仍是「我们写下的内容」时恢复。
  const closedEntries: LinkUpdateJournalEntry[] = [];
  for (const [index, entry] of batch.entries()) {
    if (operationSignal?.aborted) {
      failed.push(...batch.slice(index).map(({ path }) => path));
      break;
    }
    const signal = signals.get(entry.path);
    if (signal?.aborted) {
      locked.push(entry.path);
      continue;
    }
    if (!entry.wasOpen) {
      closedEntries.push(entry);
      continue;
    }
    const open = ports.getOpenDocument();
    if (
      !open ||
      writePathKey(open.path) !== writePathKey(entry.path) ||
      (entry.openGeneration !== undefined && open.generation !== entry.openGeneration)
    ) {
      // 文档已切换/关闭：buffer 不存在，磁盘本来也没被改。
      conflicts.push(entry.path);
      continue;
    }
    if (open.markdown !== entry.after) {
      // 用户又改过 buffer：不能盲目覆盖，跳过并报告。
      conflicts.push(entry.path);
      continue;
    }
    if (entry.before === entry.after) {
      restored.push(entry.path);
      continue;
    }
    let status: "applied" | "skipped";
    try {
      // 端口只在终态返回：组合输入排队时会等到同一 `operationId` 的 `settled`，
      // 已排队不是结论，绝不能在这里被当成冲突跳过。
      status = await ports.applyOpenDocument(
        entry.before,
        open,
        [signal, operationSignal].filter((value): value is AbortSignal => !!value),
      );
    } catch (error) {
      console.debug(
        `[link-update] 撤销时写入 buffer 失败：${entry.path}（${error instanceof Error ? error.message : String(error)}）`,
      );
      failed.push(entry.path);
      continue;
    }
    if (status !== "applied") {
      if (signal?.aborted) locked.push(entry.path);
      else {
        const current = ports.getOpenDocument();
        if (
          current &&
          writePathKey(current.path) === writePathKey(entry.path) &&
          current.generation === open.generation &&
          current.contentRevision === open.contentRevision &&
          current.markdown === entry.after
        )
          failed.push(entry.path);
        else conflicts.push(entry.path);
      }
      continue;
    }
    restored.push(entry.path);
  }

  // 没有写入后令牌的条目无法证明磁盘未被外部改动：跳过比盲目覆盖安全。
  const restorable: { readonly entry: LinkUpdateJournalEntry; readonly baseline: string }[] = [];
  for (const entry of closedEntries) {
    if (operationSignal?.aborted) failed.push(entry.path);
    else if (signals.get(entry.path)?.aborted) locked.push(entry.path);
    else if (openDirty(ports, entry.path)) temporarilyBlocked.push(entry.path);
    else if (entry.afterVersion) restorable.push({ entry, baseline: entry.afterVersion });
    else {
      console.debug(`[link-update] 缺少撤销基线，跳过 ${entry.path}`);
      conflicts.push(entry.path);
    }
  }

  if (restorable.length > 0) {
    const payloads = restorable.map(({ entry, baseline }) => ({
      path: entry.path,
      expectedVersion: baseline,
      markdown: entry.before,
    }));
    // 先整批恢复：路径与应用时一致时这就是一次 IPC。
    const batchAttempt = await tryWrite(ports, payloads, signals);
    if (batchAttempt.ok) {
      restored.push(...restorable.map(({ entry }) => entry.path));
    } else if (batchAttempt.uncertain) {
      for (const { entry } of restorable) {
        if (batchAttempt.confirmed?.has(writePathKey(entry.path))) restored.push(entry.path);
        else failed.push(entry.path);
      }
    } else {
      // 整批被拒（例如某个文件已被移走）：逐条重试，把有问题的文件隔离出来。
      for (const [index, { entry }] of restorable.entries()) {
        if (operationSignal?.aborted) {
          failed.push(...restorable.slice(index).map(({ entry: remaining }) => remaining.path));
          break;
        }
        if (signals.get(entry.path)?.aborted) {
          locked.push(entry.path);
          continue;
        }
        if (openDirty(ports, entry.path)) {
          temporarilyBlocked.push(entry.path);
          continue;
        }
        const attempt = await tryWrite(ports, [payloads[index]!], signals);
        if (attempt.ok || attempt.confirmed?.has(writePathKey(entry.path)))
          restored.push(entry.path);
        else if (attempt.conflict) conflicts.push(entry.path);
        else failed.push(entry.path);
      }
    }
  }
  const lockedPaths = new Set(locked);
  const lockedEdits = batch
    .filter((entry) => lockedPaths.has(entry.path))
    .reduce((count, entry) => count + (entry.editCount ?? 1), 0);
  return {
    entries: batch.length,
    restored,
    conflicts: [...conflicts, ...temporarilyBlocked],
    failed,
    ...(temporarilyBlocked.length ? { temporarilyBlocked } : {}),
    ...(locked.length ? { locked, lockedEdits } : {}),
  };
}

function openDirty(ports: LinkUpdateUndoPorts, path: string): boolean {
  const open = ports.getOpenDocument();
  return !!open?.isDirty && writePathKey(open.path) === writePathKey(path);
}

/**
 * 尝试写入一批恢复内容。
 *
 * 返回「冲突」还是「失败」决定 UI 报告口径：基线不一致/路径缺失是冲突（用户文件优先），
 * 传输层异常或写入阶段错误才是失败。
 */
async function tryWrite(
  ports: LinkUpdateUndoPorts,
  payloads: readonly { path: string; expectedVersion: string | null; markdown: string }[],
  signals: ReadonlyMap<string, AbortSignal | undefined>,
): Promise<WriteAttempt> {
  let result: WorkspaceTextEditResult;
  try {
    result = await ports.writeClosedDocuments(
      payloads,
      new Map(payloads.map(({ path }) => [path, signals.get(path)])),
    );
  } catch (error) {
    console.debug(
      `[link-update] 撤销写入失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, conflict: false, uncertain: true };
  }
  if (!result.failure) return { ok: true };
  console.debug(`[link-update] 撤销跳过 ${result.failure.path}：${result.failure.code}`);
  return {
    ok: false,
    conflict: isConflictFailure(result.failure.phase, result.failure.code),
    uncertain: (result.rollback?.failed.length ?? 0) > 0,
    confirmed: new Set(result.applied.map(({ path }) => writePathKey(path))),
  };
}

/** 基线不一致或目标已消失属于「冲突」，其余属于「失败」。 */
function isConflictFailure(phase: string, code: string): boolean {
  return phase === "conflict" || code === "target-missing" || code === "read-failed:not-found";
}
