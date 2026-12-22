/**
 * @file pointer-gesture.ts
 * @description 区分「真实用户指针点击」与键盘/脚本触发的一次性手势跟踪器。
 *
 * 只在原生 click 之前记录 pointerdown 的可信标记；consume 后立即清空，
 * 超过 1 秒未产生变更自动失效，避免迟到的键盘/脚本动作误用旧指针记录。
 */

export const TRUSTED_POINTER_GESTURE_MAX_AGE_MS = 1000;

export interface TrustedPointerGestureTracker {
  /** 记录 click 捕获事件：必须 isTrusted 且 detail >= 1（指针点击）。 */
  recordClick: (isTrusted: boolean, detail: number) => void;
  cancel: () => void;
  /** 只有可信指针 click 且随后 1 秒内发生 change 才返回 true（只会返回一次）。 */
  consume: () => boolean;
}

export function createTrustedPointerGestureTracker(
  now: () => number = Date.now,
): TrustedPointerGestureTracker {
  let gesture: { readonly trusted: boolean; readonly at: number } | null = null;

  return {
    recordClick(isTrusted, detail) {
      gesture = { trusted: isTrusted === true && Number(detail) >= 1, at: now() };
    },
    cancel() {
      gesture = null;
    },
    consume() {
      const current = gesture;
      gesture = null;
      if (current === null || !current.trusted) return false;
      return now() - current.at <= TRUSTED_POINTER_GESTURE_MAX_AGE_MS;
    },
  };
}
