/**
 * @file useSettingsEscape.ts
 * @description 设置页 Escape 全局监听：确认框 > 其他模态对话框 > 关闭设置界面。
 */

import { useEffect } from "react";
import { decideSettingsEscape } from "@md-editor/app-ui/settings";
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
      if (action === "cancel-confirmation") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        resolvePendingConfirmation("cancel");
        return;
      }
      // 搜索清词等页面级拦截器优先于关闭设置；录键输入框 / 输入法组字 / 模态框由共享仲裁忽略。
      const decision = decideSettingsEscape(event);
      if (decision === "ignore") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (decision === "handled") return;
      closeSettings();
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [closeSettings, hasPendingConfirmation, resolvePendingConfirmation]);
}
