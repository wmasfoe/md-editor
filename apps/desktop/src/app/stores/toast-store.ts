import { create } from "zustand";

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface ToastState {
  readonly id: number;
  readonly message: string;
  readonly tone?: "error";
  /** 可选的单个操作（例如“撤销”）；点击后立即关闭提示 */
  readonly action?: ToastAction;
  /** 自定义展示时长；缺省沿用编辑器 toast 的默认值。 */
  readonly durationMs?: number;
}

export interface ToastStore {
  toast: ToastState | null;
  showToast: (message: string | null, action?: ToastAction, durationMs?: number) => void;
  showErrorToast: (message: string) => void;
}

// toast 用 id 强制同文案也能重新触发展示动画；自增避免同一毫秒内替换时撞 id。
let toastSequence = 0;
export const useToastStore = create<ToastStore>((set) => ({
  toast: null,
  showErrorToast: (message) => set({ toast: { id: ++toastSequence, message, tone: "error" } }),
  showToast: (message, action, durationMs) => {
    if (!message) {
      set({ toast: null });
      return;
    }

    set({
      toast: {
        id: (toastSequence += 1),
        message,
        ...(action ? { action } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      },
    });
  },
}));
