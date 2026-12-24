/** Shared timing and interaction constants for macOS dictation. */
export const DICTATION_HOLD_MS = 450;
export const DICTATION_MOVE_TOLERANCE_PX = 6;
export const DICTATION_MAX_HOLD_MS = 55_000;
/**
 * Wait after the 55-second auto stop. Native owns an independent ~5s terminal
 * limit, so the UI waits slightly longer and still accepts a valid final that
 * arrives after 1.5s; Esc can cancel during the wait.
 */
export const DICTATION_AUTO_FINAL_TIMEOUT_MS = 6_000;
/** Safety net for a normal release when the native side never delivers `final`. */
export const DICTATION_STOP_FINAL_TIMEOUT_MS = 10_000;
/**
 * Bounded automatic retry delays after the first stop request: at most three
 * retries per session (500ms, 1s, 2s). Timers only re-issue idempotent stop
 * requests; they never release the audio mute gate by themselves.
 */
export const DICTATION_MIC_STOP_RETRY_DELAYS_MS = [500, 1_000, 2_000] as const;
/** Very short, silent taps without any transcript should disappear quietly. */
export const DICTATION_SHORT_SESSION_MS = 300;
export const DICTATION_SUCCESS_FADE_MS = 140;
export const DICTATION_CANCELED_SHOW_MS = 1_200;
export const DICTATION_ERROR_SHOW_MS = 5_000;
export const DICTATION_NO_SPEECH_SHOW_MS = 3_000;
export const DICTATION_DOUBLE_PRESS_MS = 500;
export const DICTATION_DOUBLE_PRESS_DISTANCE_PX = 8;
