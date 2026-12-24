/**
 * @file operation-sound-preview.ts
 * @description 设置草稿的「操作音效」跨窗口实时预览通道。
 *
 * 开关拨动即同步到所有窗口（关闭立即停余音并清空待播），不等保存；
 * 取消设置时由设置控制器的回滚路径把已持久化值再广播一次。
 */

import { emit, listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { setOperationSoundEnabled } from "@md-editor/app-ui/sound";
import { safeUnlisten } from "../../desktop/safe-unlisten";

export const APP_OPERATION_SOUND_PREVIEW_EVENT = "md-editor-app-operation-sound-preview-changed";

interface OperationSoundPreviewPayload {
  readonly enabled: boolean;
}

function normalizeOperationSoundPreviewPayload(raw: unknown): boolean | null {
  if (typeof raw !== "object" || raw === null) return null;
  const enabled = (raw as { readonly enabled?: unknown }).enabled;
  return typeof enabled === "boolean" ? enabled : null;
}

function applyLocalPreview(enabled: boolean): void {
  setOperationSoundEnabled(enabled);
}

function publishPreviewEvent(enabled: boolean): void {
  if (isTauri()) {
    void emit<OperationSoundPreviewPayload>(APP_OPERATION_SOUND_PREVIEW_EVENT, { enabled }).catch(
      () => {
        // 跨窗预览失败不阻断本地开关，也不妨碍设置保存。
      },
    );
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent<OperationSoundPreviewPayload>(APP_OPERATION_SOUND_PREVIEW_EVENT, {
        detail: { enabled },
      }),
    );
  } catch {
    // 非浏览器环境忽略。
  }
}

/** 立即应用并广播草稿开关值（关闭时所有窗口都会停余音并清空待播）。 */
export function publishOperationSoundPreview(enabled: boolean): void {
  const value = enabled === true;
  applyLocalPreview(value);
  publishPreviewEvent(value);
}

/** 监听其他窗口发来的操作音效草稿/回滚值。 */
export function listenToOperationSoundPreviewChanged(
  handler: (enabled: boolean) => void,
): (() => void) | undefined {
  if (typeof window === "undefined") return undefined;

  if (isTauri()) {
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;
    void listen<unknown>(APP_OPERATION_SOUND_PREVIEW_EVENT, (event) => {
      const enabled = normalizeOperationSoundPreviewPayload(event.payload);
      if (enabled !== null) handler(enabled);
    })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((error: unknown) => {
        console.debug("[tauri] listen to operation sound preview failed:", error);
      });
    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }

  const listener = (event: Event) => {
    const enabled = normalizeOperationSoundPreviewPayload((event as CustomEvent<unknown>).detail);
    if (enabled !== null) handler(enabled);
  };
  window.addEventListener(APP_OPERATION_SOUND_PREVIEW_EVENT, listener);
  return () => window.removeEventListener(APP_OPERATION_SOUND_PREVIEW_EVENT, listener);
}
