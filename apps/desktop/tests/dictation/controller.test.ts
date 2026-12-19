import { describe, expect, it, vi } from "vitest";
import {
  DICTATION_AUTO_FINAL_TIMEOUT_MS,
  DICTATION_CANCELED_SHOW_MS,
  DICTATION_ERROR_SHOW_MS,
  DICTATION_HINT_SHOW_MS,
  DICTATION_MAX_HOLD_MS,
  DICTATION_NO_SPEECH_SHOW_MS,
  DICTATION_SUCCESS_FADE_MS,
} from "../../src/dictation/constants";
import { DictationController } from "../../src/dictation/controller";
import type {
  DictationEditorAdapter,
  DictationEditorTarget,
} from "../../src/dictation/editor-adapter";
import { dictationNeedsRetry, dictationPermissionCopy } from "../../src/dictation/messages";
import type {
  DictationBridge,
  DictationEvent,
  DictationFormatter,
  DictationFormatContext,
  DictationPrepareStatus,
} from "../../src/dictation/types";

class ManualClock {
  now = 0;
  #next = 1;
  readonly #timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  readonly nowFn = () => this.now;
  readonly setTimer = (run: () => void, ms: number): number => {
    const id = this.#next++;
    this.#timers.set(id, { at: this.now + ms, run });
    return id;
  };
  readonly clearTimer = (id: unknown): void => {
    this.#timers.delete(id as number);
  };
  advance(ms: number): void {
    const target = this.now + ms;
    for (let guard = 0; guard < 1000; guard += 1) {
      let nextId: number | null = null;
      let nextAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of this.#timers) {
        if (timer.at <= target && timer.at < nextAt) {
          nextAt = timer.at;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const timer = this.#timers.get(nextId)!;
      this.#timers.delete(nextId);
      this.now = timer.at;
      timer.run();
    }
    this.now = target;
  }
  pendingCount(): number {
    return this.#timers.size;
  }
}

class FakeBridge implements DictationBridge {
  readonly prepareCalls: Array<{ readonly locale: string; readonly requestAccess: boolean }> = [];
  readonly startCalls: Array<{
    readonly sessionId: string;
    readonly locale: string;
    readonly onEvent: (event: DictationEvent) => void;
  }> = [];
  readonly stopCalls: Array<{ readonly sessionId: string; readonly cancel: boolean }> = [];
  readonly handlers = new Map<string, (event: DictationEvent) => void>();
  prepareImpl: (input: {
    locale: string;
    requestAccess: boolean;
  }) => Promise<DictationPrepareStatus> = async () => "ready";
  startImpl:
    | ((input: {
        readonly sessionId: string;
        readonly locale: string;
        readonly onEvent: (event: DictationEvent) => void;
      }) => Promise<void>)
    | null = null;
  stopImpl: ((input: { sessionId: string; cancel: boolean }) => Promise<void>) | null = null;

