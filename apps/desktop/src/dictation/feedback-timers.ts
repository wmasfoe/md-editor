/**
 * @fileoverview Timer bookkeeping for transient dictation feedback.
 *
 * Keeps the hide and permission-notice timers out of the session controller:
 * each timer is single-shot, cleared whenever a new state supersedes it, and
 * checks the current state before emitting so stale callbacks are no-ops.
 */
import { DICTATION_READY_NOTICE_MS } from "./constants.ts";
import type { DictationFailureCode, DictationPhase } from "./types.ts";
import type { DictationViewState } from "./view-state.ts";

export interface FeedbackTimerDeps {
  readonly setTimer: (callback: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly emit: (patch: Partial<DictationViewState>) => void;
  readonly hasSession: () => boolean;
  readonly getPhase: () => DictationPhase;
  readonly getPermissionNotice: () => "ready" | null;
}

export class DictationFeedbackTimers {
  readonly #deps: FeedbackTimerDeps;
  #hideTimer: unknown = null;
  #permissionNoticeTimer: unknown = null;

  constructor(deps: FeedbackTimerDeps) {
    this.#deps = deps;
  }

  showTransient(phase: "hint" | "error", ms: number, errorCode: DictationFailureCode | null): void {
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

  schedulePermissionNoticeClear(): void {
    this.clearPermissionNotice();
    this.#permissionNoticeTimer = this.#deps.setTimer(() => {
      this.#permissionNoticeTimer = null;
      if (this.#deps.getPermissionNotice() === "ready") {
        this.#deps.emit({ permissionNotice: null });
      }
    }, DICTATION_READY_NOTICE_MS);
  }

  clearPermissionNotice(): void {
    if (this.#permissionNoticeTimer !== null) {
      const handle = this.#permissionNoticeTimer;
      this.#permissionNoticeTimer = null;
      this.#deps.clearTimer(handle);
    }
  }

  dispose(): void {
    this.clearHide();
    this.clearPermissionNotice();
  }
}
