import { create } from "zustand";

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

/**
 * 提示入口类型（**显式**声明，不靠翻译后的文案辨认）。
 *
 * - `status`（缺省）：顶部通用通知（保存结果、撤销、失败反馈…）；
 * - `link-repair`：移动 / 改名之后的「链接可修复」入口，走编辑区底部的低对比浮层。
 *
 * 为什么不用文案匹配：四种语言（`zh` / `zh-Hant` / `en` / `ja`）的措辞完全不同，
 * 按文案推断类型会在任何一种语言下悄悄失效，而且无法携带短版文案等结构化信息。
 */
export type ToastKind = "status" | "link-repair";

/** 仅有的两条入口各自需要额外携带的结构信息。 */
export interface ToastVariant {
  readonly kind?: ToastKind;
  /** 空间不足时的短版文案（仅 `link-repair`）；`message` 始终是完整版，用于播报与悬停提示。 */
  readonly shortMessage?: string;
}

export interface ToastState {
  readonly id: number;
  readonly message: string;
  readonly kind?: ToastKind;
  readonly shortMessage?: string;
  /** 可选的单个操作（例如“撤销”）；点击后立即关闭提示 */
  readonly action?: ToastAction;
  /** 自定义展示时长；缺省沿用编辑器 toast 的默认值。 */
  readonly durationMs?: number;
  /**
   * 呈现层写回的暂停态（悬停 / 键盘焦点）。
   *
   * 提示的「自动收起」有两处计时：呈现层自己的视觉倒计时，以及宿主（如链接修复队列）
   * 用它判断「用户是否已放弃」的放弃计时器。暂停必须对两者同时生效，否则鼠标停在
   * 提示上时队列仍会在后台超时清空——入口还在，目标状态却已经没了。
   */
  readonly paused?: boolean;
}

export interface ToastStore {
  toast: ToastState | null;
  showToast: (
    message: string | null,
    action?: ToastAction,
    durationMs?: number,
    variant?: ToastVariant,
  ) => void;
  /**
   * 暂停 / 恢复**指定提示**的倒计时。
   *
   * 必须带 `id`：呈现层的暂停回写会在卸载、替换之后「姗姗来迟」，不带 id 的写入会把
   * 刚刚上屏的新提示错误地标成未暂停（或把它的暂停状态抹掉），让剩余时间重算。
   * 过期 id 的写入直接丢弃，不产生任何状态变更（也就不会惊动订阅方）。
   */
  setToastPaused: (id: number, paused: boolean) => void;
}

// toast 用 id 强制同文案也能重新触发展示动画；自增避免同一毫秒内替换时撞 id。
let toastSequence = 0;
export const useToastStore = create<ToastStore>((set) => ({
  toast: null,
  showToast: (message, action, durationMs, variant) => {
    if (!message) {
      set({ toast: null });
      return;
    }

    set({
      toast: {
        id: (toastSequence += 1),
        message,
        ...(variant?.kind ? { kind: variant.kind } : {}),
        ...(variant?.shortMessage ? { shortMessage: variant.shortMessage } : {}),
        ...(action ? { action } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      },
    });
  },
  setToastPaused: (id, paused) =>
    set((state) => {
      const toast = state.toast;
      // 迟到 / 过期的回写（旧提示的卸载清理）不能改到替换后的新提示。
      if (!toast || toast.id !== id) return state;
      // 同一状态不产生新对象：暂停态可能在每次渲染时被重复写回。
      if ((toast.paused ?? false) === paused) return state;
      return { toast: { ...toast, paused } };
    }),
}));