  prepare(input: { locale: string; requestAccess: boolean }): Promise<DictationPrepareStatus> {
    this.prepareCalls.push(input);
    return this.prepareImpl(input);
  }
  start(input: {
    readonly sessionId: string;
    readonly locale: string;
    readonly onEvent: (event: DictationEvent) => void;
  }): Promise<void> {
    this.startCalls.push(input);
    this.handlers.set(input.sessionId, input.onEvent);
    if (this.startImpl) return this.startImpl(input);
    return Promise.resolve();
  }
  stop(input: { sessionId: string; cancel: boolean }): Promise<void> {
    this.stopCalls.push(input);
    if (this.stopImpl) return this.stopImpl(input);
    return Promise.resolve();
  }
  emit(sessionId: string, event: DictationEvent): void {
    this.handlers.get(sessionId)?.(event);
  }
}

function createTarget(overrides: Partial<DictationEditorTarget> = {}): DictationEditorTarget {
  return {
    token: {},
    documentGeneration: 1,
    contentRevision: 1,
    markdown: "Hello world\n",
    mode: "wysiwyg",
    filePath: "/fixtures/a.md",
    from: 5,
    to: 5,
    originalText: "",
    head: 5,
    anchor: 5,
    before: "Hello",
    after: " world",
    caretRect: { top: 10, bottom: 30, left: 20, right: 21 },
    ...overrides,
  };
}

class FakeEditor implements DictationEditorAdapter {
  canArmResult = true;
  captureResult: ReturnType<DictationEditorAdapter["capture"]> = {
    ok: true,
    target: createTarget(),
  };
  valid = true;
  context: DictationFormatContext = "prose";
  commitResult: ReturnType<DictationEditorAdapter["commit"]> = { status: "applied" };
  readonly canArm = vi.fn(() => this.canArmResult);
  readonly capture = vi.fn(() => this.captureResult);
  readonly isTargetValid = vi.fn(() => this.valid);
  readonly resolveContext = vi.fn(() => this.context);
  readonly commit = vi.fn((_target: DictationEditorTarget, _formatted: string) => {
    return this.commitResult;
  });
}

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    entries,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

function setup(
  options: {
    readonly uiLocale?: string;
    readonly enabled?: boolean;
    readonly onRequestMenu?: () => void;
  } = {},
) {
  const clock = new ManualClock();
  const bridge = new FakeBridge();
  const editor = new FakeEditor();
  const format: DictationFormatter = vi.fn((input) => `⟦${input.text}⟧`);
  const storage = memoryStorage();
  if (options.enabled) {
    storage.setItem(
      "inkpoint-dictation-preferences",
      JSON.stringify({ locale: null, bodyLongPressEnabled: true, hintDismissed: false }),
    );
  }
  let id = 0;
  const controller = new DictationController({
    bridge,
    editor,
    format,
    uiLocale: options.uiLocale ?? "zh",
    storage,
    now: clock.nowFn,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    createId: () => `session-${++id}`,
    ...(options.onRequestMenu ? { onRequestMenu: options.onRequestMenu } : {}),
  });
  return { controller, bridge, editor, format, storage, clock };
}

async function becomeReady(env: ReturnType<typeof setup>): Promise<void> {
  const state = env.controller.getState();
  if (!state.enabled) {
    env.controller.setEnabled(true);
  } else if (state.permissionStatus !== "ready") {
    // Re-enabling is an explicit user recovery path after denied/unavailable states.
    env.controller.setEnabled(false);
    env.controller.setEnabled(true);
  }
  await flushMicrotasks();
}

async function emitEvent(
  env: ReturnType<typeof setup>,
  sessionId: string,
  event: DictationEvent,
): Promise<void> {
  env.bridge.emit(sessionId, event);
  await flushMicrotasks();
}

async function startListening(
  env: ReturnType<typeof setup>,
  source: "body" | "button" = "body",
): Promise<string> {
  await becomeReady(env);
  expect(env.controller.handleHoldStart(source)).toBe(true);
  const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
  env.bridge.emit(sessionId, { type: "listening" });
  return sessionId;
}

describe("DictationController session lifecycle", () => {
  it("formats and commits a valid final once after release, then fades quietly", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    expect(env.controller.getState()).toMatchObject({
      phase: "listening",
      partial: "",
      level: 0,
    });
    env.bridge.emit(sessionId, { type: "level", level: 0.6 });
    expect(env.controller.getState().level).toBe(0.6);
    env.bridge.emit(sessionId, { type: "partial", text: "你好世界" });
    expect(env.controller.getState().partial).toBe("你好世界");
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.format).not.toHaveBeenCalled();

    env.controller.handleRelease("body");
    expect(env.bridge.stopCalls).toEqual([{ sessionId, cancel: false }]);
    expect(env.controller.getState().phase).toBe("finalizing");

    env.bridge.emit(sessionId, {
      type: "final",
      text: "你好世界",
      pauses: [{ offset: 2, ms: 400 }],
    });
    expect(env.format).toHaveBeenCalledTimes(1);
    expect(env.format).toHaveBeenCalledWith({
      text: "你好世界",
      locale: "zh-CN",
      before: "Hello",
      after: " world",
      context: "prose",
      pauses: [{ offset: 2, ms: 400 }],
    });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.editor.commit).toHaveBeenCalledWith(createTarget(), "⟦你好世界⟧");
    expect(env.controller.getState().phase).toBe("success");
    // Partial is never written into the document.
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    env.clock.advance(DICTATION_SUCCESS_FADE_MS);
    expect(env.controller.getState()).toMatchObject({ phase: "idle", partial: "" });
  });

  it("ignores late and cross-session events after a session settles", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    const oldHandler = env.bridge.handlers.get(sessionId)!;
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "first" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    env.clock.advance(DICTATION_SUCCESS_FADE_MS);
    expect(env.controller.getState().phase).toBe("idle");

    oldHandler({ type: "final", text: "late duplicate" });
    oldHandler({ type: "partial", text: "late partial" });
    oldHandler({ type: "error", code: "failed" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.controller.getState().phase).toBe("idle");

    const nextSession = await startListening(env);
    expect(nextSession).not.toBe(sessionId);
    oldHandler({ type: "final", text: "cross session" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.controller.getState().phase).toBe("listening");
  });

  it("uses the resolved preference or interface language for the dictation locale", async () => {
    const env = setup({ uiLocale: "en" });
    env.controller.setEnabled(true);
    await flushMicrotasks();
    expect(env.bridge.prepareCalls.at(-1)).toEqual({ locale: "en-US", requestAccess: true });
    env.controller.setLocale("zh-CN");
    await flushMicrotasks();
    expect(env.bridge.prepareCalls.at(-1)).toEqual({ locale: "zh-CN", requestAccess: false });
    expect(env.controller.getState().locale).toBe("zh-CN");
    env.controller.setUiLocale("en");
    expect(env.controller.getState().locale).toBe("zh-CN");
    const reloaded = new DictationController({
      bridge: env.bridge,
      editor: env.editor,
      format: env.format,
      uiLocale: "en",
      storage: env.storage,
      now: env.clock.nowFn,
      setTimer: env.clock.setTimer,
      clearTimer: env.clock.clearTimer,
    });
    expect(reloaded.getState().locale).toBe("zh-CN");
  });

  it("cancels with Esc during preparing before async start resolves and stops late starts", async () => {
    const env = setup();
    await becomeReady(env);
    let resolveStart: (() => void) | null = null;
    env.bridge.startImpl = (input) => {
      env.bridge.handlers.set(input.sessionId, input.onEvent);
      return new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    env.clock.advance(320);
    expect(env.controller.cancelActive("escape")).toBe(true);
    expect(env.controller.getState().phase).toBe("canceled");
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    resolveStart!();
    await flushMicrotasks();
    expect(env.bridge.stopCalls.map((call) => call.cancel)).toContain(true);
    env.bridge.emit(sessionId, { type: "final", text: "late" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    env.clock.advance(DICTATION_CANCELED_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("cancels immediately on release while start is pending and silently clears quick taps", async () => {
    const env = setup();
    await becomeReady(env);
    let resolveStart: (() => void) | null = null;
    env.bridge.startImpl = (input) => {
      env.bridge.handlers.set(input.sessionId, input.onEvent);
      return new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    env.controller.handleRelease("body");
    expect(env.bridge.stopCalls).toEqual([{ sessionId, cancel: true }]);
    expect(env.controller.getState().phase).toBe("idle");
    resolveStart!();
    await flushMicrotasks();
    expect(env.bridge.stopCalls.length).toBeGreaterThanOrEqual(2);
    expect(env.bridge.stopCalls.every((call) => call.cancel)).toBe(true);
    env.bridge.emit(sessionId, { type: "final", text: "ignored" });
    expect(env.editor.commit).not.toHaveBeenCalled();
  });

  it("silently hides very short holds with no transcript and reports no-speech later", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.controller.handleRelease("body");
    env.clock.advance(100);
    env.bridge.emit(sessionId, { type: "final", text: "   " });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState().phase).toBe("idle");

    const second = await startListening(env);
    env.controller.handleRelease("body");
    env.clock.advance(500);
    env.bridge.emit(second, { type: "final", text: "" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState().phase).toBe("no-speech");
    env.clock.advance(DICTATION_NO_SPEECH_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("maps native error events, updates denied permission state and cleans up", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.bridge.emit(sessionId, { type: "error", code: "microphoneDenied" });
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "microphoneDenied",
      permissionStatus: "microphoneDenied",
      partial: "",
      level: 0,
    });
    expect(env.editor.commit).not.toHaveBeenCalled();
    env.clock.advance(DICTATION_ERROR_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");

    const noSpeech = await startListening(env);
    env.clock.advance(400);
    env.bridge.emit(noSpeech, { type: "error", code: "noSpeech" });
    expect(env.controller.getState().phase).toBe("no-speech");

    const canceled = await startListening(env);
    env.clock.advance(400);
    env.bridge.emit(canceled, { type: "error", code: "cancelled" });
    expect(env.controller.getState().phase).toBe("canceled");

    const busy = await startListening(env);
    env.bridge.emit(busy, { type: "error", code: "busy" });
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "busy" });
  });

  it("shows start rejection codes without writing, and preserves permission errors", async () => {
    const env = setup();
    await becomeReady(env);
    env.bridge.startImpl = async () => {
      throw new Error("permissionRequired");
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "permissionRequired",
      permissionStatus: "permissionRequired",
    });
    expect(env.editor.commit).not.toHaveBeenCalled();

    await becomeReady(env);
    env.bridge.startImpl = async () => {
      throw "busy";
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "busy" });
  });

  it("auto-stops at 55 seconds and times out after a short wait when no final arrives", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.clock.advance(DICTATION_MAX_HOLD_MS - 1);
    expect(env.controller.getState().phase).toBe("listening");
    env.clock.advance(1);
    expect(env.controller.getState().phase).toBe("finalizing");
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: false });
    env.clock.advance(DICTATION_AUTO_FINAL_TIMEOUT_MS);
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "timeout" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    env.clock.advance(DICTATION_ERROR_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("commits a final that arrives before the 55-second auto-stop timeout", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.clock.advance(DICTATION_MAX_HOLD_MS);
    expect(env.controller.getState().phase).toBe("finalizing");
    env.bridge.emit(sessionId, { type: "final", text: "久等了" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.controller.getState().phase).toBe("success");
    env.clock.advance(60_000);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("revalidates the target before formatting and maps stale/commit failures", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.editor.valid = false;
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "hello" });
    expect(env.format).not.toHaveBeenCalled();
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "stale" });

    env.editor.valid = true;
    env.editor.commitResult = { status: "composing" };
    const second = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(second, { type: "final", text: "hello" });
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "composing" });

    env.editor.commitResult = { status: "failed" };
    const third = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(third, { type: "final", text: "hello" });
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "failed" });
  });

  it("reports formatter exceptions and empty formatted output without writing", async () => {
    const env = setup();
    vi.mocked(env.format).mockImplementationOnce(() => {
      throw new Error("format boom");
    });
    const sessionId = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "hello" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "failed" });

    vi.mocked(env.format).mockReturnValueOnce("");
    const second = await startListening(env);
    env.controller.handleRelease("body");
    env.clock.advance(400);
    env.bridge.emit(second, { type: "final", text: "hello" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState().phase).toBe("no-speech");
  });

  it("reports stop failures and clears the final timeout", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.bridge.stopImpl = async () => {
      throw new Error("busy");
    };
    env.controller.handleRelease("body");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "busy" });
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
  });

  it("silently stops when canceled during very short unstarted/listening holds", async () => {
    const env = setup();
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const id = env.bridge.startCalls.at(-1)!.sessionId;
    env.controller.cancelActive("blur");
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId: id, cancel: true });
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("ignores events that arrive while the final transaction is being applied", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.editor.commitResult = { status: "applied" };
    env.editor.commit.mockImplementationOnce(() => {
      env.bridge.emit(sessionId, { type: "final", text: "nested" });
      return { status: "applied" };
    });
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "outer" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.controller.getState().phase).toBe("success");
  });
});

