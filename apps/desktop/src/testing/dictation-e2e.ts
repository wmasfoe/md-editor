/**
 * @fileoverview E2E-only fake dictation bridge and control surface.
 * Loaded exclusively from `e2e-bridge.ts` in `vite --mode e2e`; production
 * windows never import this module or expose these controls.
 */
import type {
  DictationBridge,
  DictationEvent,
  DictationHapticPattern,
  DictationPrepareStatus,
  DictationResourceProgress,
  DictationSystemSettingsTarget,
} from "../dictation/types";

export interface DictationE2eCalls {
  readonly prepare: readonly { readonly locale: string; readonly requestAccess: boolean }[];
  readonly start: readonly { readonly sessionId: string; readonly locale: string }[];
  readonly stop: readonly { readonly sessionId: string; readonly cancel: boolean }[];
  readonly haptic: readonly DictationHapticPattern[];
  readonly openSystemSettings: readonly DictationSystemSettingsTarget[];
  readonly downloadResources: readonly { readonly requestId: number; readonly locale: string }[];
  readonly cancelDownloadResources: readonly { readonly requestId: number }[];
}

export interface DictationE2eApi {
  reset(): void;
  setPrepareStatus(status: DictationPrepareStatus): void;
  setPrepareDelay(ms: number): void;
  setPrepareReject(code: string | null): void;
  setStartDelay(ms: number): void;
  setStartReject(code: string | null): void;
  setStopDelay(ms: number): void;
  setStopReject(code: string | null): void;
  setDownloadDelay(ms: number): void;
  setDownloadReject(code: string | null): void;
  emitDownloadProgress(fraction: number | null, locale?: string): number;
  getCalls(): DictationE2eCalls;
  getLastSessionId(): string | null;
  getSessionIds(): readonly string[];
  hasSession(sessionId: string): boolean;
  emit(sessionId: string, event: DictationEvent): boolean;
  emitLast(event: DictationEvent): boolean;
}

