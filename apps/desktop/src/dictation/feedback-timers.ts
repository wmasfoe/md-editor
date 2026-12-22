/**
 * @fileoverview 瞬时反馈的计时器簿记。
 *
 * 把隐藏与「就绪提示」两类计时器从会话控制器里拆出来：每个计时器都是单次的，
 * 一旦有新状态覆盖就立刻清除，并在回调里再校验当前状态，因此迟到的回调是 no-op。
 */
import type { DictationFailureCode, DictationPhase } from "./types.ts";
import type { DictationViewState } from "./view-state.ts";

export interface FeedbackTimerDeps {
  readonly setTimer: (callback: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly emit: (patch: Partial<DictationViewState>) => void;
  readonly hasSession: () => boolean;
  readonly getPhase: () => DictationPhase;
}

export class DictationFeedbackTimers {
  readonly #deps: FeedbackTimerDeps;
  #hideTimer: unknown = null;

  constructor(deps: FeedbackTimerDeps) {
    this.#deps = deps;
  }

  showTransient(phase: "error", ms: number, errorCode: DictationFailureCode | null): void {
    this.clearHide();
    this.#deps.emit({ phase, errorCode, partial: "", level: 0, caretRect: null });
    this.scheduleHide(ms, phase);
  }

  scheduleHide(ms: number, expectedPhase: DictationPhase): void {
    this.clearHide();
    this.#hideTimer = this.#deps.setTimer(() => {
      this.#hideTimer = null;
      if (this.#deps.hasSession()) return;
      if (this.#deps.getPhase() !== expectedPhase) return;
      this.#deps.emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
    }, ms);
  }

  clearHide(): void {
    if (this.#hideTimer !== null) {
      const handle = this.#hideTimer;
      this.#hideTimer = null;
      this.#deps.clearTimer(handle);
    }
  }

  dispose(): void {
    this.clearHide();
  }
}
