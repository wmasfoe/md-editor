/**
 * @fileoverview Typed contract shared with the macOS native dictation commands.
 * The bridge is injected so frontend state machines and tests never depend on
 * the real microphone, TCC prompts, or Tauri IPC.
 */
export type DictationPrepareStatus =
  | "ready"
  | "permissionRequired"
  | "microphoneDenied"
  | "speechDenied"
  | "unsupported"
  | "unavailable";

export type DictationErrorCode =
  DictationPrepareStatus | "busy" | "noSpeech" | "timeout" | "failed" | "cancelled";

export type DictationEvent =
  | { readonly type: "listening" }
  | { readonly type: "level"; readonly level: number }
  | { readonly type: "partial"; readonly text: string }
  | {
      readonly type: "final";
      readonly text: string;
      readonly pauses?: readonly DictationPause[];
    }
  | { readonly type: "error"; readonly code: string };

/** Trackpad haptic patterns forwarded to the desktop `trigger_haptic_feedback` command. */
export type DictationHapticPattern =
  "dictationStart" | "dictationInterrupt" | "levelChange" | "generic";

/** Whitelisted macOS System Settings panes the dictation UI may open. */
export type DictationSystemSettingsTarget = "dictation" | "microphone" | "speechRecognition";

/** Injectable bridge matching the fixed Tauri command surface. */
export interface DictationBridge {
  prepare(input: {
    readonly locale: DictationLocale;
    readonly requestAccess: boolean;
  }): Promise<DictationPrepareStatus>;
  start(input: {
    readonly sessionId: string;
    readonly locale: DictationLocale;
    readonly onEvent: (event: DictationEvent) => void;
  }): Promise<void>;
  stop(input: { readonly sessionId: string; readonly cancel: boolean }): Promise<void>;
  /**
   * Best-effort trackpad haptic feedback. Optional so existing test bridges and
   * platforms without a haptic implementation degrade to silence; failures
   * must never interrupt the dictation state machine.
   */
  readonly haptic?: (pattern: DictationHapticPattern) => void | Promise<void>;
  /**
   * Opens a whitelisted macOS System Settings pane for a system-level dictation
   * problem. Optional so test bridges and non-macOS platforms degrade quietly.
   */
  readonly openSystemSettings?: (target: DictationSystemSettingsTarget) => void | Promise<void>;
}

export type DictationFormatContext = "prose" | "heading" | "code" | "inline";

export interface DictationPause {
  /** UTF-16 start offset of the first character after the pause in formattedString. */
  readonly offset: number;
  /** Gap in milliseconds between adjacent speech fragments. */
  readonly ms: number;
}

export interface DictationFormatInput {
  readonly text: string;
  readonly locale: DictationLocale;
  readonly before: string;
  readonly after: string;
  readonly context: DictationFormatContext;
  readonly pauses?: readonly DictationPause[];
}

export type DictationFormatter = (input: DictationFormatInput) => string;

export interface SelectionClientRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Internal UI failures in addition to the shared native error codes. */
export type DictationFailureCode =
  DictationErrorCode | "stale" | "composing" | "noEditor" | "blocked";

/** 浮条阶段。没有 `hint`：首次长按提示已随顶栏常驻按钮一起下线。 */
export type DictationPhase =
  | "idle"
  | "preparing"
  | "listening"
  | "finalizing"
  | "success"
  | "canceled"
  | "no-speech"
  | "error";

export type DictationPermissionStatus = "unknown" | "checking" | DictationPrepareStatus | "failed";

export type DictationLocale = "zh-CN" | "en-US";
