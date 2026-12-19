/**
 * @fileoverview macOS dictation session and permission controller.
 *
 * Pure orchestration around an injectable bridge, formatter and editor adapter:
 * - no document text is ever written from partial results;
 * - only a valid non-empty final is formatted and committed once;
 * - every event is scoped to the current session token so late/cross-session
 *   channel callbacks cannot touch a new session or the document;
 * - releasing while `start` is still pending cancels immediately and issues
 *   another cancel stop when the late start resolves, preventing background
 *   recording.
 */
import {
  DICTATION_AUTO_FINAL_TIMEOUT_MS,
  DICTATION_CANCELED_SHOW_MS,
  DICTATION_ERROR_SHOW_MS,
  DICTATION_HINT_SHOW_MS,
  DICTATION_MAX_HOLD_MS,
  DICTATION_NO_SPEECH_SHOW_MS,
  DICTATION_SHORT_SESSION_MS,
  DICTATION_STOP_FINAL_TIMEOUT_MS,
  DICTATION_SUCCESS_FADE_MS,
} from "./constants.ts";
import {
  isDictationPrepareStatus,
  normalizeDictationErrorCode,
  normalizeDictationEvent,
} from "./errors.ts";
import {
  loadDictationPreferences,
  resolveDictationLocale,
  saveDictationPreferences,
  type DictationPreferences,
  type DictationPreferencesStorage,
} from "./preferences.ts";
import type {
  DictationEditorAdapter,
  DictationEditorTarget,
  DictationHoldSource,
} from "./editor-adapter.ts";
import { DictationFeedbackTimers } from "./feedback-timers.ts";
import { permissionDisplayCode, probeDictationPermission } from "./permission-probe.ts";
import { createDictationSessionId } from "./session-id.ts";
import {
  clearSessionTimer,
  clearSessionTimers,
  type DictationSession as Session,
} from "./session-state.ts";
import {
  createInitialDictationState,
  mergeDictationState,
  type DictationViewState,
} from "./view-state.ts";
import type {
  DictationBridge,
  DictationErrorCode,
  DictationEvent,
  DictationFailureCode,
  DictationFormatter,
  DictationLocale,
  DictationPrepareStatus,
} from "./types.ts";

export type { DictationViewState } from "./view-state.ts";

export interface DictationControllerOptions {
  readonly bridge: DictationBridge;
  readonly format: DictationFormatter;
  readonly editor: DictationEditorAdapter;
  readonly uiLocale?: string;
  /** `undefined` loads window.localStorage; `null` disables persistence (tests). */
  readonly storage?: DictationPreferencesStorage | null;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly createId?: () => string;
  readonly onStateChange?: (state: DictationViewState) => void;
  /** Called when an active button hold has no usable permission and should open the menu. */
  readonly onRequestMenu?: () => void;
}

