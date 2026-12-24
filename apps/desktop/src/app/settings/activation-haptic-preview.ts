/**
 * @file activation-haptic-preview.ts
 * @description 设置草稿「开启 AI 时提供触感反馈」的跨窗口实时预览通道。
 *
 * 与操作音效预览同构但仍保持独立设置域：拨动即同步到所有窗口；
 * 取消时由设置控制器把已持久化值再广播一次。
 */

import { emit, listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { setActivationHapticEnabled } from "../haptic/activation-haptic";
import { safeUnlisten } from "../../desktop/safe-unlisten";

export const APP_ACTIVATION_HAPTIC_PREVIEW_EVENT =
  "md-editor-app-activation-haptic-preview-changed";

interface ActivationHapticPreviewPayload {
  readonly enabled: boolean;
}

function normalizePayload(raw: unknown): boolean | null {
  if (typeof raw !== "object" || raw === null) return null;
  const enabled = (raw as { readonly enabled?: unknown }).enabled;
  return typeof enabled === "boolean" ? enabled : null;
}

export function publishActivationHapticPreview(enabled: boolean): void {
  const value = enabled === true;
  setActivationHapticEnabled(value);
  if (isTauri()) {
    void emit<ActivationHapticPreviewPayload>(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, {
      enabled: value,
    }).catch(() => {
      // 跨窗预览失败不阻断本地设置，也不触发任何原生触感调用。
    });
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent<ActivationHapticPreviewPayload>(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, {
        detail: { enabled: value },
      }),
    );
  } catch {
    // 非浏览器环境忽略。
  }
}

export function listenToActivationHapticPreviewChanged(
  handler: (enabled: boolean) => void,
): (() => void) | undefined {
  if (typeof window === "undefined") return undefined;

  if (isTauri()) {
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;
    void listen<unknown>(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, (event) => {
      const enabled = normalizePayload(event.payload);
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
        console.debug("[tauri] listen to activation haptic preview failed:", error);
      });
    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }

  const listener = (event: Event) => {
    const enabled = normalizePayload((event as CustomEvent<unknown>).detail);
    if (enabled !== null) handler(enabled);
  };
  window.addEventListener(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, listener);
  return () => window.removeEventListener(APP_ACTIVATION_HAPTIC_PREVIEW_EVENT, listener);
}
