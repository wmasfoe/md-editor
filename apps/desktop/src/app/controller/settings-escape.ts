/**
 * @file settings-escape.ts
 * @description 设置页 Escape 键语义优先级：确认框 > 其他模态弹窗 > 关闭/隐藏设置界面。
 */

export type SettingsEscapeAction = "cancel-confirmation" | "ignore" | "close-settings";

export interface SettingsEscapeContext {
  /** 保存前的后台目的地切换确认框当前是否挂起。 */
  readonly hasPendingConfirmation: boolean;
  /** 页面内是否存在其他 aria-modal 对话框（如清理本地数据确认框）。 */
  readonly hasOpenModalDialog: boolean;
}

/**
 * 决定 Escape 应执行的动作：
 * - 挂起确认 Promise 时优先取消确认（避免 Esc 直接热隐藏设置窗）；
 * - 其他模态对话框打开时忽略，由对话框自身处理关闭；
 * - 否则关闭设置界面。
 */
export function resolveSettingsEscapeAction(context: SettingsEscapeContext): SettingsEscapeAction {
  if (context.hasPendingConfirmation) return "cancel-confirmation";
  if (context.hasOpenModalDialog) return "ignore";
  return "close-settings";
}
