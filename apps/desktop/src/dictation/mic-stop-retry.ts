/**
 * @fileoverview 听写原生 stop 的有限自动重试调度器。
 *
 * 每个会话最多按传入延迟序列自动重发有限次 stop；同一会话同一时刻最多只有
 * 一个计时器。成功或耗尽后由调用方 clear，调度器自身只负责计时器与计数，
 * 不判断静音门状态，也不把任何一次超时视为“已停止”确认。
 */
export interface MicStopRetrySchedulerOptions {
  readonly setTimer: (callback: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly delaysMs: readonly number[];
}

interface RetryState {
  timer: unknown | null;
  nextDelayIndex: number;
}

export class MicStopRetryScheduler {
  readonly #setTimer: MicStopRetrySchedulerOptions["setTimer"];
  readonly #clearTimer: MicStopRetrySchedulerOptions["clearTimer"];
  readonly #delaysMs: readonly number[];
  readonly #states = new Map<object, RetryState>();

  constructor(options: MicStopRetrySchedulerOptions) {
    this.#setTimer = options.setTimer;
    this.#clearTimer = options.clearTimer;
    this.#delaysMs = options.delaysMs;
  }

  /**
   * Schedules the next retry for `session`; duplicate calls while a timer is
   * already armed coalesce. `retry` returns false when the session no longer
   * needs another attempt. Once the delay list is exhausted state is removed.
   */
  schedule(session: object, retry: () => boolean): void {
    let state = this.#states.get(session);
    if (!state) {
      state = { timer: null, nextDelayIndex: 0 };
      this.#states.set(session, state);
    }
    if (state.timer !== null) return;
    const delay = this.#delaysMs[state.nextDelayIndex];
    if (delay === undefined) {
      this.#states.delete(session);
      return;
    }
    state.nextDelayIndex += 1;
    state.timer = this.#setTimer(() => {
      state.timer = null;
      if (this.#states.get(session) !== state) return;
      if (!retry()) {
        this.#states.delete(session);
        return;
      }
      if (this.#states.get(session) === state) this.schedule(session, retry);
    }, delay);
  }

  /** Cancels any armed timer and clears the per-session retry count. */
  clear(session: object): void {
    const state = this.#states.get(session);
    if (!state) return;
    if (state.timer !== null) this.#clearTimer(state.timer);
    this.#states.delete(session);
  }
}
