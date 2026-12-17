/**
 * @file local-ai-runtime.ts
 * @description
 * 桌面端本地推理运行时组件管理的 Tauri 桥接函数，命令与事件名与 Rust 契约保持一致：
 * get_local_ai_runtime_status / check_local_ai_runtime_update / download_local_ai_runtime /
 * cancel_local_ai_runtime_download / delete_local_ai_runtime / local-ai-runtime-progress。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { safeUnlisten } from "../../desktop/safe-unlisten";
import {
  LOCAL_AI_RUNTIME_PROGRESS_EVENT,
  createDefaultLocalAiRuntimeStatus,
  toLocalAiRuntimeStatus,
  type LocalAiRuntimeStatus,
} from "./local-ai-runtime-state";

export type { LocalAiRuntimeStatus, LocalAiRuntimeStatusKind } from "./local-ai-runtime-state";
export { getLocalAiErrorCode } from "./local-ai-error-code";
export { isLocalAiRuntimeReady } from "./local-ai-runtime-ready";
export {
  LOCAL_AI_RUNTIME_PROGRESS_EVENT,
  buildLocalAiRuntimeErrorStatus,
  createDefaultLocalAiRuntimeStatus,
  formatLocalAiErrorMessage,
  isLocalAiRuntimeUnavailableCode,
  isLocalAiRuntimeUnavailableError,
  localAiRuntimeErrorNotice,
  localAiRuntimeErrorTranslationKey,
  toLocalAiRuntimeStatus,
} from "./local-ai-runtime-state";

export async function readLocalAiRuntimeStatus(): Promise<LocalAiRuntimeStatus> {
  if (!isTauri()) {
    return createDefaultLocalAiRuntimeStatus();
  }
  return toLocalAiRuntimeStatus(
    await invoke<Partial<LocalAiRuntimeStatus>>("get_local_ai_runtime_status"),
  );
}

export async function checkLocalAiRuntimeUpdate(): Promise<LocalAiRuntimeStatus> {
  if (!isTauri()) {
    return createDefaultLocalAiRuntimeStatus();
  }
  return toLocalAiRuntimeStatus(
    await invoke<Partial<LocalAiRuntimeStatus>>("check_local_ai_runtime_update"),
  );
}

export async function downloadLocalAiRuntime(): Promise<LocalAiRuntimeStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持下载本地推理运行时，请在桌面端使用。");
  }
  return toLocalAiRuntimeStatus(
    await invoke<Partial<LocalAiRuntimeStatus>>("download_local_ai_runtime"),
  );
}

export async function cancelLocalAiRuntimeDownload(): Promise<LocalAiRuntimeStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持取消本地推理运行时下载，请在桌面端使用。");
  }
  return toLocalAiRuntimeStatus(
    await invoke<Partial<LocalAiRuntimeStatus>>("cancel_local_ai_runtime_download"),
  );
}

export async function deleteLocalAiRuntime(): Promise<LocalAiRuntimeStatus> {
  if (!isTauri()) {
    throw new Error("Web 预览不支持删除本地推理运行时，请在桌面端使用。");
  }
  return toLocalAiRuntimeStatus(
    await invoke<Partial<LocalAiRuntimeStatus>>("delete_local_ai_runtime"),
  );
}

export function listenToLocalAiRuntimeProgress(
  handler: (status: LocalAiRuntimeStatus) => void,
): (() => void) | undefined {
  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;

  if (!isTauri()) {
    return undefined;
  }

  void listen<Partial<LocalAiRuntimeStatus>>(LOCAL_AI_RUNTIME_PROGRESS_EVENT, (event) => {
    handler(toLocalAiRuntimeStatus(event.payload));
  })
    .then((dispose) => {
      if (disposed) {
        safeUnlisten(dispose);
        return;
      }
      unlisten = dispose;
    })
    .catch((error: unknown) => {
      console.debug("[tauri] listen to local ai runtime progress failed:", error);
    });

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
  };
}