describe("DictationController late-result boundaries", () => {
  it("ignores a late final after Escape during listening and after focus interruption", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.clock.advance(320);
    env.bridge.emit(sessionId, { type: "partial", text: "草稿" });
    env.controller.cancelActive("escape");
    expect(env.controller.getState().phase).toBe("canceled");
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    env.bridge.emit(sessionId, { type: "final", text: "不应写入" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState().phase).toBe("canceled");

    const focusEnv = setup();
    const focusSession = await startListening(focusEnv);
    focusEnv.clock.advance(320);
    focusEnv.controller.cancelActive("focus");
    expect(focusEnv.bridge.stopCalls.at(-1)).toEqual({ sessionId: focusSession, cancel: true });
    focusEnv.bridge.emit(focusSession, { type: "final", text: "迟到结果" });
    focusEnv.bridge.emit(focusSession, { type: "partial", text: "迟到部分" });
    focusEnv.bridge.emit(focusSession, { type: "level", level: 0.9 });
    expect(focusEnv.editor.commit).not.toHaveBeenCalled();
    expect(focusEnv.controller.getState()).toMatchObject({ phase: "canceled", level: 0 });
  });

  it("cancels a late start resolution after a delayed release while start is pending", async () => {
    const env = setup();
    await becomeReady(env);
    let resolveStart: (() => void) | null = null;
    env.bridge.startImpl = (input) => {
      env.bridge.handlers.set(input.sessionId, input.onEvent);
      return new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    env.clock.advance(400);
    env.controller.handleRelease("body");
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState().phase).toBe("canceled");
    resolveStart!();
    await flushMicrotasks();
    const cancels = env.bridge.stopCalls.filter(
      (call) => call.sessionId === sessionId && call.cancel,
    );
    expect(cancels.length).toBeGreaterThanOrEqual(2);
    env.bridge.emit(sessionId, { type: "final", text: "迟到" });
    expect(env.editor.commit).not.toHaveBeenCalled();
  });

  it("stays stale after an edit even if the undo later restores identical text", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.editor.valid = false; // content revision bumped by an edit/undo round-trip
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "旧目标" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "stale" });

    env.editor.valid = true;
    const fresh = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(fresh, { type: "final", text: "新目标" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
  });
});

