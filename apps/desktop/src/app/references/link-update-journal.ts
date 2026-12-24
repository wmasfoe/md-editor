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
 * 撤销后一律出栈：一笔 journal 只能撤一次，重复撤销是无操作（A9）。
 */

import { normalizePath } from "@md-editor/file-system";
import type { WorkspaceTextEditResult } from "../../types";
import type { LinkUpdateDocumentPorts } from "./link-update-native-port";

/** 一笔 journal 里的一条记录：一个文档改写前后的全文与版本令牌。 */
export interface LinkUpdateJournalEntry {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  /** `true` 表示这条改动只在编辑器 buffer 里（磁盘本来就未变）。 */
  readonly wasOpen: boolean;
  /** 磁盘写入前的版本令牌（诊断用）。 */
  readonly beforeVersion?: string;
  /** 磁盘写入后的版本令牌；撤销时作为 `expectedVersion`，防止覆盖外部改动。 */
  readonly afterVersion?: string;
}

/** 撤销需要的宿主端口（与 apply 共用同一批端口）。 */
export type LinkUpdateUndoPorts = Pick<
  LinkUpdateDocumentPorts,
  "getOpenDocument" | "writeClosedDocuments" | "applyOpenDocument" | "markDocumentsChanged"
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
  readonly undoLast: (ports: LinkUpdateUndoPorts) => Promise<LinkUpdateUndoResult | null>;
  /** 清空整栈（换工作区 / 断开连接）。 */
  readonly clear: () => void;
}

/** 单条写入的尝试结果：冲突与失败要分开，撤销的文案不同。 */
type WriteAttempt = { readonly ok: true } | { readonly ok: false; readonly conflict: boolean };

/**
 * 创建会话内的撤销栈。
 *
 * 只存在内存里：撤销跨应用重启无效（PRD 明确列为非目标）。
 */
export function createLinkUpdateJournal(): LinkUpdateJournal {
  const batches: LinkUpdateJournalEntry[][] = [];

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

    undoLast: async (ports) => {
      // 先出栈：即便后续步骤抛错，这笔 journal 也不会被重复消费。
      const batch = batches.pop();
      if (!batch) return null;

      const restored: string[] = [];
      const conflicts: string[] = [];
      const failed: string[] = [];

      // 打开文档：只恢复 buffer，并且只在 buffer 仍是「我们写下的内容」时恢复。
      const open = ports.getOpenDocument();
      const openPath = open ? normalizePath(open.path) : null;
      const closedEntries: LinkUpdateJournalEntry[] = [];
      for (const entry of batch) {
        if (!entry.wasOpen) {
          closedEntries.push(entry);
          continue;
        }
        if (!open || openPath !== normalizePath(entry.path)) {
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
          status = await ports.applyOpenDocument(entry.before);
        } catch (error) {
          console.debug(
            `[link-update] 撤销时写入 buffer 失败：${entry.path}（${error instanceof Error ? error.message : String(error)}）`,
          );
          status = "skipped";
        }
        if (status !== "applied") {
          conflicts.push(entry.path);
          continue;
        }
        restored.push(entry.path);
      }

      // 没有写入后令牌的条目无法证明磁盘未被外部改动：跳过比盲目覆盖安全。
      const restorable: { readonly entry: LinkUpdateJournalEntry; readonly baseline: string }[] =
        [];
      for (const entry of closedEntries) {
        if (entry.afterVersion) restorable.push({ entry, baseline: entry.afterVersion });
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
        const batchAttempt = await tryWrite(ports, payloads);
        if (batchAttempt.ok) {
          restored.push(...restorable.map(({ entry }) => entry.path));
        } else {
          // 整批被拒（例如某个文件已被移走）：逐条重试，把有问题的文件隔离出来。
          for (const [index, { entry }] of restorable.entries()) {
            const attempt = await tryWrite(ports, [payloads[index]!]);
            if (attempt.ok) restored.push(entry.path);
            else if (attempt.conflict) conflicts.push(entry.path);
            else failed.push(entry.path);
          }
        }
      }

      if (restored.length > 0) ports.markDocumentsChanged(restored);
      // 写入阶段失败（非冲突）说明文件内容仍是我们写下的 after：把这几条放回栈顶，
      // 用户重试撤销时只重试失败项，不会重复恢复已经成功的文件。
      if (failed.length > 0) {
        const failedSet = new Set(failed);
        batches.push(batch.filter((entry) => failedSet.has(entry.path)));
      }
      return { entries: batch.length, restored, conflicts, failed };
    },

    clear: () => {
      batches.length = 0;
    },
  };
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
): Promise<WriteAttempt> {
  let result: WorkspaceTextEditResult;
  try {
    result = await ports.writeClosedDocuments(payloads);
  } catch (error) {
    console.debug(
      `[link-update] 撤销写入失败：${error instanceof Error ? error.message : String(error)}`,
    );
    return { ok: false, conflict: false };
  }
  if (!result.failure) return { ok: true };
  console.debug(`[link-update] 撤销跳过 ${result.failure.path}：${result.failure.code}`);
  return { ok: false, conflict: isConflictFailure(result.failure.phase, result.failure.code) };
}

/** 基线不一致或目标已消失属于「冲突」，其余属于「失败」。 */
function isConflictFailure(phase: string, code: string): boolean {
  return phase === "conflict" || code === "target-missing" || code === "read-failed:not-found";
}
