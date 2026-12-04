/** Desktop save adapter and presentation of the platform-independent result. */
import type {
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

export interface DesktopSavePortOptions {
  /**
   * 当前路径保存时交给原生层的期望磁盘版本。
   *
   * 原生层会在原子 rename 之前与磁盘现状比对：内容已变或文件消失时返回 `conflict`，
   * 因此「缓冲区干净时的显式保存」同样受保护，不依赖监听事件是否到达。
   */
  readonly expectedVersionFor?: (filePath: string) => string | undefined;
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
    const destination = withExpectedVersion(checkpoint.destination, options.expectedVersionFor);
    let pending;
    try {
      pending = fileService.enqueueSaveJob({
        jobId: checkpoint.id,
        checkpointSequence: checkpoint.sequence,
        documentGeneration: checkpoint.documentGeneration,
        markdownLf: checkpoint.markdownLf,
        destination,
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

function withExpectedVersion(
  destination: SaveDestination,
  expectedVersionFor: DesktopSavePortOptions["expectedVersionFor"],
): SaveDestination {
  if (destination.kind !== "current-path" || expectedVersionFor === undefined) {
    return destination;
  }
  const expectedVersion = expectedVersionFor(destination.path);
  return expectedVersion === undefined ? destination : { ...destination, expectedVersion };
}

/**
 * 将保存结果转化为国际化 Toast 提示文案。
 *
 * `conflict` 不在这里提示：它是「磁盘已被外部改动」的信号，由外部变更的三向裁决
 * 打开本地化差异审阅，用一条能操作的任务型界面替代一句 toast。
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
    return t("toasts.saveFailed", { error: outcome.errorCode });
  }
  if (settlement.status !== "applied" && settlement.status !== "promoted") {
    return null;
  }

  const warning = outcome.warnings.map((entry) => entry.message).join("；");
  return warning ? t("toasts.saveWarning", { warning }) : null;
}
