import type { DocumentState } from "./types/document.ts";
import type { DocumentSaveCheckpoint, SaveOutcome } from "./types/save.ts";

// executeDocumentSave 需要返回状态机实际读到的结果。只在同步结算调用期间共享这个槽，
// 由状态机先验证检查点身份，避免高层提前触发无效、重复或已过代请求的 getter。
const executions = new WeakMap<DocumentSaveCheckpoint, { outcome: SaveOutcome }>();

export function settleExecution(
  document: DocumentState,
  checkpoint: DocumentSaveCheckpoint,
  outcome: SaveOutcome,
) {
  const execution = { outcome };
  executions.set(checkpoint, execution);
  try {
    const settlement = document.settleSave(checkpoint, outcome);
    return { settlement, outcome: execution.outcome };
  } finally {
    executions.delete(checkpoint);
  }
}

/** 只读取所选分支的字段，包括原型和不可枚举属性。不要把宿主访问器带到提交阶段。 */
function readOutcome(input: SaveOutcome): SaveOutcome {
  const { status } = input;
  switch (status) {
    case "succeeded": {
      const { commit, filePath, version, warnings } = input;
      return {
        status,
        commit,
        filePath,
        ...(version === undefined ? {} : { version }),
        warnings: Array.from(warnings, ({ code, message }) => ({ code, message })),
      };
    }
    case "indeterminate": {
      const { commit, candidatePath, errorCode, verificationRequired } = input;
      return {
        status,
        commit,
        ...(candidatePath === undefined ? {} : { candidatePath }),
        errorCode,
        verificationRequired,
      };
    }
    case "conflict": {
      const { commit, reason, filePath } = input;
      return { status, commit, reason, filePath };
    }
    case "cancelled": {
      const { commit, phase, reason } = input;
      return { status, commit, phase, reason };
    }
    case "failed": {
      const { commit, phase, errorCode } = input;
      return { status, commit, phase, errorCode };
    }
    case "superseded-before-commit": {
      const { commit, runtimeSequence, supersededByRuntimeSequence } = input;
      return { status, commit, runtimeSequence, supersededByRuntimeSequence };
    }
    default:
      throw new TypeError("Unrecognized save outcome.");
  }
}

/** 传输失败或结果无法读取时，不能证明写入没有发生。 */
export function uncertainSaveOutcome(
  checkpoint: DocumentSaveCheckpoint,
  error: unknown,
): SaveOutcome {
  let errorCode: string;
  try {
    errorCode = error instanceof Error ? error.message : String(error);
  } catch {
    // 异常本身也可能来自宿主对象，读取错误信息失败不能让请求悬空。
    errorCode = "SAVE_OUTCOME_UNREADABLE";
  }
  const { destination } = checkpoint;
  return {
    status: "indeterminate",
    commit: "unknown",
    verificationRequired: true,
    ...(destination.kind === "current-path" ? { candidatePath: destination.path } : {}),
    errorCode,
  };
}

export function captureSaveOutcome(
  checkpoint: DocumentSaveCheckpoint,
  input: SaveOutcome,
): SaveOutcome {
  let outcome: SaveOutcome;
  try {
    outcome = readOutcome(input);
  } catch (error) {
    outcome = uncertainSaveOutcome(checkpoint, error);
  }
  const execution = executions.get(checkpoint);
  if (execution) execution.outcome = outcome;
  return outcome;
}