describe("DictationController permissions, hints and preferences", () => {
  it("asks for access only on explicit enable, never starts recording, and allows retry", async () => {
    const env = setup();
    expect(env.bridge.prepareCalls).toHaveLength(0);
    env.bridge.prepareImpl = async () => "microphoneDenied";
    env.controller.setEnabled(true);
    await flushMicrotasks();
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: true }]);
    expect(env.bridge.startCalls).toHaveLength(0);
    // A denied first authorization must not persist "enabled": the stored
    // preference never claims a capability the Mac did not grant.
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      permissionStatus: "microphoneDenied",
      permissionNotice: null,
      phase: "idle",
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences") ?? "{}").not.toContain(
      '"bodyLongPressEnabled":true',
    );

    env.bridge.prepareImpl = async () => "ready";
    await env.controller.refreshPermission(true);
    expect(env.bridge.prepareCalls.at(-1)).toEqual({ locale: "zh-CN", requestAccess: true });
    expect(env.controller.getState()).toMatchObject({
      permissionStatus: "ready",
      permissionNotice: "ready",
      enabled: false,
    });
    expect(env.bridge.startCalls).toHaveLength(0);

    // The switch is the single explicit authorization entry: a successful
    // enable persists the preference and clears the transient notice later.
    env.controller.setEnabled(true);
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      permissionStatus: "ready",
      permissionNotice: "ready",
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences")).toContain(
      '"bodyLongPressEnabled":true',
    );
    env.clock.advance(2_800);
    expect(env.controller.getState().permissionNotice).toBeNull();

    env.controller.setEnabled(false);
    expect(env.controller.getState()).toMatchObject({ enabled: false, hintDismissed: true });
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("ignores stale prepare responses from older requests", async () => {
    const env = setup();
    const resolvers: Array<(status: DictationPrepareStatus) => void> = [];
    env.bridge.prepareImpl = () =>
      new Promise<DictationPrepareStatus>((resolve) => {
        resolvers.push(resolve);
      });
    const first = env.controller.refreshPermission(false);
    const second = env.controller.refreshPermission(false);
    resolvers[1]!("ready");
    await second;
    expect(env.controller.getState().permissionStatus).toBe("ready");
    resolvers[0]!("speechDenied");
    await first;
    expect(env.controller.getState().permissionStatus).toBe("ready");
  });

  it("blocks body/button starts when permission is not ready and shows actionable permission errors", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "speechDenied";
    env.controller.setEnabled(true);
    await flushMicrotasks();
    // Enabling is refused, so both the body and button entry are unavailable.
    expect(env.controller.canArm("button")).toBe(false);
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      permissionStatus: "speechDenied",
    });
    // The first body hold only surfaces the one-time enable hint.
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.controller.getState().phase).toBe("hint");
    env.controller.cancelActive("escape");
    expect(env.controller.getState().phase).toBe("idle");
    // After the one-time hint the body path bypasses completely (no capture,
    // no click swallowing); the reason and Retry live in the mic popover.
    expect(env.controller.canArm("body")).toBe(false);
    expect(env.controller.handleHoldStart("body")).toBe(false);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("shows the first-run body hint once, persists dismissal and never starts recording", async () => {
    const env = setup();
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState().phase).toBe("hint");
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.storage.entries.get("inkpoint-dictation-preferences")).toContain(
      '"hintDismissed":true',
    );
    env.clock.advance(DICTATION_HINT_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.controller.canArm("body")).toBe(false);
    expect(env.controller.handleHoldStart("body")).toBe(false);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.bridge.prepareCalls).toHaveLength(0);
  });

  it("cancels active sessions when disabled or disposed and clears timers", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.controller.setEnabled(false);
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState()).toMatchObject({ phase: "idle", enabled: false });
    expect(env.clock.pendingCount()).toBe(0);

    const secondEnv = setup();
    const secondId = await startListening(secondEnv);
    secondEnv.controller.dispose();
    expect(secondEnv.bridge.stopCalls.at(-1)).toEqual({ sessionId: secondId, cancel: true });
    expect(secondEnv.controller.getState()).toMatchObject({ phase: "idle", partial: "" });
    secondEnv.bridge.emit(secondId, { type: "final", text: "late" });
    expect(secondEnv.editor.commit).not.toHaveBeenCalled();
  });

  it("mic button and Space hold are independent of the body switch once ready", async () => {
    const env = setup();
    env.editor.canArmResult = true;
    expect(env.controller.getState().enabled).toBe(false);
    // Unknown permission is queried passively (prepare(false)) only during the
    // button hold; once ready while still held, the session starts.
    expect(env.controller.canArm("button")).toBe(true);
    expect(env.controller.handleHoldStart("button")).toBe(true);
    await flushMicrotasks();
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: false }]);
    expect(env.bridge.startCalls).toHaveLength(1);
    expect(env.controller.getState().enabled).toBe(false);

    const readyEnv = setup();
    await readyEnv.controller.refreshPermission(false);
    expect(readyEnv.controller.getState().enabled).toBe(false);
    expect(readyEnv.controller.canArm("button")).toBe(true);
    expect(readyEnv.controller.handleHoldStart("button")).toBe(true);
    expect(readyEnv.bridge.startCalls).toHaveLength(1);
    expect(readyEnv.bridge.prepareCalls.some((call) => call.requestAccess)).toBe(false);
  });

  it("never auto-starts when button permission probe resolves after release or cancel", async () => {
    const opened: string[] = [];
    const env = setup({ onRequestMenu: () => opened.push("menu") });
    env.editor.canArmResult = true;
    let resolvePrepare: ((status: DictationPrepareStatus) => void) | null = null;
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvePrepare = resolve;
      });
    expect(env.controller.canArm("button")).toBe(true);
    expect(env.controller.handleHoldStart("button")).toBe(true);
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: false }]);
    env.controller.handleRelease("button");
    expect(opened).toEqual(["menu"]);
    resolvePrepare!("ready");
    await flushMicrotasks();
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.controller.getState().phase).toBe("idle");

    const cancelMenu: string[] = [];
    const cancelEnv = setup({ onRequestMenu: () => cancelMenu.push("menu") });
    cancelEnv.editor.canArmResult = true;
    let resolveSecond: ((status: DictationPrepareStatus) => void) | null = null;
    cancelEnv.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolveSecond = resolve;
      });
    expect(cancelEnv.controller.handleHoldStart("button")).toBe(true);
    cancelEnv.controller.cancelActive("blur");
    resolveSecond!("ready");
    await flushMicrotasks();
    expect(cancelEnv.bridge.startCalls).toHaveLength(0);
    expect(cancelMenu).toHaveLength(0);
  });

  it("guides denied button/space holds to the menu without requesting access or recording", async () => {
    const env = setup();
    env.editor.canArmResult = true;
    env.bridge.prepareImpl = async () => "microphoneDenied";
    await env.controller.refreshPermission(false);
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: false }]);
    expect(env.controller.getState().permissionStatus).toBe("microphoneDenied");
    expect(env.controller.canArm("button")).toBe(false);
    expect(env.controller.handleHoldStart("button")).toBe(false);
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.bridge.prepareCalls.every((call) => !call.requestAccess)).toBe(true);
  });

  it("dismisses transient feedback with Escape and ignores unsupported prepare rejections safely", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => {
      throw new Error("weird native payload");
    };
    await env.controller.refreshPermission(false);
    expect(env.controller.getState()).toMatchObject({
      permissionStatus: "failed",
      permissionErrorCode: "failed",
    });
    env.controller.setEnabled(false);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState().phase).toBe("hint");
    expect(env.controller.cancelActive("escape")).toBe(true);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.controller.cancelActive("escape")).toBe(false);
  });
});

