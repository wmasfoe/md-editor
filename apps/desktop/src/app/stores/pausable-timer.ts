/**
 * @file pausable-timer.ts
 * @module apps/desktop/stores/pausableTimer
 * @description
 * 一次性「自动放弃」计时器的可暂停版本。
 *
 * 为什么单独成一个模块：提示类入口（链接修复入口）需要在**悬停/键盘焦点**期间
 * 暂停自动收起，并在离开后在**剩余时间**上继续。这条需求同时出现在两条计时路径上
 * （呈现层自己的视觉倒计时、宿主判断「用户是否已放弃」的放弃计时器）——
 * 后者住在 store 里，如果没有一个可复用原语，就会被写成三段互相牵制的模块级状态。
 *
 * 语义：
 * - `arm(delay, onExpire)`：重新计时（先清掉上一次，避免叠加）；
 * - `pause()`：记住剩余时长并停表；
 * - `resume()`：在剩余时长上继续，回调不变；
 * - `clear()`：彻底作废（含回调），用于「队列已经没了」这类终态。
 *
 * 用注入的 `now/setTimeout/clearTimeout` 让单测能精确控制时间，不必碰真实计时器。
 */
export interface PausableTimer {
  arm(delayMs: number, onExpire: () => void): void;
  pause(): void;
  resume(): void;
  clear(): void;
  /** 当前是否在走表（暂停或未武装时为 false）。 */
  isRunning(): boolean;
}

export interface PausableTimerClock {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

const defaultClock: PausableTimerClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createPausableTimer(clock: PausableTimerClock = defaultClock): PausableTimer {
  let handle: unknown = null;
  let deadline = 0;
  let remainingMs = 0;
  let onExpire: (() => void) | null = null;

  function stop(): void {
    if (handle === null) return;
    clock.clearTimeout(handle);
    handle = null;
  }

  function start(delayMs: number): void {
    deadline = clock.now() + delayMs;
    handle = clock.setTimeout(() => {
      handle = null;
      remainingMs = 0;
      onExpire?.();
    }, delayMs);
  }

  return {
    arm(delayMs, callback) {
      stop();
      onExpire = callback;
      remainingMs = delayMs;
      start(delayMs);
    },
    pause() {
      if (handle === null) return;
      remainingMs = Math.max(0, deadline - clock.now());
      stop();
    },
    resume() {
      if (handle !== null || onExpire === null || remainingMs <= 0) return;
      start(remainingMs);
    },
    clear() {
      stop();
      remainingMs = 0;
      onExpire = null;
    },
    isRunning() {
      return handle !== null;
    },
  };
}
