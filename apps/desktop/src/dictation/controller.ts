/**
 * @fileoverview macOS 听写会话与权限控制器。
 *
 * 纯编排：桥、格式化器与编辑器适配器全部注入，因此状态机与测试都不依赖真实麦克风、
 * TCC 授权或 Tauri IPC。四条不可退让的规则：
 * - 任何 partial 文本都不写进文档，只有合法且非空的 final 才格式化并提交一次；
 * - 每个事件都绑定当前会话令牌，迟到的/跨会话的回调无法触碰新会话或文档；
 * - `start` 尚未返回就松手时立即取消，并在迟到的 start 落地后补发一次 cancel，
 *   绝不让麦克风在后台继续录音；
 * - 配置（是否开启、语言）由「设置 → 编辑器」拥有，这里通过 `syncExternalConfig`
 *   单向接收，控制器不自己持久化任何偏好。
 */
import {
  DICTATION_AUTO_FINAL_TIMEOUT_MS,
  DICTATION_CANCELED_SHOW_MS,
  DICTATION_ERROR_SHOW_MS,
  DICTATION_MAX_HOLD_MS,
  DICTATION_MIC_STOP_RETRY_DELAYS_MS,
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
import type {
  DictationEditorAdapter,
  DictationEditorTarget,
  DictationHoldSource,
} from "./editor-adapter.ts";
import { DictationFeedbackTimers } from "./feedback-timers.ts";
import { permissionDisplayCode, probeDictationPermission } from "./permission-probe.ts";
import { MicStopRetryScheduler } from "./mic-stop-retry.ts";
import { createDictationSessionId } from "./session-id.ts";
import {
  clearSessionTimer,
  clearSessionTimers,
  type DictationSession as Session,
} from "./session-state.ts";
import { resolveDictationLocale } from "./locale.ts";
import {
  createInitialDictationState,
  mergeDictationState,
  type DictationViewState,
} from "./view-state.ts";
import type {
  DictationBridge,
  DictationHapticPattern,
  DictationErrorCode,
  DictationEvent,
  DictationFailureCode,
  DictationFormatter,
  DictationLocale,
  DictationPermissionStatus,
} from "./types.ts";

export type { DictationViewState } from "./view-state.ts";

/**
 * 「设置 → 编辑器 → 语音输入」拥有的配置，单向流入控制器。
 *
 * `locale: null` 表示跟随界面语言；`enabled` 只会在用户完成系统授权后才为真。
 */
export interface DictationExternalConfig {
  readonly enabled: boolean;
  readonly locale: DictationLocale | null;
  readonly hapticFeedback: boolean;
}

export interface DictationControllerOptions {
  readonly bridge: DictationBridge;
  readonly format: DictationFormatter;
  readonly editor: DictationEditorAdapter;
  readonly uiLocale?: string;
  /** 初始外部配置；通常由宿主用 `settings.dictation` 直接给出。 */
  readonly config?: DictationExternalConfig;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly createId?: () => string;
  readonly onStateChange?: (state: DictationViewState) => void;
  /**
   * 麦克风实际活动门：长按阈值后、原生 start 之前置 true，
   * 直到原生 final/error 或取消/超时后的 stop 完成才置 false。
   * 供操作音效在听写开始前停尾音并跨窗静音；回调异常绝不阻断听写状态机。
   */
  readonly onMicrophoneActiveChange?: (active: boolean) => void;
}

/** 明确的权限/可用性失败态：这些状态下长按直接给出原因浮条，不再尝试启动。 */
function isBlockingPermissionStatus(status: DictationPermissionStatus): boolean {
  return (
    status === "permissionRequired" ||
    status === "microphoneDenied" ||
    status === "speechDenied" ||
    status === "unsupported" ||
    status === "unavailable" ||
    status === "localeUnsupported" ||
    status === "resourcesRequired" ||
    status === "backendUnavailable" ||
    status === "noAudioDevice" ||
    status === "transientFailure" ||
    status === "failed"
  );
}

export class DictationController {
  readonly #options: DictationControllerOptions;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;
  readonly #setTimer: (callback: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #createId: () => string;
  #uiLocale: string;
  #config: DictationExternalConfig;
  #state: DictationViewState;
  #session: Session | null = null;
  #prepareToken = 0;
  #applying = false;
  readonly #feedback: DictationFeedbackTimers;
  readonly #micActiveSessions = new Set<Session>();
  /** Bumped on every gate (re)activation so a stale stop confirmation cannot release a later capture. */
  readonly #micGateGenerations = new WeakMap<Session, number>();
  readonly #micStopRetries: MicStopRetryScheduler;
  #reportedMicActive = false;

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
    this.#micStopRetries = new MicStopRetryScheduler({
      setTimer: this.#setTimer,
      clearTimer: this.#clearTimer,
      delaysMs: DICTATION_MIC_STOP_RETRY_DELAYS_MS,
    });
    this.#createId = options.createId ?? createDictationSessionId;
    this.#uiLocale = options.uiLocale ?? "zh";
    this.#config = options.config ?? { enabled: false, locale: null, hapticFeedback: true };
    this.#state = createInitialDictationState({
      locale: resolveDictationLocale(this.#config.locale, this.#uiLocale),
      enabled: this.#config.enabled,
    });
    this.#feedback = new DictationFeedbackTimers({
      setTimer: this.#setTimer,
      clearTimer: this.#clearTimer,
      emit: (patch) => this.#emit(patch),
      hasSession: () => this.#session !== null,
      getPhase: () => this.#state.phase,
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

  /** 触感是尽力而为的旁路反馈：受设置开关门控，绝不阻断或抛穿状态机。 */
  #buzz(pattern: DictationHapticPattern): void {
    if (!this.#config.hapticFeedback) return;
    try {
      const result = this.#options.bridge.haptic?.(pattern);
      if (result !== undefined && typeof result.catch === "function") {
        void result.catch(() => {});
      }
    } catch {
      // Haptic failures are silent by contract.
    }
  }

  /** 同一会话只保留首次中断触感：55s 封顶已提示后，后续超时/错误不再补震。 */
  #buzzInterrupt(session: Session): void {
    if (session.didBuzzInterrupt) return;
    session.didBuzzInterrupt = true;
    this.#buzz("dictationInterrupt");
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

  setUiLocale(uiLocale: string): void {
    this.#uiLocale = uiLocale;
    const locale = resolveDictationLocale(this.#config.locale, uiLocale);
    if (locale !== this.#state.locale) {
      this.#emit({ locale });
    }
  }

  /**
   * 接收来自设置的配置（是否开启 + 语言 + 触控板振动反馈）。
   *
   * 关闭时立即取消在途会话：用户刚在设置里关掉听写，麦克风不能还开着。
   * 语言变化不影响已在进行的会话（会话语言在 capture 时就已固定）。
   */
  syncExternalConfig(config: DictationExternalConfig): void {
    const previous = this.#config;
    this.#config = config;
    const locale = resolveDictationLocale(config.locale, this.#uiLocale);
    if (!config.enabled) {
      this.#prepareToken += 1;
      this.#feedback.clearHide();
      this.#cancelCurrent();
      this.#emit({ enabled: false, locale, phase: "idle", errorCode: null, partial: "", level: 0 });
      return;
    }
    const localeChanged = locale !== this.#state.locale;
    this.#emit({ enabled: true, locale });
    // 三种情况都需要重新被动检查一次，否则会拿着过期结论去启动：
    // - 刚在设置里从关闭切到开启（用户刚完成授权）；
    // - 用户在设置里换了听写语言（新语言可能不支持 / 未授权）；
    // - 上一次结论不是 ready（例如权限曾被撤销，用户在系统设置里改回来）。
    if (!previous.enabled || localeChanged || this.#state.permissionStatus !== "ready") {
      void this.refreshPermission(false);
    }
  }

  /**
   * 被动（`requestAccess: false`）或主动探测权限。
   *
   * 主动请求只发生在设置页；这里保留 `requestAccess` 参数是为了让宿主的
   * 「从系统设置改完权限回来」路径也能主动重查。
   */
  #notifyMicActive(): void {
    const active = this.#micActiveSessions.size > 0;
    if (active === this.#reportedMicActive) return;
    this.#reportedMicActive = active;
    try {
      this.#options.onMicrophoneActiveChange?.(active);
    } catch {
      // 音频静音是旁路反馈，异常不得影响听写会话。
    }
  }

  #beginMicSession(session: Session): void {
    this.#micGateGenerations.set(session, (this.#micGateGenerations.get(session) ?? 0) + 1);
    this.#micActiveSessions.add(session);
    this.#notifyMicActive();
  }

  #endMicSession(session: Session): void {
    if (!this.#micActiveSessions.delete(session)) return;
    this.#micStopRetries.clear(session);
    this.#notifyMicActive();
  }

  async refreshPermission(requestAccess: boolean): Promise<void> {
    const token = ++this.#prepareToken;
    const locale = this.#state.locale;
    this.#emit({ permissionStatus: "checking", permissionErrorCode: null });
    const { status, failureCode } = await probeDictationPermission(this.#options.bridge, {
      locale,
      requestAccess,
    });
    if (token !== this.#prepareToken) return;
    if (status === "unavailable" && failureCode !== null) {
      this.#emit({ permissionStatus: "failed", permissionErrorCode: failureCode });
      return;
    }
    this.#emit({ permissionStatus: status, permissionErrorCode: null });
  }

  /** True when a body press may begin a hold at the pointer-down gate. */
  canArm(source: DictationHoldSource): boolean {
    if (this.#session || this.#applying) return false;
    if (!this.#state.enabled) return false;
    return this.#options.editor.canArm(source);
  }

  /**
   * Called at the 450ms hold threshold. Returns true when the press is consumed
   * (session started, or an error bar shown) so the accompanying click is muted.
   */
  handleHoldStart(source: DictationHoldSource): boolean {
    if (this.#session || this.#applying) return false;
    this.#feedback.clearHide();
    if (!this.#state.enabled) return false;
    const status = this.#state.permissionStatus;
    if (isBlockingPermissionStatus(status)) {
      // 明确的失败态：直接给原因浮条（内含「打开设置」），不再发起一次注定失败的启动。
      const code = permissionDisplayCode(status, this.#state.permissionErrorCode);
      this.#feedback.showTransient("error", DICTATION_ERROR_SHOW_MS, code);
      this.#buzz("dictationInterrupt");
      return true;
    }
    // `ready` / `unknown` / `checking` 都直接启动：刚打开应用就长按正文时，初始被动探测
    // 可能还没返回，此时用「unknown」去报 unavailable 是误判；原生桥自己会校验权限并
    // 返回精确错误码（microphoneDenied / speechDenied / permissionRequired）。
    const captured = this.#options.editor.capture(source);
    if (!captured.ok) {
      if (captured.reason !== "blocked" && captured.reason !== "unavailable") {
        // A selection/IME race right at the threshold: quietly ignore the hold.
        return true;
      }
      return false;
    }
    this.#startSession(source, captured.target);
    return true;
  }

  /** Called when the holding pointer is released. */
  handleRelease(source: DictationHoldSource): void {
    const session = this.#session;
    if (!session) return;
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
   *
   * 两个 reason 在没有会话时也能关掉瞬态反馈：
   * - `escape`：用户按 Esc 关闭浮条；
   * - `settings`：用户点了浮条上的「打开设置」，浮条必须立刻消失再跳转，
   *   否则设置页盖上来后错误浮条还挂在下面。
   */
  cancelActive(reason = "canceled"): boolean {
    if (this.#applying) return false;
    const session = this.#session;
    if (session) {
      const elapsed = this.#now() - session.startedAt;
      this.#cancelSession(
        session,
        elapsed < DICTATION_SHORT_SESSION_MS && session.partial.length === 0,
      );
      return true;
    }
    if ((reason === "escape" || reason === "settings") && this.#state.phase !== "idle") {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
      return true;
    }
    return false;
  }

  /** Stop everything when the React host unmounts. */
  dispose(): void {
    this.#prepareToken += 1;
    this.#feedback.clearHide();
    const session = this.#session;
    if (session) {
      this.#cleanupSession(session, false);
      this.#sendStopAndReleaseMic(session, true);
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
      didBuzzStart: false,
      didBuzzInterrupt: false,
      partial: "",
      hadSpeechLevel: false,
      maxTimer: null,
      finalTimer: null,
    };
    this.#session = session;
    // 听写开始前（原生 start 调用之前）先通知外部停余音/静音。
    this.#beginMicSession(session);
    // 权限已就绪时在满 450ms 的瞬间立刻起震，不等原生音频引擎拉起；
    // unknown/checking 仍等首次 listening，避免未授权设备先震「开始」再报错。
    if (this.#state.permissionStatus === "ready") {
      session.didBuzzStart = true;
      this.#buzz("dictationStart");
    }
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
      // native side cannot keep a late microphone capture alive. 重新保持静音，
      // 直到这次迟到的 stop 真正完成。
      this.#beginMicSession(session);
      this.#sendStopAndReleaseMic(session, true);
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
        // 进入收音只震一次：会话内标记防止重复 listening 事件反复触发；
        // 用户已松手/停止后迟到的 listening 不得在手指离开后震动。
        // 权限 ready 的会话已在 #startSession 零延迟触发过，这里不会重复。
        if (!session.didBuzzStart && !session.stopSent) {
          session.didBuzzStart = true;
          this.#buzz("dictationStart");
        }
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

  #handleFailure(session: Session, code: DictationErrorCode, keepMicGate = false): void {
    if (this.#session !== session) return;
    if (code === "noSpeech") {
      this.#finishNoSpeech(session);
      return;
    }
    if (code === "cancelled") {
      this.#finishCanceled(session);
      return;
    }
    // 运行期权限失效（用户在系统设置里撤销了麦克风/语音识别）必须回写到权限状态，
    // 否则下一次长按会拿着旧的 `ready` 去启动，而不是直接给出原因与「打开设置」。
    const permissionPatch =
      isDictationPrepareStatus(code) && code !== "ready"
        ? { permissionStatus: code, permissionErrorCode: null }
        : {};
    this.#buzzInterrupt(session);
    this.#cleanupSession(session, !keepMicGate);
    if (keepMicGate) {
      this.#sendStopAndReleaseMic(session, true);
    }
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
    this.#buzzInterrupt(session);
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
    this.#buzzInterrupt(session);
    this.#emit({ phase: "canceled", errorCode: null, partial: "", level: 0, caretRect: null });
    this.#feedback.scheduleHide(DICTATION_CANCELED_SHOW_MS, "canceled");
  }

  #cancelSession(session: Session, silent: boolean): void {
    if (this.#session !== session) return;
    this.#cleanupSession(session, false);
    this.#sendStopAndReleaseMic(session, true);
    if (silent) {
      this.#feedback.clearHide();
      this.#emit({ phase: "idle", errorCode: null, partial: "", level: 0, caretRect: null });
    } else {
      this.#buzzInterrupt(session);
      this.#emit({ phase: "canceled", errorCode: null, partial: "", level: 0, caretRect: null });
      this.#feedback.scheduleHide(DICTATION_CANCELED_SHOW_MS, "canceled");
    }
  }

  #cancelCurrent(): void {
    const session = this.#session;
    if (!session) return;
    const elapsed = this.#now() - session.startedAt;
    this.#cancelSession(
      session,
      elapsed < DICTATION_SHORT_SESSION_MS && session.partial.length === 0,
    );
  }

  #handleMaxHold(session: Session): void {
    if (this.#session !== session) return;
    session.maxTimer = null;
    if (this.#state.phase !== "preparing" && this.#state.phase !== "listening") return;
    this.#buzzInterrupt(session);
    this.#emit({ phase: "finalizing", level: 0 });
    this.#requestStop(session, false);
    this.#scheduleFinalTimeout(session, DICTATION_AUTO_FINAL_TIMEOUT_MS);
  }

  #requestStop(session: Session, cancel: boolean): void {
    if (cancel) {
      this.#sendStopAndReleaseMic(session, true);
      return;
    }
    if (session.stopSent) return;
    session.stopSent = true;
    let promise: Promise<boolean>;
    try {
      promise = Promise.resolve(
        this.#options.bridge.stop({ sessionId: session.id, cancel: false }),
      );
    } catch (error) {
      promise = Promise.reject(error);
    }
    void promise.catch((error: unknown) => {
      if (this.#session !== session) return;
      // A rejected stop is not confirmation that capture ended; keep the mute
      // gate and let the bounded idempotent-stop retry path confirm it.
      this.#handleFailure(session, normalizeDictationErrorCode(error), true);
    });
  }

  #scheduleFinalTimeout(session: Session, ms: number): void {
    clearSessionTimer(session, "finalTimer", this.#clearTimer);
    session.finalTimer = this.#setTimer(() => {
      session.finalTimer = null;
      if (this.#session !== session) return;
      this.#cleanupSession(session, false);
      this.#sendStopAndReleaseMic(session, true);
      this.#buzzInterrupt(session);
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

  /** 仅原生 stop/cancel 完成确认后释放静音门；定时器只重发有限的幂等 stop。 */
  #sendStopAndReleaseMic(session: Session, cancel: boolean): void {
    if (!this.#micActiveSessions.has(session)) return;
    this.#requestMicStopAttempt(session, cancel);
    // Defer arming one microtask so an immediately confirmed stop cleans the
    // gate without ever creating a retry timer; duplicate calls coalesce here.
    void Promise.resolve().then(() => {
      if (!this.#micActiveSessions.has(session)) return;
      this.#micStopRetries.schedule(session, () => {
        if (!this.#micActiveSessions.has(session)) return false;
        this.#requestMicStopAttempt(session, cancel);
        return true;
      });
    });
  }

  #requestMicStopAttempt(session: Session, cancel: boolean): void {
    const generation = this.#micGateGenerations.get(session) ?? 0;
    let promise: Promise<boolean>;
    try {
      promise = Promise.resolve(this.#options.bridge.stop({ sessionId: session.id, cancel }));
    } catch {
      // A synchronous throw is not stop confirmation; the bounded timer retries.
      return;
    }
    void promise.then(
      (confirmed) => {
        if (confirmed !== true) return;
        if (!this.#micActiveSessions.has(session)) return;
        if (this.#micGateGenerations.get(session) !== generation) return;
        this.#endMicSession(session);
      },
      // Late rejects are never stop confirmation and must not re-arm timers.
      () => undefined,
    );
  }

  #cleanupSession(session: Session, releaseMic = true): void {
    clearSessionTimers(session, this.#clearTimer);
    if (this.#session === session) {
      this.#session = null;
    }
    if (releaseMic) {
      this.#endMicSession(session);
    }
  }
}