describe("DictationController recovery paths", () => {
  it("recovers when context resolution throws during final handling", async () => {
    const env = setup();
    env.editor.resolveContext.mockImplementationOnce(() => {
      throw new Error("context failed");
    });
    const sessionId = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(sessionId, { type: "final", text: "你好" });
    expect(env.editor.commit).not.toHaveBeenCalled();
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "failed" });
    env.clock.advance(DICTATION_ERROR_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
    // A later valid session still works after the formatting failure.
    env.editor.resolveContext.mockImplementation(() => "prose");
    const next = await startListening(env);
    env.controller.handleRelease("body");
    env.bridge.emit(next, { type: "final", text: "再来" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
  });

  it("restores an actionable permission state when a pending enable is cancelled", async () => {
    const env = setup();
    let resolvePrepare: ((status: DictationPrepareStatus) => void) | null = null;
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvePrepare = resolve;
      });
    env.controller.setEnabled(true);
    expect(env.controller.getState()).toMatchObject({
      enablePending: true,
      permissionStatus: "checking",
      permissionRequested: true,
    });
    env.controller.setEnabled(false);
    const recovered = env.controller.getState();
    expect(recovered).toMatchObject({
      enabled: false,
      enablePending: false,
      permissionStatus: "unknown",
      permissionRequested: false,
    });
    // The pre-request explanation + Allow entry are available again.
    expect(
      dictationPermissionCopy(
        recovered.permissionStatus,
        recovered.permissionErrorCode,
        recovered.permissionRequested,
      ),
    ).toBe("开启时需允许使用麦克风和语音识别");
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: true }]);
    expect(env.bridge.startCalls).toHaveLength(0);
    resolvePrepare!("ready");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      permissionStatus: "unknown",
      permissionRequested: false,
    });
    expect(env.bridge.startCalls).toHaveLength(0);
  });
});