export class DictationController {
  readonly #options: DictationControllerOptions;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  readonly #setTimer: (callback: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #createId: () => string;
  #prefs: DictationPreferences;
  #uiLocale: string;
  #state: DictationViewState;
  #session: Session | null = null;
  #prepareToken = 0;
  #enableRequest: {
    readonly locale: DictationLocale;
    readonly previous: {
      readonly permissionStatus: DictationViewState["permissionStatus"];
      readonly permissionErrorCode: DictationErrorCode | null;
      readonly permissionRequested: boolean;
    };
  } | null = null;
  #pendingButtonHold: object | null = null;
  #applying = false;
  readonly #feedback: DictationFeedbackTimers;

  constructor(options: DictationControllerOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => Date.now());
    this.#setTimer =
      options.setTimer ??
      ((callback, ms) => {
        return globalThis.setTimeout(callback, ms);
      });
    this.#clearTimer =
      options.clearTimer ??
      ((handle) => {
        globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
    this.#createId = options.createId ?? createDictationSessionId;
    this.#uiLocale = options.uiLocale ?? "zh";
    this.#prefs = loadDictationPreferences(
      options.storage === undefined ? undefined : options.storage,
    );
    this.#state = createInitialDictationState({
      locale: resolveDictationLocale(this.#prefs.locale, this.#uiLocale),
      localePreference: this.#prefs.locale,
      enabled: this.#prefs.bodyLongPressEnabled,
      hintDismissed: this.#prefs.hintDismissed,
    });
    this.#feedback = new DictationFeedbackTimers({
      setTimer: this.#setTimer,
      clearTimer: this.#clearTimer,
      emit: (patch) => this.#emit(patch),
      hasSession: () => this.#session !== null,
      getPhase: () => this.#state.phase,
      getPermissionNotice: () => this.#state.permissionNotice,
    });
  }

  getState = (): DictationViewState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  get isApplying(): boolean {
    return this.#applying;
  }

  /** Revalidate the active session's editor identity, version and selection. */
  isActiveTargetValid(): boolean {
    const session = this.#session;
    if (!session) return true;
    return this.#options.editor.isTargetValid(session.target);
  }

  #emit(patch: Partial<DictationViewState>): void {
    const merged = mergeDictationState(this.#state, patch);
    if (!merged.changed) return;
    this.#state = merged.state;
    this.#options.onStateChange?.(merged.state);
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // A broken React subscriber must not interrupt session cleanup.
      }
    }
  }

  #persist(next: DictationPreferences): void {
    this.#prefs = next;
    saveDictationPreferences(
      next,
      this.#options.storage === undefined ? undefined : this.#options.storage,
    );
  }

  setUiLocale(uiLocale: string): void {
    this.#uiLocale = uiLocale;
    const locale = resolveDictationLocale(this.#prefs.locale, uiLocale);
    if (locale !== this.#state.locale) {
      this.#emit({ locale });
    }
  }

  setLocale(locale: DictationLocale): void {
    if (this.#prefs.locale === locale) return;
    this.#persist({ ...this.#prefs, locale });
    this.#emit({ locale, localePreference: locale });
    if (this.#enableRequest) {
      // The user switched language while an enable request was waiting on the
      // system prompt: target the latest language and ignore the old result.
      const previous = this.#enableRequest.previous;
      this.#enableRequest = null;
      void this.#enableWithPermission(previous);
      return;
    }
    void this.refreshPermission(false);
  }

  /**
   * Toggle the body long-press preference.
   *
   * The mic button and its Space hold are an independent entry and do not
   * depend on this preference. Enabling the body preference is an explicit
   * authorization request: the opt-in is persisted **after** permission is
   * actually granted; a denied/unsupported/failed attempt leaves it off with
   * the reason + Retry visible. Toggling off while the request is pending
   * cancels the pending authorization so a late grant cannot enable it.
   */
  setEnabled(enabled: boolean): void {
    if (!enabled) {
      const pending = this.#enableRequest !== null;
      if (!pending && !this.#prefs.bodyLongPressEnabled && !this.#state.enablePending) return;
      const previous = this.#enableRequest?.previous ?? null;
      this.#enableRequest = null;
      this.#feedback.clearPermissionNotice();
      this.#persist({ ...this.#prefs, bodyLongPressEnabled: false, hintDismissed: true });
      // Canceling a pending authorization must leave an actionable permission
      // state (never "unknown + permissionRequested" with no Allow/Retry).
      const restore = pending
        ? {
            permissionStatus:
              previous !== null && previous.permissionStatus !== "checking"
                ? previous.permissionStatus
                : ("unknown" as const),
            permissionErrorCode:
              previous !== null && previous.permissionStatus !== "checking"
                ? previous.permissionErrorCode
                : null,
            permissionRequested:
              previous !== null &&
              previous.permissionStatus !== "checking" &&
              previous.permissionStatus !== "unknown"
                ? previous.permissionRequested
                : false,
          }
        : {};
      this.#emit({
        enabled: false,
        enablePending: false,
        hintDismissed: true,
        permissionNotice: null,
        ...restore,
      });
      this.#cancelCurrent("disabled");
      return;
    }
    if (
      this.#prefs.bodyLongPressEnabled ||
      this.#enableRequest !== null ||
      this.#state.enablePending
    ) {
      return;
    }
    void this.#enableWithPermission();
  }

  async #enableWithPermission(previousOverride?: {
    readonly permissionStatus: DictationViewState["permissionStatus"];
    readonly permissionErrorCode: DictationErrorCode | null;
    readonly permissionRequested: boolean;
  }): Promise<void> {
    const previous = previousOverride ?? {
      permissionStatus: this.#state.permissionStatus,
      permissionErrorCode: this.#state.permissionErrorCode,
      permissionRequested: this.#state.permissionRequested,
    };
    const request = { locale: this.#state.locale, previous };
    this.#enableRequest = request;
    // Invalidate any earlier passive probe so it cannot overwrite this
    // explicit request when it resolves.
    this.#prepareToken += 1;
    this.#feedback.clearPermissionNotice();
    this.#emit({
      permissionStatus: "checking",
      permissionErrorCode: null,
      permissionNotice: null,
      permissionRequested: true,
      enablePending: true,
    });
    const { status, failureCode } = await probeDictationPermission(this.#options.bridge, {
      locale: request.locale,
      requestAccess: true,
    });
    if (this.#enableRequest !== request) return;
    this.#enableRequest = null;
    if (status === "ready") {
      this.#persist({ ...this.#prefs, bodyLongPressEnabled: true });
      this.#emit({
        enabled: true,
        enablePending: false,
        permissionStatus: "ready",
        permissionErrorCode: null,
        permissionNotice: "ready",
      });
      this.#feedback.schedulePermissionNoticeClear();
      this.#settlePendingButtonHold(status);
      return;
    }
    this.#persist({ ...this.#prefs, bodyLongPressEnabled: false });
    this.#emit({
      enabled: false,
      enablePending: false,
      permissionStatus: failureCode === null ? status : "failed",
      permissionErrorCode: failureCode,
      permissionNotice: null,
    });
    this.#settlePendingButtonHold(status);
  }

  async refreshPermission(requestAccess: boolean): Promise<void> {
    // A passive recheck or reopening the menu must not supersede an in-flight
    // explicit enable: otherwise authorization could succeed while the switch
    // stays off. The enable request owns the result until it settles.
    if (this.#enableRequest !== null) return;
    const token = ++this.#prepareToken;
    const locale = this.#state.locale;
    this.#feedback.clearPermissionNotice();
    this.#emit({
      permissionStatus: "checking",
      permissionErrorCode: null,
      permissionNotice: null,
      ...(requestAccess ? { permissionRequested: true } : {}),
    });
    const { status, failureCode } = await probeDictationPermission(this.#options.bridge, {
      locale,
      requestAccess,
    });
    if (token !== this.#prepareToken) return;
    if (status === "unavailable" && failureCode !== null) {
      this.#emit({
        permissionStatus: "failed",
        permissionErrorCode: failureCode,
        permissionNotice: null,
      });
      this.#settlePendingButtonHold("unavailable");
      return;
    }
    const notice = requestAccess && status === "ready" ? "ready" : null;
    this.#emit({ permissionStatus: status, permissionErrorCode: null, permissionNotice: notice });
    if (notice === "ready") this.#feedback.schedulePermissionNoticeClear();
    this.#settlePendingButtonHold(status);
  }

  /**
   * A button/Space hold that began while permission was still unknown may wait
   * for the passive probe result. Only an un-released hold may start on
   * `ready`; anything else clears it and points the user to the menu.
   */
  #settlePendingButtonHold(status: DictationPrepareStatus): void {
    const pending = this.#pendingButtonHold;
    if (!pending) return;
    this.#pendingButtonHold = null;
    if (this.#session || this.#applying) return;
    if (status === "ready") {
      const captured = this.#options.editor.capture("button");
      if (captured.ok) this.#startSession("button", captured.target);
      return;
    }
    this.#options.onRequestMenu?.();
  }

  /** True when a hold may begin at the pointer/key-down gate. */
  canArm(source: DictationHoldSource): boolean {
    if (this.#session || this.#applying) return false;
    if (source === "button") {
      const status = this.#state.permissionStatus;
      if (status !== "ready" && status !== "unknown" && status !== "checking") return false;
    } else if (!this.#state.enabled && this.#prefs.hintDismissed) {
      // Once the one-time hint has been seen (or the body switch was turned
      // off), body presses bypass the gesture entirely: no capture, no click
      // swallowing, normal editing resumes.
      return false;
    }
    return this.#options.editor.canArm(source);
  }

  /**
   * Called at the 450ms hold threshold. Returns true when the press is consumed
   * (session started or a body hint shown) so the accompanying click is muted.
   */
  handleHoldStart(source: DictationHoldSource): boolean {
    if (this.#session || this.#applying) return false;
    this.#feedback.clearHide();
    if (source === "body") {
      if (!this.#state.enabled) {
        if (this.#prefs.hintDismissed) return false;
        this.#persist({ ...this.#prefs, hintDismissed: true });
        this.#emit({ hintDismissed: true });
        this.#feedback.showTransient("hint", DICTATION_HINT_SHOW_MS, null);
        return true;
      }
      if (this.#state.permissionStatus !== "ready") {
        const code = permissionDisplayCode(
          this.#state.permissionStatus,
          this.#state.permissionErrorCode,
        );
        this.#feedback.showTransient("error", DICTATION_ERROR_SHOW_MS, code);
        return true;
      }
    } else {
      const status = this.#state.permissionStatus;
      if (status === "unknown" || status === "checking") {
        if (this.#enableRequest !== null) return false;
        if (this.#pendingButtonHold === null) {
          this.#pendingButtonHold = {};
          if (status === "unknown") void this.refreshPermission(false);
        }
        return true;
      }
      if (status !== "ready") return false;
    }
    const captured = this.#options.editor.capture(source);
    if (!captured.ok) {
      if (source === "body" && captured.reason !== "blocked" && captured.reason !== "unavailable") {
        // A selection/IME race right at the threshold: quietly ignore the hold.
        return true;
      }
      return false;
    }
    this.#startSession(source, captured.target);
    return true;
  }

  /** Called when the holding pointer/key is released. */
  handleRelease(source: DictationHoldSource): void {
    const session = this.#session;
    if (!session) {
      if (source === "button" && this.#pendingButtonHold !== null) {
        // Released before the passive permission probe answered: never
        // auto-start later; point the user to the menu instead.
        this.#pendingButtonHold = null;
        this.#options.onRequestMenu?.();
      }
      return;
    }
    if (session.source !== source) return;
    if (this.#applying) return;
    const elapsed = this.#now() - session.startedAt;
    if (!session.startResolved) {
      // User released before start returned: never leave recording behind.
      this.#cancelSession(
        session,
        elapsed < DICTATION_SHORT_SESSION_MS && session.partial.length === 0,
      );
      return;
    }
    if (this.#state.phase === "preparing" || this.#state.phase === "listening") {
      clearSessionTimer(session, "maxTimer", this.#clearTimer);
      this.#emit({ phase: "finalizing", level: 0 });
      this.#requestStop(session, false);
      this.#scheduleFinalTimeout(session, DICTATION_STOP_FINAL_TIMEOUT_MS);
    }
  }

  /**
   * Cancel an active session (Esc, blur, selection/document/modal change...).
   * When no session is active, Escape also dismisses transient feedback.
   */
  cancelActive(reason = "canceled"): boolean {
    if (this.#applying) return false;
    let canceledPending = false;
    if (this.#pendingButtonHold !== null) {
      this.#pendingButtonHold = null;
      canceledPending = true;
    }
    const session = this.#session;
    if (session) {
      const elapsed = this.#now() - session.startedAt;
      this.#cancelSession(
        session,
        elapsed < DICTATION_SHORT_SESSION_MS && session.partial.length === 0,
      );
      return true;
    }
    if (canceledPending) return true;
    if (reason === "escape" && this.#state.phase !== "idle") {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
      return true;
    }
    return false;
  }

  /** Stop everything when the React host unmounts. */
  dispose(): void {
    this.#prepareToken += 1;
    this.#enableRequest = null;
    this.#pendingButtonHold = null;
    this.#feedback.clearHide();
    this.#feedback.clearPermissionNotice();
    const session = this.#session;
    if (session) {
      this.#cleanupSession(session);
      this.#sendStopBestEffort(session.id, true);
    }
    this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
  }

  #startSession(source: DictationHoldSource, target: DictationEditorTarget): void {
    this.#feedback.clearHide();
    const session: Session = {
      id: this.#createId(),
      token: {},
      source,
      target,
      locale: this.#state.locale,
      startedAt: this.#now(),
      startResolved: false,
      stopSent: false,
      partial: "",
      hadSpeechLevel: false,
      maxTimer: null,
      finalTimer: null,
    };
    this.#session = session;
    this.#emit({
      phase: "preparing",
      errorCode: null,
      partial: "",
      level: 0,
      caretRect: target.caretRect,
    });
    session.maxTimer = this.#setTimer(() => {
      this.#handleMaxHold(session);
    }, DICTATION_MAX_HOLD_MS);
    let startPromise: Promise<void>;
    try {
      startPromise = Promise.resolve(
        this.#options.bridge.start({
          sessionId: session.id,
          locale: session.locale,
          onEvent: (event) => {
            this.#handleNativeEvent(session.token, event);
          },
        }),
      );
    } catch (error) {
      startPromise = Promise.reject(error);
    }
    void startPromise.then(
      () => {
        this.#handleStartResolved(session);
      },
      (error: unknown) => {
        this.#handleStartRejected(session, error);
      },
    );
  }

  #handleStartResolved(session: Session): void {
    if (this.#session !== session) {
      // Start resolved after the session was canceled/released: make sure the
      // native side cannot keep a late microphone capture alive.
      this.#sendStopBestEffort(session.id, true);
      return;
    }
    session.startResolved = true;
  }

  #handleStartRejected(session: Session, error: unknown): void {
    if (this.#session !== session) return;
    const code = normalizeDictationErrorCode(error);
    this.#handleFailure(session, code);
  }

  #handleNativeEvent(token: object, raw: DictationEvent | unknown): void {
    if (this.#applying) return;
    const session = this.#session;
    if (!session || session.token !== token) return;
    const event = normalizeDictationEvent(raw);
    if (!event) return;
    switch (event.type) {
      case "listening": {
        if (this.#state.phase === "preparing") {
          this.#emit({ phase: "listening" });
        }
        break;
      }
      case "level": {
        if (this.#state.phase !== "listening" || session.stopSent) return;
        if (event.level >= 0.08) session.hadSpeechLevel = true;
        if (Math.abs(event.level - this.#state.level) >= 0.001) {
          this.#emit({ level: event.level });
        }
        break;
      }
      case "partial": {
        if (session.stopSent || this.#state.phase === "finalizing") return;
        if (this.#state.phase === "preparing") {
          this.#emit({ phase: "listening" });
        }
        if (this.#state.phase !== "listening") return;
        session.partial = event.text;
        this.#emit({ partial: event.text });
        break;
      }
      case "final": {
        this.#handleFinal(session, event.text, event.pauses);
        break;
      }
      case "error": {
        const code = normalizeDictationErrorCode(event.code);
        this.#handleFailure(session, code);
        break;
      }
    }
  }

  #handleFailure(session: Session, code: DictationErrorCode): void {
    if (this.#session !== session) return;
    if (code === "noSpeech") {
      this.#finishNoSpeech(session);
      return;
    }
    if (code === "cancelled") {
      this.#finishCanceled(session);
      return;
    }
    const permissionPatch =
      isDictationPrepareStatus(code) && code !== "ready"
        ? { permissionStatus: code, permissionErrorCode: null }
        : {};
    this.#cleanupSession(session);
    this.#emit({
      phase: "error",
      errorCode: code,
      partial: "",
      level: 0,
      caretRect: null,
      ...permissionPatch,
    });
    this.#feedback.scheduleHide(DICTATION_ERROR_SHOW_MS, "error");
  }

  #handleFinal(
    session: Session,
    text: string,
    pauses?: readonly { readonly offset: number; readonly ms: number }[],
  ): void {
    if (this.#session !== session) return;
    clearSessionTimers(session, this.#clearTimer);
    this.#applying = true;
    try {
      if (text.trim().length === 0) {
        this.#finishNoSpeech(session);
        return;
      }
      const target = session.target;
      if (!this.#options.editor.isTargetValid(target)) {
        this.#finishFailure(session, "stale");
        return;
      }
      let formatted: string;
      try {
        const context = this.#options.editor.resolveContext(target);
        formatted = this.#options.format({
          text,
          locale: session.locale,
          before: target.before,
          after: target.after,
          context,
          ...(pauses ? { pauses } : {}),
        });
      } catch {
        this.#finishFailure(session, "failed");
        return;
      }
      if (typeof formatted !== "string" || formatted.length === 0) {
        this.#finishNoSpeech(session);
        return;
      }
      const result = this.#options.editor.commit(target, formatted);
      switch (result.status) {
        case "applied": {
          this.#cleanupSession(session);
          this.#emit({ phase: "success", errorCode: null, level: 0 });
          this.#feedback.scheduleHide(DICTATION_SUCCESS_FADE_MS, "success");
          return;
        }
        case "stale":
          this.#finishFailure(session, "stale");
          return;
        case "composing":
          this.#finishFailure(session, "composing");
          return;
        case "noEditor":
          this.#finishFailure(session, "noEditor");
          return;
        case "failed":
          this.#finishFailure(session, "failed");
          return;
      }
    } finally {
      this.#applying = false;
    }
  }

  #finishFailure(session: Session, code: DictationFailureCode): void {
    if (this.#session !== session) return;
    this.#cleanupSession(session);
    this.#emit({
      phase: "error",
      errorCode: code,
      partial: "",
      level: 0,
      caretRect: null,
    });
    this.#feedback.scheduleHide(DICTATION_ERROR_SHOW_MS, "error");
  }

  #finishNoSpeech(session: Session): void {
    if (this.#session !== session) return;
    const elapsed = this.#now() - session.startedAt;
    const hasText = session.partial.trim().length > 0;
    this.#cleanupSession(session);
    if (elapsed < DICTATION_SHORT_SESSION_MS && !hasText) {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
      return;
    }
    this.#emit({
      phase: "no-speech",
      errorCode: null,
      partial: "",
      level: 0,
      caretRect: null,
    });
    this.#feedback.scheduleHide(DICTATION_NO_SPEECH_SHOW_MS, "no-speech");
  }

  #finishCanceled(session: Session): void {
    if (this.#session !== session) return;
    const elapsed = this.#now() - session.startedAt;
    const hasText = session.partial.trim().length > 0;
    this.#cleanupSession(session);
    if (elapsed < DICTATION_SHORT_SESSION_MS && !hasText) {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
      return;
    }
    this.#emit({ phase: "canceled", errorCode: null, partial: "", level: 0, caretRect: null });
    this.#feedback.scheduleHide(DICTATION_CANCELED_SHOW_MS, "canceled");
  }

  #cancelSession(session: Session, silent: boolean): void {
    if (this.#session !== session) return;
    this.#cleanupSession(session);
    this.#sendStopBestEffort(session.id, true);
    if (silent) {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
    } else {
      this.#emit({ phase: "canceled", errorCode: null, partial: "", level: 0, caretRect: null });
      this.#feedback.scheduleHide(DICTATION_CANCELED_SHOW_MS, "canceled");
    }
  }

  #cancelCurrent(reason: string): void {
    const session = this.#session;
    if (!session) return;
    const elapsed = this.#now() - session.startedAt;
    const silent =
      reason === "disabled" ||
      (elapsed < DICTATION_SHORT_SESSION_MS && session.partial.length === 0);
    this.#cancelSession(session, silent);
  }

  #handleMaxHold(session: Session): void {
    if (this.#session !== session) return;
    session.maxTimer = null;
    if (this.#state.phase !== "preparing" && this.#state.phase !== "listening") return;
    this.#emit({ phase: "finalizing", level: 0 });
    this.#requestStop(session, false);
    this.#scheduleFinalTimeout(session, DICTATION_AUTO_FINAL_TIMEOUT_MS);
  }

  #requestStop(session: Session, cancel: boolean): void {
    if (cancel) {
      this.#sendStopBestEffort(session.id, true);
      return;
    }
    if (session.stopSent) return;
    session.stopSent = true;
    let promise: Promise<void>;
    try {
      promise = Promise.resolve(
        this.#options.bridge.stop({ sessionId: session.id, cancel: false }),
      );
    } catch (error) {
      promise = Promise.reject(error);
    }
    void promise.catch((error: unknown) => {
      if (this.#session !== session) return;
      this.#sendStopBestEffort(session.id, true);
      this.#handleFailure(session, normalizeDictationErrorCode(error));
    });
  }

  #scheduleFinalTimeout(session: Session, ms: number): void {
    clearSessionTimer(session, "finalTimer", this.#clearTimer);
    session.finalTimer = this.#setTimer(() => {
      session.finalTimer = null;
      if (this.#session !== session) return;
      this.#cleanupSession(session);
      this.#sendStopBestEffort(session.id, true);
      this.#emit({
        phase: "error",
        errorCode: "timeout",
        partial: "",
        level: 0,
        caretRect: null,
      });
      this.#feedback.scheduleHide(DICTATION_ERROR_SHOW_MS, "error");
    }, ms);
  }

  #sendStopBestEffort(sessionId: string, cancel: boolean): void {
    try {
      void Promise.resolve(this.#options.bridge.stop({ sessionId, cancel })).catch(() => {
        // Best-effort cleanup: the session is already detached in JS.
      });
    } catch {
      // Ignore synchronous bridge errors during cleanup.
    }
  }

  #cleanupSession(session: Session): void {
    clearSessionTimers(session, this.#clearTimer);
    if (this.#session === session) {
      this.#session = null;
    }
  }
}
