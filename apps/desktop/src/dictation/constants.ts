/** Shared timing and interaction constants for macOS dictation. */
export const DICTATION_HOLD_MS = 450;
export const DICTATION_MOVE_TOLERANCE_PX = 6;
export const DICTATION_MAX_HOLD_MS = 55_000;
/** Shorter wait after the 55-second auto stop; native owns the independent cap. */
export const DICTATION_AUTO_FINAL_TIMEOUT_MS = 1_500;
/** Safety net for a normal release when the native side never delivers `final`. */
export const DICTATION_STOP_FINAL_TIMEOUT_MS = 10_000;
/** Very short, silent taps without any transcript should disappear quietly. */
export const DICTATION_SHORT_SESSION_MS = 300;
export const DICTATION_SUCCESS_FADE_MS = 140;
export const DICTATION_CANCELED_SHOW_MS = 1_200;
export const DICTATION_ERROR_SHOW_MS = 5_000;
export const DICTATION_NO_SPEECH_SHOW_MS = 3_000;
export const DICTATION_HINT_SHOW_MS = 3_000;
export const DICTATION_DOUBLE_PRESS_MS = 500;
export const DICTATION_DOUBLE_PRESS_DISTANCE_PX = 8;
export const DICTATION_READY_NOTICE_MS = 2800;
