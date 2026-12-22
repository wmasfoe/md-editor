/**
 * @file useSettingsEscape.ts
 * @description 设置页 Escape 全局监听：确认框 > 其他模态对话框 > 关闭设置界面。
 */

import { useEffect } from "react";
import { isComposingKeyboardEvent } from "../../lib/keyboard";
import { resolveSettingsEscapeAction } from "./settings-escape";

export interface UseSettingsEscapeOptions {
  readonly hasPendingConfirmation: boolean;
  readonly resolvePendingConfirmation: (choice: "cancel") => void;
  readonly closeSettings: () => void;
}

export function useSettingsEscape({
  hasPendingConfirmation,
  resolvePendingConfirmation,
  closeSettings,
}: UseSettingsEscapeOptions): void {
  useEffect(() => {
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        isComposingKeyboardEvent(event)
      ) {
        return;
      }
      const action = resolveSettingsEscapeAction({
        hasPendingConfirmation,
        hasOpenModalDialog: document.querySelector('[role="dialog"][aria-modal="true"]') !== null,
      });
      if (action === "ignore") return;
      // 同一 window 上的 SettingsShell capture 监听若先执行并已 preventDefault 关闭设置，
      // 这里不再重复调用 closeSettings；反向顺序则由 stopImmediatePropagation 阻断后续监听。
      if (action === "close-settings" && event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (action === "cancel-confirmation") {
        resolvePendingConfirmation("cancel");
        return;
      }
      closeSettings();
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [closeSettings, hasPendingConfirmation, resolvePendingConfirmation]);
}
