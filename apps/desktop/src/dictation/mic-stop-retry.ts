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

export interface MicStopSession {
  readonly id: string;
}

interface MicStopGateEntry<S extends MicStopSession> {
  readonly session: S;
  readonly generation: number;
}

export interface MicStopGateOptions {
  readonly stop: (sessionId: string, cancel: boolean) => Promise<boolean>;
  readonly confirmStopped?: (sessionIds: readonly string[]) => Promise<readonly string[]>;
  readonly setTimer: (callback: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly delaysMs: readonly number[];
  readonly onActiveChange: (active: boolean) => void;
}

/**
 * Separates UI sessions from pending native-stop confirmations. Entries are
 * keyed by session id and survive UI cleanup/dispose until a session-matched
 * native stopped notification, stop confirmation, or coalesced query confirms.
 */
export class MicStopGate<S extends MicStopSession = MicStopSession> {
  readonly #options: MicStopGateOptions;
  readonly #entries = new Map<string, MicStopGateEntry<S>>();
  /** Per-session-object monotonic generation that survives entry removal. */
  readonly #generations = new WeakMap<object, number>();
  readonly #scheduler: MicStopRetryScheduler;
  /**
   * In-flight reconciliation queries keyed by the pending-generation snapshot
   * they cover. Same-snapshot callers coalesce; newer generations start their
   * own query so a stale response can never block or release them.
   */
  readonly #reconcileRuns: Array<{
    readonly pending: readonly MicStopGateEntry<S>[];
    readonly promise: Promise<void>;
  }> = [];

  constructor(options: MicStopGateOptions) {
    this.#options = options;
    this.#scheduler = new MicStopRetryScheduler({
      setTimer: options.setTimer,
      clearTimer: options.clearTimer,
      delaysMs: options.delaysMs,
    });
  }

  /** (Re)activates the gate and returns the monotonic session generation. */
  begin(session: S): number {
    // Generation lives on the session object, not the entry: after a confirmed
    // removal a late re-arm must not restart at 1, otherwise an old stop
    // promise/query/stopped notification would match the new gate.
    const generation = (this.#generations.get(session) ?? 0) + 1;
    this.#generations.set(session, generation);
    const wasActive = this.#entries.size > 0;
    this.#entries.set(session.id, { session, generation });
    if (!wasActive) this.#notifyActive(true);
    return generation;
  }

  end(session: S): void {
    const entry = this.#entries.get(session.id);
    if (!entry || entry.session !== session) return;
    this.#remove(session.id, session);
  }

  requestStop(session: S, cancel: boolean): void {
    const entry = this.#entries.get(session.id);
    if (!entry || entry.session !== session) return;
    this.#attempt(session, cancel);
    void Promise.resolve().then(() => {
      if (this.#entries.get(session.id)?.session !== session) return;
      this.#scheduler.schedule(session, () => {
        const current = this.#entries.get(session.id);
        if (!current || current.session !== session) return false;
        this.#attempt(session, cancel);
        return true;
      });
    });
  }

  /**
   * Native cleanup confirmation bound to the start channel's immutable
   * generation. A channel opened before a re-arm can never release the newer
   * gate; confirmations for the current generation (late cleanup after retry
   * exhaustion) still release it.
   */
  handleNativeStopped(session: S, sessionId: string, generation: number): void {
    const entry = this.#entries.get(sessionId);
    if (!entry || entry.session !== session) return;
    if (entry.generation !== generation) return;
    this.#remove(sessionId, session);
  }

  reconcile(): Promise<void> {
    const pending = [...this.#entries.values()];
    const query = this.#options.confirmStopped;
    if (pending.length === 0 || !query) return Promise.resolve();
    const existing = this.#reconcileRuns.find((run) => {
      if (run.pending.length !== pending.length) return false;
      return run.pending.every((entry, index) => {
        const current = pending[index];
        return (
          current !== undefined &&
          entry.session === current.session &&
          entry.generation === current.generation
        );
      });
    });
    if (existing) return existing.promise;
    // Snapshot both session identity and generation so a late response can only
    // confirm the exact round it was issued for.
    const snapshot = pending.map((entry) => ({ ...entry }));
    const run = Promise.resolve()
      .then(() => query(snapshot.map((entry) => entry.session.id)))
      .then((confirmed) => {
        if (!Array.isArray(confirmed)) return;
        for (const sessionId of confirmed) {
          if (typeof sessionId !== "string") continue;
          const match = snapshot.find((entry) => entry.session.id === sessionId);
          if (match) this.#confirm(match.session, sessionId, match.generation);
        }
      })
      .catch(() => undefined);
    const record = { pending: snapshot, promise: run };
    this.#reconcileRuns.push(record);
    void run.then(() => {
      const index = this.#reconcileRuns.indexOf(record);
      if (index >= 0) this.#reconcileRuns.splice(index, 1);
    });
    return run;
  }

  #attempt(session: S, cancel: boolean): void {
    const entry = this.#entries.get(session.id);
    if (!entry || entry.session !== session) return;
    const generation = entry.generation;
    let promise: Promise<boolean>;
    try {
      promise = Promise.resolve(this.#options.stop(session.id, cancel));
    } catch {
      return;
    }
    void promise.then(
      (confirmed) => {
        if (confirmed !== true) return;
        this.#confirm(session, session.id, generation);
      },
      () => undefined,
    );
  }

  #confirm(session: S, sessionId: string, generation?: number): void {
    const entry = this.#entries.get(sessionId);
    if (!entry || entry.session !== session) return;
    if (generation !== undefined && entry.generation !== generation) return;
    this.#remove(sessionId, session);
  }

  #remove(sessionId: string, session: S): void {
    this.#entries.delete(sessionId);
    this.#scheduler.clear(session);
    if (this.#entries.size === 0) this.#notifyActive(false);
  }

  #notifyActive(active: boolean): void {
    try {
      this.#options.onActiveChange(active);
    } catch {
      // 音频静音是旁路反馈，异常不得影响听写会话。
    }
  }
}
