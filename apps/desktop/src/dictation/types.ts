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
  | "unavailable"
  /** macOS 26+ SpeechAnalyzer path statuses, intentionally distinct from legacy states. */
  | "localeUnsupported"
  | "resourcesRequired"
  | "backendUnavailable"
  | "noAudioDevice"
  /** Transient metadata/status query timeout or failure; retryable, not permanent unsupported. */
  | "transientFailure";

export type DictationErrorCode =
  | DictationPrepareStatus
  | "busy"
  | "noSpeech"
  | "timeout"
  | "failed"
  | "cancelled"
  | "resourceDownloadFailed";

/** Progress reported by an explicit system speech asset download. */
export interface DictationResourceProgress {
  /** 0..1 when the system reports a trustworthy determinate fraction; null while indeterminate. */
  readonly fraction: number | null;
}

export type DictationEvent =
  | { readonly type: "listening" }
  | { readonly type: "level"; readonly level: number }
  | { readonly type: "partial"; readonly text: string }
  | {
      readonly type: "final";
      readonly text: string;
      readonly pauses?: readonly DictationPause[];
    }
  | { readonly type: "error"; readonly code: string }
  /** Native cleanup completion for the original session; no UI state transition. */
  | { readonly type: "stopped"; readonly sessionId: string };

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
  /**
   * Requests native stop/cancel and resolves `true` only once native capture
   * cleanup for this exact session is confirmed complete. `false` means the
   * request was accepted/no-op while cleanup is pending; it must never be used
   * as an unmute confirmation.
   */
  stop(input: { readonly sessionId: string; readonly cancel: boolean }): Promise<boolean>;
  /**
   * Coalesced recovery query: returns the requested session ids whose native
   * cleanup is confirmed stopped. Never starts or stops capture. Optional so
   * legacy test bridges remain compatible; production Tauri bridge implements it.
   */
  readonly confirmStopped?: (sessionIds: readonly string[]) => Promise<readonly string[]>;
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
  /**
   * Explicitly triggers a system speech asset download for `locale`. Only the
   * settings page calls this after an explicit enable or language change, never
   * during passive status queries or body hold-to-dictate. Optional so legacy
   * test bridges without the macOS 26+ path keep working.
   */
  readonly downloadResources?: (input: {
    readonly requestId: number;
    readonly locale: DictationLocale;
    readonly onProgress: (progress: DictationResourceProgress) => void;
  }) => Promise<void>;
  /**
   * Cancels an in-flight explicit resource download by request id. Called on
   * disable, language change and unmount; optional for legacy test bridges.
   */
  readonly cancelDownloadResources?: (input: {
    readonly requestId: number;
  }) => void | Promise<void>;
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
