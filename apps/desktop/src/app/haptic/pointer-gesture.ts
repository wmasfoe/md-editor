/**
 * @file pointer-gesture.ts
 * @description 区分「真实用户指针点击」与「键盘/脚本/转发事件」的一次性手势跟踪器。
 *
 * 一次可信指针交互必须由同一 label 上的主指针 pointerdown 起始，并由后续
 * isTrusted 且 detail >= 1 的 click 确认。WebKit 点击 label 文字会先派发
 * detail=1 的 click，再转发 detail=0 的 label/input click；detail=0 不得覆盖
 * 已确认的手势。键盘、脚本、取消、失焦、超时与后续手势都不得沿用旧记录。
 */

export const TRUSTED_POINTER_GESTURE_MAX_AGE_MS = 1000;

export interface TrustedPointerGestureTracker {
  /** 记录同一控件上的 pointerdown；只有 isTrusted、主键（button=0）且主指针才有效。 */
  recordPointerDown: (isTrusted: boolean, button: number, isPrimary: boolean) => void;
  /**
   * 记录 click 捕获事件。只有先前已有可信 pointerdown、且本次 isTrusted && detail >= 1
   * 才确认指针点击；detail=0 的转发 click 保持已确认手势或清理未确认的候选。
   */
  recordClick: (isTrusted: boolean, detail: number) => void;
  /**
   * 控件自身 blur（例如已聚焦开关在点击 label 文字时先于 click 失焦）在本次主指针
   * pointerdown 尚未确认前不得清除候选；无待确认 pointerdown 时按取消处理。
   */
  recordBlur: () => void;
  cancel: () => void;
  /** 只有已确认的可信指针点击且 1 秒内发生 change 才返回 true，并立即消费。 */
  consume: () => boolean;
}

export function createTrustedPointerGestureTracker(
  now: () => number = Date.now,
): TrustedPointerGestureTracker {
  let pointerDown: { readonly trusted: boolean; readonly at: number } | null = null;
  let gesture: { readonly trusted: boolean; readonly at: number } | null = null;

  const cancel = () => {
    pointerDown = null;
    gesture = null;
  };

  return {
    recordPointerDown(isTrusted, button, isPrimary) {
      gesture = null;
      pointerDown =
        isTrusted === true && Number(button) === 0 && isPrimary === true
          ? { trusted: true, at: now() }
          : null;
    },
    recordClick(isTrusted, detail) {
      if (isTrusted !== true) {
        cancel();
        return;
      }
      const clickDetail = Number(detail);
      if (!Number.isFinite(clickDetail) || clickDetail < 1) {
        // keyboard activation and WebKit's forwarded label/input click use detail=0.
        // Preserve an already confirmed pointer click, otherwise drop a stale down.
        if (gesture === null) pointerDown = null;
        return;
      }
      // A label activation can dispatch multiple trusted detail>=1 clicks
      // (e.g. Chromium clicks the inner span and then forwards a click to the
      // input). Keep the gesture already confirmed by this single pointerdown.
      if (gesture !== null) return;
      const down = pointerDown;
      pointerDown = null;
      const current = now();
      if (!down || current - down.at > TRUSTED_POINTER_GESTURE_MAX_AGE_MS) {
        gesture = null;
        return;
      }
      gesture = { trusted: true, at: current };
    },
    recordBlur() {
      if (pointerDown !== null) return;
      cancel();
    },
    cancel,
    consume() {
      const current = gesture;
      cancel();
      if (current === null || !current.trusted) return false;
      return now() - current.at <= TRUSTED_POINTER_GESTURE_MAX_AGE_MS;
    },
  };
}