describe("DictationController explicit permission flow", () => {
  it("keeps an in-flight enable request authoritative against passive rechecks", async () => {
    const env = setup();
    let resolvePrepare: ((status: DictationPrepareStatus) => void) | null = null;
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvePrepare = resolve;
      });
    env.controller.setEnabled(true);
    expect(env.controller.getState()).toMatchObject({
      enablePending: true,
      enabled: false,
      permissionStatus: "checking",
    });
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: true }]);
    // Reopening the menu / passive recheck must not supersede the explicit ask.
    await env.controller.refreshPermission(false);
    expect(env.bridge.prepareCalls).toHaveLength(1);
    expect(env.controller.getState().enablePending).toBe(true);
    resolvePrepare!("ready");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      enablePending: false,
      permissionStatus: "ready",
      permissionNotice: "ready",
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences")).toContain(
      '"bodyLongPressEnabled":true',
    );
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("cancels a pending enable when switched off and ignores its late grant", async () => {
    const env = setup();
    let resolvePrepare: ((status: DictationPrepareStatus) => void) | null = null;
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvePrepare = resolve;
      });
    env.controller.setEnabled(true);
    env.controller.setEnabled(false);
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      enablePending: false,
      permissionStatus: "unknown",
    });
    resolvePrepare!("ready");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      enablePending: false,
      phase: "idle",
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences") ?? "").not.toContain(
      '"bodyLongPressEnabled":true',
    );
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("re-queries the latest language when changed during an in-flight enable", async () => {
    const env = setup();
    const resolvers: Array<(status: DictationPrepareStatus) => void> = [];
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      });
    env.controller.setEnabled(true);
    env.controller.setLocale("en-US");
    expect(env.bridge.prepareCalls).toEqual([
      { locale: "zh-CN", requestAccess: true },
      { locale: "en-US", requestAccess: true },
    ]);
    expect(env.controller.getState()).toMatchObject({
      locale: "en-US",
      enablePending: true,
      enabled: false,
    });
    resolvers[0]!("ready");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({ enabled: false, enablePending: true });
    resolvers[1]!("ready");
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      enablePending: false,
      permissionStatus: "ready",
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences")).toContain('"locale":"en-US"');
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("allow entry grants mic/Space permission without enabling the body switch", async () => {
    const env = setup();
    await env.controller.refreshPermission(false);
    env.bridge.prepareImpl = async () => "ready";
    await env.controller.refreshPermission(true);
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      permissionStatus: "ready",
      permissionNotice: "ready",
      permissionRequested: true,
    });
    expect(env.storage.entries.get("inkpoint-dictation-preferences") ?? "").not.toContain(
      '"bodyLongPressEnabled":true',
    );
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.controller.canArm("button")).toBe(true);
    expect(env.controller.handleHoldStart("button")).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(1);
    env.clock.advance(2_800);
    expect(env.controller.getState().permissionNotice).toBeNull();
  });

  it("denied allow request stays off with reason and no recording", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "microphoneDenied";
    await env.controller.refreshPermission(true);
    expect(env.controller.getState()).toMatchObject({
      enabled: false,
      permissionStatus: "microphoneDenied",
      permissionRequested: true,
      permissionNotice: null,
    });
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.controller.canArm("button")).toBe(false);
  });

  it("waits past the old 1.5s mark for a late valid final and ignores partials", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.clock.advance(DICTATION_MAX_HOLD_MS);
    expect(env.controller.getState().phase).toBe("finalizing");
    env.clock.advance(3_000);
    expect(env.controller.getState().phase).toBe("finalizing");
    env.bridge.emit(sessionId, { type: "partial", text: "不应提交" });
    env.bridge.emit(sessionId, { type: "final", text: "最终文本" });
    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.format).toHaveBeenCalledWith(expect.objectContaining({ text: "最终文本" }));
    expect(env.controller.getState().phase).toBe("success");
    expect(env.editor.resolveContext).toHaveBeenCalledTimes(1);
  });

  it("cleans up after the extended auto-stop timeout when no final arrives", async () => {
    const env = setup();
    await startListening(env);
    env.clock.advance(DICTATION_MAX_HOLD_MS);
    env.clock.advance(DICTATION_AUTO_FINAL_TIMEOUT_MS - 1);
    expect(env.controller.getState().phase).toBe("finalizing");
    env.clock.advance(1);
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "timeout" });
    expect(env.editor.commit).not.toHaveBeenCalled();
  });
});

