/**
 * @fileoverview 设置界面的 Escape 优先级仲裁。
 *
 * 设置窗口/弹窗（桌面 SettingsDialog、共享 SettingsShell、Web/uTools 弹窗）都以
 * window capture 监听 Escape 关闭自身。页面内的局部语义（如快捷键搜索框清词）需要
 * 在「关闭设置」之前截获同一次按键，因此用模块级小栈登记拦截器：
 *
 * - 按键处于输入法组字、带修饰键、焦点在录键输入框、或已有模态确认框打开时，忽略本次 Esc；
 * - 否则从最新登记的拦截器开始询问，任一个返回 true 即视为已处理（清词），不关闭设置；
 * - 没有拦截器处理才关闭设置。
 *
 * 拦截器清单在快捷键面板卸载时自动注销，跨标签页切换不会残留。
 */

import { isComposingKeyboardEvent } from "../../keyboard";

export type SettingsEscapeInterceptor = (event: KeyboardEvent) => boolean;

const escapeInterceptors = new Set<SettingsEscapeInterceptor>();

/** 登记 Escape 拦截器；返回注销函数。 */
export function registerSettingsEscapeInterceptor(
  interceptor: SettingsEscapeInterceptor,
): () => void {
  escapeInterceptors.add(interceptor);
  return () => {
    escapeInterceptors.delete(interceptor);
  };
}

/** 仅测试使用：清空所有拦截器，避免用例之间串扰。 */
export function resetSettingsEscapeInterceptorsForTests(): void {
  escapeInterceptors.clear();
}

/** 判断当前按键是否应原样交给页面控件（不触发设置关闭/清词）。 */
export function shouldIgnoreSettingsEscape(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return true;
  if (isComposingKeyboardEvent(event)) return true;

  const target = event.target;
  if (
    typeof Element !== "undefined" &&
    target instanceof Element &&
    target.closest("[data-settings-shortcut-input]") !== null
  ) {
    return true;
  }

  // 确认框等 aria-modal 对话框打开时由对话框自己处理 Esc（例如取消重置全部）。
  if (
    typeof document !== "undefined" &&
    document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]') !== null
  ) {
    return true;
  }

  return false;
}

export type SettingsEscapeDecision = "ignore" | "handled" | "close";

/** 统一判定 Esc：忽略 / 被页面拦截器处理 / 关闭设置。 */
export function decideSettingsEscape(event: KeyboardEvent): SettingsEscapeDecision {
  if (event.key !== "Escape") return "ignore";
  if (shouldIgnoreSettingsEscape(event)) return "ignore";
  for (const interceptor of [...escapeInterceptors].toReversed()) {
    if (interceptor(event)) return "handled";
  }
  return "close";
}
