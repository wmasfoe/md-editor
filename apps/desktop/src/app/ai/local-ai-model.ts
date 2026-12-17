import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { safeUnlisten } from "../../desktop/safe-unlisten";
import {
  mayLogTaskContent,
  type LocalInferenceBridge,
  type LocalInferenceRequest,
} from "@md-editor/ai";
import {
  BUILTIN_LOCAL_MODELS,
  DEFAULT_LOCAL_MODEL_ID,
  LOCAL_AI_MODEL_PROGRESS_EVENT,
  toLocalAiModelCommandStatus,
  type LocalAiModelCommandStatus,
  type SystemSpecs,
} from "./local-ai-model-state";
import { getLocalAiErrorCode } from "./local-ai-runtime-state";

export type { LocalAiModelCommandStatus, SystemSpecs } from "./local-ai-model-state";
export {
  BUILTIN_LOCAL_MODELS,
  formatSystemSpecsLabel,
  getRecommendedModelId,
  mergeLocalAiModelStatus,
} from "./local-ai-model-state";

/**
 * 桌面端原生本地模型推理桥接函数，对齐 `@md-editor/ai` 的 LocalInferenceBridge 依赖倒置契约。
 * 支持与前端 AbortSignal 深度联动，在用户持续输入导致旧请求废弃时，主动向 Rust 端发送 cancel 指令。
 */
/** 用户侧本地推理（续写、纠错、提炼）发出时的订阅者；风格学习据此判断本地模型是否仍在使用 */
const localAiUseListeners = new Set<() => void>();

export function onLocalAiUse(listener: () => void): () => void {
  localAiUseListeners.add(listener);
  return () => localAiUseListeners.delete(listener);
}

