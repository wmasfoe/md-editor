/**
 * @fileoverview Per-session state and timer helpers shared by the controller.
 * Kept pure so session timing rules have one owner and remain easy to test.
 */
import type { DictationEditorTarget, DictationHoldSource } from "./editor-adapter.ts";
import type { DictationLocale } from "./types.ts";

export interface DictationSession {
  readonly id: string;
  readonly token: object;
  readonly source: DictationHoldSource;
  readonly target: DictationEditorTarget;
  readonly locale: DictationLocale;
  readonly startedAt: number;
  startResolved: boolean;
  stopSent: boolean;
  /** 本次会话是否已为进入收音触发过 dictationStart 震感。 */
  didBuzzStart: boolean;
  /** 本次会话是否已触发过 dictationInterrupt；同一次会话只保留首次中断反馈。 */
  didBuzzInterrupt: boolean;
  partial: string;
  hadSpeechLevel: boolean;
  maxTimer: unknown;
  finalTimer: unknown;
}

export type SessionTimerKey = "maxTimer" | "finalTimer";

export function clearSessionTimer(
  session: DictationSession,
  key: SessionTimerKey,
  clearTimer: (handle: unknown) => void,
): void {
  const handle = session[key];
  if (handle !== null) {
    session[key] = null;
    clearTimer(handle);
  }
}

export function clearSessionTimers(
  session: DictationSession,
  clearTimer: (handle: unknown) => void,
): void {
  clearSessionTimer(session, "maxTimer", clearTimer);
  clearSessionTimer(session, "finalTimer", clearTimer);
}