class DictationE2eBridge implements DictationBridge {
  readonly #calls: {
    prepare: Array<{ locale: string; requestAccess: boolean }>;
    start: Array<{ sessionId: string; locale: string }>;
    stop: Array<{ sessionId: string; cancel: boolean }>;
    haptic: DictationHapticPattern[];
    openSystemSettings: DictationSystemSettingsTarget[];
    downloadResources: Array<{ requestId: number; locale: string }>;
    cancelDownloadResources: Array<{ requestId: number }>;
  } = {
    prepare: [],
    start: [],
    stop: [],
    haptic: [],
    openSystemSettings: [],
    downloadResources: [],
    cancelDownloadResources: [],
  };
  readonly #handlers = new Map<string, (event: DictationEvent) => void>();
  #lastSessionId: string | null = null;
  #prepareStatus: DictationPrepareStatus = "ready";
  #prepareDelay = 0;
  #prepareReject: string | null = null;
  #startDelay = 0;
  #startReject: string | null = null;
  #stopDelay = 0;
  #stopReject: string | null = null;
  #downloadDelay = 0;
  #downloadReject: string | null = null;
  #downloadProgressHandlers: Array<{
    locale: string;
    onProgress: (progress: DictationResourceProgress) => void;
  }> = [];

  reset(): void {
    this.#calls.prepare.length = 0;
    this.#calls.start.length = 0;
    this.#calls.stop.length = 0;
    this.#calls.haptic.length = 0;
    this.#calls.openSystemSettings.length = 0;
    this.#calls.downloadResources.length = 0;
    this.#calls.cancelDownloadResources.length = 0;
    this.#handlers.clear();
    this.#downloadProgressHandlers.length = 0;
    this.#lastSessionId = null;
    this.#prepareStatus = "ready";
    this.#prepareDelay = 0;
    this.#prepareReject = null;
    this.#startDelay = 0;
    this.#startReject = null;
    this.#stopDelay = 0;
    this.#stopReject = null;
    this.#downloadDelay = 0;
    this.#downloadReject = null;
  }

  setPrepareStatus(status: DictationPrepareStatus): void {
    this.#prepareStatus = status;
  }
  setPrepareDelay(ms: number): void {
    this.#prepareDelay = ms;
  }
  setPrepareReject(code: string | null): void {
    this.#prepareReject = code;
  }
  setStartDelay(ms: number): void {
    this.#startDelay = ms;
  }
  setStartReject(code: string | null): void {
    this.#startReject = code;
  }
  setStopDelay(ms: number): void {
    this.#stopDelay = ms;
  }
  setStopReject(code: string | null): void {
    this.#stopReject = code;
  }
  setDownloadDelay(ms: number): void {
    this.#downloadDelay = ms;
  }
  setDownloadReject(code: string | null): void {
    this.#downloadReject = code;
  }
  emitDownloadProgress(fraction: number | null, locale?: string): number {
    let emitted = 0;
    for (const entry of this.#downloadProgressHandlers) {
      if (locale !== undefined && entry.locale !== locale) continue;
      entry.onProgress({ fraction });
      emitted += 1;
    }
    return emitted;
  }

  async #delay(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  async prepare(input: {
    locale: string;
    requestAccess: boolean;
  }): Promise<DictationPrepareStatus> {
    this.#calls.prepare.push({ ...input });
    await this.#delay(this.#prepareDelay);
    if (this.#prepareReject !== null) throw new Error(this.#prepareReject);
    return this.#prepareStatus;
  }

  async start(input: {
    readonly sessionId: string;
    readonly locale: string;
    readonly onEvent: (event: DictationEvent) => void;
  }): Promise<void> {
    this.#calls.start.push({ sessionId: input.sessionId, locale: input.locale });
    this.#handlers.set(input.sessionId, input.onEvent);
    this.#lastSessionId = input.sessionId;
    await this.#delay(this.#startDelay);
    if (this.#startReject !== null) throw new Error(this.#startReject);
  }

  async stop(input: { sessionId: string; cancel: boolean }): Promise<boolean> {
    this.#calls.stop.push({ ...input });
    await this.#delay(this.#stopDelay);
    if (this.#stopReject !== null) throw new Error(this.#stopReject);
    return true;
  }

  async confirmStopped(sessionIds: readonly string[]): Promise<readonly string[]> {
    void sessionIds;
    return [];
  }

  async downloadResources(input: {
    requestId: number;
    locale: string;
    onProgress: (progress: DictationResourceProgress) => void;
  }): Promise<void> {
    this.#calls.downloadResources.push({ requestId: input.requestId, locale: input.locale });
    const entry = { locale: input.locale, onProgress: input.onProgress };
    this.#downloadProgressHandlers.push(entry);
    try {
      await this.#delay(this.#downloadDelay);
      if (this.#downloadReject !== null) throw new Error(this.#downloadReject);
    } finally {
      const index = this.#downloadProgressHandlers.indexOf(entry);
      if (index >= 0) this.#downloadProgressHandlers.splice(index, 1);
    }
  }

  cancelDownloadResources(input: { requestId: number }): void {
    this.#calls.cancelDownloadResources.push({ requestId: input.requestId });
  }

  haptic(pattern: DictationHapticPattern): void {
    this.#calls.haptic.push(pattern);
  }

  openSystemSettings(target: DictationSystemSettingsTarget): void {
    this.#calls.openSystemSettings.push(target);
  }

  getCalls(): DictationE2eCalls {
    return {
      prepare: this.#calls.prepare.map((item) => ({ ...item })),
      start: this.#calls.start.map((item) => ({ ...item })),
      stop: this.#calls.stop.map((item) => ({ ...item })),
      haptic: [...this.#calls.haptic],
      openSystemSettings: [...this.#calls.openSystemSettings],
      downloadResources: this.#calls.downloadResources.map((item) => ({ ...item })),
      cancelDownloadResources: this.#calls.cancelDownloadResources.map((item) => ({ ...item })),
    };
  }
  getLastSessionId(): string | null {
    return this.#lastSessionId;
  }
  getSessionIds(): readonly string[] {
    return [...this.#handlers.keys()];
  }
  hasSession(sessionId: string): boolean {
    return this.#handlers.has(sessionId);
  }
  emit(sessionId: string, event: DictationEvent): boolean {
    const handler = this.#handlers.get(sessionId);
    if (!handler) return false;
    const copy =
      typeof structuredClone === "function"
        ? structuredClone(event)
        : (JSON.parse(JSON.stringify(event)) as DictationEvent);
    handler(copy);
    return true;
  }
  emitLast(event: DictationEvent): boolean {
    return this.#lastSessionId !== null && this.emit(this.#lastSessionId, event);
  }
}

export function createDictationE2eHarness(): {
  readonly bridge: DictationBridge;
  readonly api: DictationE2eApi;
} {
  const fake = new DictationE2eBridge();
  const api: DictationE2eApi = {
    reset: () => fake.reset(),
    setPrepareStatus: (status: DictationPrepareStatus) => fake.setPrepareStatus(status),
    setPrepareDelay: (ms: number) => fake.setPrepareDelay(ms),
    setPrepareReject: (code: string | null) => fake.setPrepareReject(code),
    setStartDelay: (ms: number) => fake.setStartDelay(ms),
    setStartReject: (code: string | null) => fake.setStartReject(code),
    setStopDelay: (ms: number) => fake.setStopDelay(ms),
    setStopReject: (code: string | null) => fake.setStopReject(code),
    setDownloadDelay: (ms: number) => fake.setDownloadDelay(ms),
    setDownloadReject: (code: string | null) => fake.setDownloadReject(code),
    emitDownloadProgress: (fraction: number | null, locale?: string) =>
      fake.emitDownloadProgress(fraction, locale),
    getCalls: () => fake.getCalls(),
    getLastSessionId: () => fake.getLastSessionId(),
    getSessionIds: () => fake.getSessionIds(),
    hasSession: (sessionId: string) => fake.hasSession(sessionId),
    emit: (sessionId: string, event: DictationEvent) => fake.emit(sessionId, event),
    emitLast: (event: DictationEvent) => fake.emitLast(event),
  };
  return { bridge: fake, api: Object.freeze(api) };
}
