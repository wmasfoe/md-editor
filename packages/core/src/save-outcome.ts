import type { DocumentSaveCheckpoint, SaveOutcome, SettleSaveResult } from "./types/save.ts";

// 同版 core 副本只共享协议键。检查点身份仍由状态机私有的 saveStates 校验。
const captureChannel = Symbol.for("@md-editor/core/checkpoint-capture/v1");
type CaptureChannel = WeakMap<DocumentSaveCheckpoint, SaveOutcome | undefined>;

export function freezeSaveCheckpoint(checkpoint: DocumentSaveCheckpoint): DocumentSaveCheckpoint {
  // 非枚举属性不参与宿主序列化。没有同步订阅时，通道不存放任何检查点或结果。
  const channel: CaptureChannel = new WeakMap();
  Object.defineProperty(checkpoint, captureChannel, { value: channel });
  return Object.freeze(checkpoint);
}

function channelFor(
  checkpoint: DocumentSaveCheckpoint,
  expected: "idle" | "subscribed",
): CaptureChannel | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(checkpoint, captureChannel);
    if (!descriptor || descriptor.enumerable || !("value" in descriptor)) return undefined;
    // 仅接受真实弱表，不调用自建检查点上的访问器或同名方法。
    const state = WeakMap.prototype.has.call(descriptor.value, checkpoint) ? "subscribed" : "idle";
    return state === expected ? descriptor.value : undefined;
  } catch {
    // 自建实现无需支持反射或内部通道。
    return undefined;
  }
}

/** 只在公开 settleSave 同步调用期间订阅，宿主可以任意复制其返回值。 */
export function settleWithCapture(
  checkpoint: DocumentSaveCheckpoint,
  settle: () => SettleSaveResult,
): { settlement: SettleSaveResult; captured?: SaveOutcome } {
  const channel = channelFor(checkpoint, "idle");
  if (!channel) return { settlement: settle() };

  WeakMap.prototype.set.call(channel, checkpoint, undefined);
  try {
    const settlement = settle();
    return { settlement, captured: WeakMap.prototype.get.call(channel, checkpoint) };
  } finally {
    WeakMap.prototype.delete.call(channel, checkpoint);
  }
}

/** 仅在内置状态机验证、锁定并裁决本次检查点之后回传实际读取的快照。 */
export function reportSettledOutcome(
  checkpoint: DocumentSaveCheckpoint,
  outcome: SaveOutcome,
): void {
  const channel = channelFor(checkpoint, "subscribed");
  if (channel) WeakMap.prototype.set.call(channel, checkpoint, outcome);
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
        ...(version !== undefined || Object.hasOwn(input, "version") ? { version } : {}),
        warnings: Array.from(warnings, ({ code, message }) => ({ code, message })),
      };
    }
    case "indeterminate": {
      const { commit, candidatePath, errorCode, verificationRequired } = input;
      return {
        status,
        commit,
        ...(candidatePath !== undefined || Object.hasOwn(input, "candidatePath")
          ? { candidatePath }
          : {}),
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
  try {
    return readOutcome(input);
  } catch (error) {
    return uncertainSaveOutcome(checkpoint, error);
  }
}