export const desktopLocalAiBridge: LocalInferenceBridge = async (
  request: LocalInferenceRequest,
  bridgeOptions?: { readonly signal?: AbortSignal },
): Promise<string> => {
  const requestId =
    request.requestId || `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const requestWithOptions = {
    ...request,
    requestId,
  };
  if (request.task !== "style-analysis") {
    for (const listener of localAiUseListeners) listener();
  }

  const signal = bridgeOptions?.signal;
  if (signal?.aborted) {
    throw new Error("AI 请求已取消。");
  }

  const abortHandler = () => {
    // 立即通知 Rust 侧强行中断底层 TCP 通信与 llama-server slot 生成，杜绝无意义任务堆积
    void invoke("cancel_local_ai_request", { requestId }).catch(() => {});
  };

  if (signal) {
    signal.addEventListener("abort", abortHandler, { once: true });
  }

  try {
    const result = await desktopLocalAiInvokeImpl("request_local_ai_continuation", {
      options: requestWithOptions,
    });
    return typeof result === "string" ? result : String(result ?? "");
  } finally {
    if (signal) {
      signal.removeEventListener("abort", abortHandler);
    }
  }
};

export const desktopLocalAiInvokeImpl = async (
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> => {
  if (!isTauri()) {
    throw new Error("Web 预览模式不支持本地模型推理，请在桌面端使用。");
  }
  const isDev = import.meta.env.DEV;
  const isCompletion = command === "request_local_ai_continuation";
  const startTime = isDev && isCompletion ? performance.now() : 0;

  const options = (args?.options as Record<string, unknown>) || {};
  const task = String(options.task ?? "unknown");
  // 风格学习的提示词与输出来自用户历史文章，dev 日志也只记录长度与耗时。
  const mayLogContent = mayLogTaskContent(task);
  const taskLabel =
    task === "gec"
      ? "【阶段 1：语法修复审校 (GEC)】"
      : task === "completion"
        ? "【阶段 2：行内续写补全 (FIM)】"
        : `【综合分析 (${task})】`;

  if (isDev && isCompletion) {
    console.groupCollapsed(`🤖 [Local LLM 发起请求] ${taskLabel}`);
    console.log("模型 ID:", options.modelId);
    console.log("任务类型 (Task):", task);
    console.log("停用词 (Stop Tokens):", options.stop);
    console.log(
      "输入 Prompt:",
      mayLogContent ? (options.messages ?? options.rawPrompt ?? "") : "[正文已隐藏]",
    );
    console.groupEnd();
  }

  try {
    const result = await invoke(command, args);

    if (isDev && isCompletion) {
      const elapsedMs = (performance.now() - startTime).toFixed(1);
      console.group(`✨ [Local LLM 响应结果] ${taskLabel} (${elapsedMs}ms)`);
      console.log(
        "【LLM 原样返回 (Raw Output)】:\n",
        mayLogContent ? result : `[正文已隐藏，${String(result ?? "").length} 字符]`,
      );
      console.debug("调用详情:", {
        modelId: options.modelId,
        task,
        elapsedMs: `${elapsedMs}ms`,
      });
      console.groupEnd();
    }

    return result;
  } catch (rawError) {
    const elapsedMs = isDev && isCompletion ? (performance.now() - startTime).toFixed(1) : "0";
    const errorMessage =
      typeof rawError === "string"
        ? rawError
        : rawError instanceof Error
          ? rawError.message
          : typeof rawError === "object" && rawError !== null && "message" in rawError
            ? String((rawError as { message: unknown }).message)
            : String(rawError);

    if (isDev && isCompletion) {
      console.group(`❌ [Local LLM 请求失败] ${taskLabel} (${elapsedMs}ms)`);
      console.error("错误详情:", rawError);
      console.debug("调用参数:", {
        command,
        modelId: options.modelId,
        task,
        args: mayLogContent ? args : "[正文已隐藏]",
      });
      console.groupEnd();
    }

    // 始终归一化包装为标准 Error 对象，并保留结构化错误码（如 local-ai-runtime-*），
    // 供调用方按 code 分支处理而不做文案匹配。
    const structuredCode = getLocalAiErrorCode(rawError);
    const normalizedError = new Error(errorMessage, { cause: rawError }) as Error & {
      code?: string;
    };
    if (structuredCode) {
      normalizedError.code = structuredCode;
    }
    throw normalizedError;
  }
};

export async function readSystemSpecs(): Promise<SystemSpecs | null> {
  if (!isTauri()) {
    return {
      totalMemoryBytes: 16 * 1024 * 1024 * 1024,
      cpuArch: "aarch64",
      os: "macos",
      cpuCores: 8,
    };
  }

  try {
    return await invoke<SystemSpecs>("get_system_specs");
  } catch (error) {
    console.warn("读取系统硬件配置失败", error);
    return null;
  }
}

export async function readLocalAiModelStatus(
  modelId = DEFAULT_LOCAL_MODEL_ID,
): Promise<LocalAiModelCommandStatus> {
  if (!isTauri()) {
    return toLocalAiModelCommandStatus({ modelId });
  }

  return toLocalAiModelCommandStatus(
    await invoke<Partial<LocalAiModelCommandStatus>>("get_local_ai_model_status", { modelId }),
  );
}

export async function readAllLocalAiModelsStatus(): Promise<LocalAiModelCommandStatus[]> {
  if (!isTauri()) {
    return BUILTIN_LOCAL_MODELS.map((descriptor) =>
      toLocalAiModelCommandStatus({
        modelId: descriptor.id,
        displayName: descriptor.displayName,
        isAvailableTier: descriptor.isAvailable,
        totalBytes: descriptor.downloadSizeBytes,
      }),
    );
  }

  try {
    const statuses = await invoke<Array<Partial<LocalAiModelCommandStatus>>>(
      "get_all_local_ai_models_status",
    );
    return statuses.map((status) => toLocalAiModelCommandStatus(status));
  } catch {
    const fallback = await readLocalAiModelStatus(DEFAULT_LOCAL_MODEL_ID);
    return [fallback];
  }
}

export async function checkLocalAiModelsRemoteUpdate(): Promise<LocalAiModelCommandStatus[]> {
  if (!isTauri()) {
    return readAllLocalAiModelsStatus();
  }

  try {
    const statuses = await invoke<Array<Partial<LocalAiModelCommandStatus>>>(
      "check_local_ai_model_updates",
    );
    return statuses.map((status) => toLocalAiModelCommandStatus(status));
  } catch {
    return readAllLocalAiModelsStatus();
  }
}

export async function downloadLocalAiModel(
  modelId = DEFAULT_LOCAL_MODEL_ID,
): Promise<LocalAiModelCommandStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持下载本地模型，请在桌面端使用。");
  }

  return toLocalAiModelCommandStatus(
    await invoke<Partial<LocalAiModelCommandStatus>>("download_local_ai_model", { modelId }),
  );
}

export async function cancelLocalAiModelDownload(
  modelId = DEFAULT_LOCAL_MODEL_ID,
): Promise<LocalAiModelCommandStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持取消本地模型下载，请在桌面端使用。");
  }

  return toLocalAiModelCommandStatus(
    await invoke<Partial<LocalAiModelCommandStatus>>("cancel_local_ai_model_download", { modelId }),
  );
}

export async function deleteLocalAiModel(
  modelId = DEFAULT_LOCAL_MODEL_ID,
): Promise<LocalAiModelCommandStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持删除本地模型，请在桌面端使用。");
  }

  return toLocalAiModelCommandStatus(
    await invoke<Partial<LocalAiModelCommandStatus>>("delete_local_ai_model", { modelId }),
  );
}

export function listenToLocalAiModelProgress(
  handler: (status: LocalAiModelCommandStatus) => void,
): (() => void) | undefined {
  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;

  if (!isTauri()) {
    return undefined;
  }

  void listen<Partial<LocalAiModelCommandStatus>>(LOCAL_AI_MODEL_PROGRESS_EVENT, (event) => {
    handler(toLocalAiModelCommandStatus(event.payload));
  })
    .then((dispose) => {
      if (disposed) {
        safeUnlisten(dispose);
        return;
      }
      unlisten = dispose;
    })
    .catch((err: unknown) => {
      console.debug("[tauri] listen to local ai model progress failed:", err);
    });

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
  };
}
