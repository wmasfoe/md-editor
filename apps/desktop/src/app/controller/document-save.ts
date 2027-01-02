/** Desktop save adapter and presentation of the platform-independent result. */
import type {
  DocumentSaveExecution,
  DocumentSavePort,
  SaveDestination,
  SaveOutcome,
  SettleSaveResult,
} from "@md-editor/core";
import { FileSaveInvariantError, type RuntimeFileService } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";

/** 一次已提交保存的权威信息（用于推进磁盘基线）。 */
export interface CommittedSaveRecord {
  readonly checkpointId: string;
  readonly filePath: string;
  /** 已提交内容的磁盘版本令牌；宿主无法观测时缺省 */
  readonly version?: string;
  /** 本次提交写入磁盘的 Markdown 文本（换行已归一） */
  readonly markdown: string;
}

/** 在创建检查点之前绑定路径和磁盘基线，另存为的最终目标由对话框确认。 */
export function desktopSaveDestination(
  filePath: string | null,
  forceDialog: boolean,
  expectedVersionFor: (filePath: string) => string | undefined,
): SaveDestination {
  if (!filePath) return { kind: "prompt" };
  if (forceDialog) return { kind: "prompt", suggestedPath: filePath };
  const expectedVersion = expectedVersionFor(filePath);
  return {
    kind: "current-path",
    path: filePath,
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
  };
}

export interface DesktopSavePortOptions {
  /**
   * 每次**实际落盘**的保存都回调一次（不论其结算结果是 applied 还是 promoted）。
   *
   * 结算为 `promoted` 时，权威内容来自另一份（更早的）检查点，调用方只能通过这里
   * 找回那份提交的版本令牌，否则基线会退化成「未知」。
   */
  readonly onCommitted?: (record: CommittedSaveRecord) => void;
}

export function createDesktopSavePort(
  fileService: Pick<RuntimeFileService, "enqueueSaveJob">,
  options: DesktopSavePortOptions = {},
): DocumentSavePort {
  return (checkpoint) => {
    let pending;
    try {
      pending = fileService.enqueueSaveJob({
        jobId: checkpoint.id,
        checkpointSequence: checkpoint.sequence,
        documentGeneration: checkpoint.documentGeneration,
        markdownLf: checkpoint.markdownLf,
        destination: checkpoint.destination,
      });
    } catch (error) {
      // These scheduler checks run before a FIFO slot is acquired or any native write begins.
      // Unknown adapter errors still belong to core's conservative indeterminate fallback.
      if (!(error instanceof FileSaveInvariantError)) throw error;
      return {
        status: "failed",
        commit: "not-committed",
        phase: "validation",
        errorCode: error.code,
      };
    }

    return Promise.resolve(pending).then((outcome: SaveOutcome) => {
      if (outcome.status === "succeeded") {
        options.onCommitted?.({
          checkpointId: checkpoint.id,
          filePath: outcome.filePath,
          ...(outcome.version === undefined ? {} : { version: outcome.version }),
          markdown: checkpoint.markdownLf,
        });
      }
      return outcome;
    });
  };
}

/**
 * 结算后「磁盘期望基线」的处置方式。
 *
 * - `adopt`：本次结算确定了权威提交，用它携带的版本令牌推进基线；
 * - `unobservable`：本次结算本该确定权威版本，却找不到那份记录，基线只能退化为不可保护；
 * - `keep`：本次结算没有决定权（等待更高序号），基线保持不动。
 */
export type SettledBaselineDisposition =
  | { readonly kind: "adopt"; readonly record: CommittedSaveRecord }
  | { readonly kind: "unobservable" }
  | { readonly kind: "keep" };

/**
 * 结算后推进基线的处置。
 *
 * 三件事必须一起做，分开写就会漏账：
 * 1. `applied`：本次提交即权威版本，且没有更高序号在等待 —— 其余记录都不可能再被提升
 *    （提升只对「更高序号失败后回落」的更早提交发生），因此整张表必须清空。留着它们
 *    就会每出现一次 `deferred` 结算漏一条永久记录。
 * 2. `promoted`：权威版本来自另一份更早的检查点，用那份记录的令牌，并丢弃它的记录。
 * 3. `deferred`：更高序号还在等待，记录必须留着（之后可能由它接管基线）。
 *
 * @param commits 已提交记录（按检查点 id 索引），本函数会就地清理不再需要的条目
 * @param execution 一次保存的检查点、落盘裁决与结算结果
 */
export function resolveSettledBaseline(
  commits: Map<string, CommittedSaveRecord>,
  execution: DocumentSaveExecution,
): SettledBaselineDisposition {
  const { checkpoint, outcome, settlement } = execution;
  if (outcome.status === "succeeded" && settlement.status === "applied") {
    const record = commits.get(checkpoint.id);
    commits.clear();
    return record ? { kind: "adopt", record } : { kind: "unobservable" };
  }
  if (settlement.status === "promoted") {
    const record = commits.get(settlement.authoritativeCheckpointId);
    commits.delete(settlement.authoritativeCheckpointId);
    commits.delete(checkpoint.id);
    return record ? { kind: "adopt", record } : { kind: "unobservable" };
  }
  if (settlement.status !== "deferred") {
    commits.delete(checkpoint.id);
  }
  return { kind: "keep" };
}

/**
 * 将保存结果转化为国际化 Toast 提示文案。
 *
 * `conflict` 不在这里提示：它是「磁盘已被外部改动」的信号，由外部变更的三向裁决
 * 打开本地化差异审阅，用一条能操作的任务型界面替代一句 toast（裁决本身让路时，
 * 由 `openRejectedSaveReview` 补上一次「磁盘状态未知」的审阅）。
 *
 * @param outcome 底层落盘裁决
 * @param settlement 状态机结算结果
 * @returns 提示文案，若无需提示则返回 null
 */
export function getSaveFeedback(outcome: SaveOutcome, settlement: SettleSaveResult): string | null {
  if (
    outcome.status === "cancelled" ||
    outcome.status === "superseded-before-commit" ||
    outcome.status === "conflict"
  ) {
    return null;
  }
  if (outcome.status === "indeterminate") {
    return t("toasts.saveUncertain");
  }
  if (outcome.status === "failed") {
    if (outcome.errorCode === "save-draft-protection-failed") {
      return t("draftRecovery.checkpointFailed");
    }
    if (outcome.errorCode === "save-target-hard-linked-use-save-as") {
      return t("draftRecovery.hardLinkedSave");
    }
    return t("toasts.saveFailed", {
      error:
        outcome.errorCode === "save-target-locked"
          ? t("documentEditLock.locked")
          : outcome.errorCode,
    });
  }
  if (settlement.status !== "applied" && settlement.status !== "promoted") {
    return null;
  }

  const warning = outcome.warnings.map((entry) => entry.message).join("；");
  return warning ? t("toasts.saveWarning", { warning }) : null;
}