describe("DictationController first-run permission copy", () => {
  it("treats denied/required states before any request as informational", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "permissionRequired";
    await env.controller.refreshPermission(false);
    expect(env.controller.getState()).toMatchObject({
      permissionStatus: "permissionRequired",
      permissionRequested: false,
    });
    expect(dictationNeedsRetry("permissionRequired", false)).toBe(false);
    expect(dictationPermissionCopy("permissionRequired", null, false)).toBe(
      "开启时需允许使用麦克风和语音识别",
    );
    expect(dictationNeedsRetry("microphoneDenied", false)).toBe(false);
    expect(dictationPermissionCopy("microphoneDenied", null, false)).toBe(
      "开启时需允许使用麦克风和语音识别",
    );

    // The explicit enable marks the request and then the real reason appears.
    env.controller.setEnabled(true);
    await flushMicrotasks();
    expect(env.controller.getState().permissionRequested).toBe(true);
    expect(dictationNeedsRetry("permissionRequired", true)).toBe(true);
    expect(dictationPermissionCopy("permissionRequired", null, true)).toContain("系统提示");
    expect(dictationPermissionCopy("microphoneDenied", null, true)).toContain("系统设置");
  });
});

describe("DictationController privacy boundary", () => {
  it("never persists transcript text and never logs speech content", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    try {
      const env = setup();
      const sessionId = await startListening(env);
      await emitEvent(env, sessionId, { type: "level", level: 0.4 });
      await emitEvent(env, sessionId, { type: "partial", text: "机密口述内容" });
      env.controller.handleRelease("body");
      await emitEvent(env, sessionId, { type: "final", text: "机密口述内容" });
      expect(env.editor.commit).toHaveBeenCalledTimes(1);

      const stored = [...env.storage.entries.entries()].map(([key, value]) => `${key}=${value}`);
      expect(stored).toHaveLength(1);
      const [record] = stored;
      expect(record).toContain("inkpoint-dictation-preferences=");
      expect(record).not.toContain("机密口述内容");
      expect(record).not.toContain("text");
      expect(JSON.parse(record.slice(record.indexOf("=") + 1))).toEqual({
        locale: null,
        bodyLongPressEnabled: true,
        hintDismissed: false,
      });
      const logged = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n");
      expect(logged).not.toContain("机密口述内容");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
