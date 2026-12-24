import { describe, expect, it, vi } from "vitest";
import {
  DICTATION_AUTO_FINAL_TIMEOUT_MS,
  DICTATION_CANCELED_SHOW_MS,
  DICTATION_ERROR_SHOW_MS,
  DICTATION_MAX_HOLD_MS,
  DICTATION_MIC_STOP_RETRY_DELAYS_MS,
  DICTATION_NO_SPEECH_SHOW_MS,
  DICTATION_STOP_FINAL_TIMEOUT_MS,
  DICTATION_SUCCESS_FADE_MS,
} from "../../src/dictation/constants";
import { DictationController } from "../../src/dictation/controller";
import { previewStatusCopy } from "../../src/dictation/messages";
import type {
  DictationEditorAdapter,
  DictationEditorTarget,
} from "../../src/dictation/editor-adapter";
import type {
  DictationBridge,
  DictationEvent,
  DictationFormatter,
  DictationFormatContext,
  DictationHapticPattern,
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
  readonly confirmStoppedCalls: string[][] = [];
  readonly hapticCalls: DictationHapticPattern[] = [];
  readonly handlers = new Map<string, (event: DictationEvent) => void>();
  hapticImpl: ((pattern: DictationHapticPattern) => void | Promise<void>) | null = null;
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
  stopImpl: ((input: { sessionId: string; cancel: boolean }) => Promise<boolean>) | null = null;
  confirmStoppedImpl: ((sessionIds: readonly string[]) => Promise<readonly string[]>) | null = null;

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
  stop(input: { sessionId: string; cancel: boolean }): Promise<boolean> {
    this.stopCalls.push(input);
    if (this.stopImpl) return this.stopImpl(input);
    return Promise.resolve(true);
  }
  confirmStopped(sessionIds: readonly string[]): Promise<readonly string[]> {
    this.confirmStoppedCalls.push([...sessionIds]);
    if (this.confirmStoppedImpl) return this.confirmStoppedImpl(sessionIds);
    return Promise.resolve([]);
  }
  haptic(pattern: DictationHapticPattern): void | Promise<void> {
    this.hapticCalls.push(pattern);
    if (this.hapticImpl) return this.hapticImpl(pattern);
    return undefined;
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

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

function setup(
  options: {
    readonly uiLocale?: string;
    readonly enabled?: boolean;
    readonly locale?: "zh-CN" | "en-US" | null;
    readonly hapticFeedback?: boolean;
    readonly onMicrophoneActiveChange?: (active: boolean) => void;
  } = {},
) {
  const clock = new ManualClock();
  const bridge = new FakeBridge();
  const editor = new FakeEditor();
  const format: DictationFormatter = vi.fn((input) => `⟦${input.text}⟧`);
  const micEvents: boolean[] = [];
  let id = 0;
  const controller = new DictationController({
    bridge,
    editor,
    format,
    uiLocale: options.uiLocale ?? "zh",
    config: {
      enabled: options.enabled ?? false,
      locale: options.locale ?? null,
      hapticFeedback: options.hapticFeedback ?? true,
    },
    now: clock.nowFn,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    createId: () => `session-${++id}`,
    onMicrophoneActiveChange: (active) => {
      micEvents.push(active);
      options.onMicrophoneActiveChange?.(active);
    },
  });
  return { controller, bridge, editor, format, clock, micEvents };
}

/**
 * 模拟「用户在设置里开启听写」：设置页拿到 `ready` 后把 `enabled: true` 同步给控制器。
 * 权限探测本身归设置页，因此这里直接给配置，不经过 setEnabled。
 */
async function enable(env: ReturnType<typeof setup>): Promise<void> {
  env.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
  await flushMicrotasks();
}

/**
 * 权限失效是**粘性**状态：下一次长按会直接给原因而不是启动。恢复只能靠被动重查
 * （宿主在窗口重新获得焦点时做的那一次）。这里显式模拟该重查。
 */
async function recoverPermission(env: ReturnType<typeof setup>): Promise<void> {
  env.bridge.prepareImpl = async () => "ready";
  await env.controller.refreshPermission(false);
  expect(env.controller.getState().permissionStatus).toBe("ready");
}

async function emitEvent(
  env: ReturnType<typeof setup>,
  sessionId: string,
  event: DictationEvent,
): Promise<void> {
  env.bridge.emit(sessionId, event);
  await flushMicrotasks();
}

/** 开启听写并等到被动权限探测落地（`ready` 之前也不会阻止启动，但测试要确定态）。 */
async function becomeReady(env: ReturnType<typeof setup>): Promise<void> {
  await enable(env);
}

async function startListening(env: ReturnType<typeof setup>): Promise<string> {
  await becomeReady(env);
  expect(env.controller.handleHoldStart("body")).toBe(true);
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

  it("resolves the dictation locale from the explicit choice or the interface language", async () => {
    const env = setup({ uiLocale: "en" });
    expect(env.controller.getState().locale).toBe("en-US");

    // 界面语言变化只影响「跟随界面语言」：显式选择会一直被尊重。
    env.controller.setUiLocale("zh");
    expect(env.controller.getState().locale).toBe("zh-CN");

    env.controller.syncExternalConfig({ enabled: true, locale: "en-US", hapticFeedback: true });
    expect(env.controller.getState()).toMatchObject({ enabled: true, locale: "en-US" });
    env.controller.setUiLocale("ja");
    expect(env.controller.getState().locale).toBe("en-US");

    // 新宿主（应用重启）拿到同一份设置后语言一致。
    const reloaded = new DictationController({
      bridge: env.bridge,
      editor: env.editor,
      format: env.format,
      uiLocale: "ja",
      config: { enabled: true, locale: "en-US", hapticFeedback: true },
      now: env.clock.nowFn,
      setTimer: env.clock.setTimer,
      clearTimer: env.clock.clearTimer,
    });
    expect(reloaded.getState()).toMatchObject({ enabled: true, locale: "en-US" });
  });

  it("syncs config changes one-way and never persists preferences itself", async () => {
    const env = setup();
    expect(env.controller.getState()).toMatchObject({ enabled: false, locale: "zh-CN" });

    env.controller.syncExternalConfig({ enabled: true, locale: "en-US", hapticFeedback: true });
    expect(env.controller.getState()).toMatchObject({ enabled: true, locale: "en-US" });
    // 开启后被动检查一次权限，但绝不请求授权、绝不开始录音。
    await flushMicrotasks();
    expect(env.bridge.prepareCalls.every((call) => !call.requestAccess)).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(0);

    // 关闭时立刻取消在途会话（麦克风不能还开着）。
    await startListening(env);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    env.controller.syncExternalConfig({ enabled: false, locale: "en-US", hapticFeedback: true });
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState()).toMatchObject({ enabled: false, phase: "idle" });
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
    // 权限失效后长按不再启动（直接给原因）；恢复后照常工作。
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(1);
    await recoverPermission(env);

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

  it("treats native noSpeech as a calm no-speech state with friendly copy and no error buzz", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
    env.controller.handleRelease("body");
    env.clock.advance(400);
    await emitEvent(env, sessionId, { type: "error", code: "noSpeech" });
    expect(env.controller.getState()).toMatchObject({
      phase: "no-speech",
      errorCode: null,
      permissionStatus: "ready",
      partial: "",
    });
    expect(env.editor.commit).not.toHaveBeenCalled();
    // Silent sessions must not buzz the dictationInterrupt error haptic.
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
    expect(previewStatusCopy("no-speech", null, false)).toBe("没有听到语音，请再试一次");
    env.clock.advance(DICTATION_NO_SPEECH_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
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

    await recoverPermission(env);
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

describe("DictationController permission gating", () => {
  it("never starts recording while the setting is off, and never probes on its own", async () => {
    const env = setup();
    expect(env.controller.getState().enabled).toBe(false);
    expect(env.controller.canArm("body")).toBe(false);
    expect(env.controller.handleHoldStart("body")).toBe(false);
    expect(env.controller.getState().phase).toBe("idle");
    // 未开启时既无提示浮条，也不探测权限：正文按压完全不被拦截。
    expect(env.bridge.prepareCalls).toHaveLength(0);
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.editor.capture).not.toHaveBeenCalled();
  });

  it("passively rechecks permission when the setting flips on, without requesting access", async () => {
    const env = setup();
    await enable(env);
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: false }]);
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      permissionStatus: "ready",
    });
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("shows the actionable reason bar instead of starting when permission is a known failure", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "speechDenied";
    await enable(env);
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      permissionStatus: "speechDenied",
    });
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "speechDenied",
    });
    expect(env.bridge.startCalls).toHaveLength(0);
    expect(env.editor.capture).not.toHaveBeenCalled();
  });

  it.each([
    "localeUnsupported",
    "resourcesRequired",
    "backendUnavailable",
    "noAudioDevice",
  ] as const)(
    "blocks hold-to-dictate for macOS 26+ status %s without starting the microphone",
    async (status) => {
      const env = setup();
      env.bridge.prepareImpl = async () => status;
      await enable(env);
      expect(env.controller.getState()).toMatchObject({
        enabled: true,
        permissionStatus: status,
      });
      expect(env.controller.canArm("body")).toBe(true);
      expect(env.controller.handleHoldStart("body")).toBe(true);
      expect(env.controller.getState()).toMatchObject({
        phase: "error",
        errorCode: status,
      });
      expect(env.bridge.startCalls).toHaveLength(0);
      expect(env.editor.capture).not.toHaveBeenCalled();
    },
  );

  it("records resourcesRequired from a runtime error so the next hold does not start", async () => {
    const env = setup();
    await enable(env);
    const sessionId = await startListening(env);
    env.bridge.emit(sessionId, { type: "error", code: "resourcesRequired" });
    await flushMicrotasks();
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "resourcesRequired",
      permissionStatus: "resourcesRequired",
      permissionErrorCode: null,
    });
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(1);
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "resourcesRequired",
    });
  });

  it("starts straight away while the initial passive probe is still unknown", async () => {
    // 刚打开应用就长按正文：初始被动探测还在飞，此时不能误报 unavailable，
    // 必须直接走 bridge.start 让原生侧给出精确错误码。
    const env = setup();
    let resolvePrepare: ((status: DictationPrepareStatus) => void) | null = null;
    env.bridge.prepareImpl = () =>
      new Promise((resolve) => {
        resolvePrepare = resolve;
      });
    env.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    expect(env.controller.getState()).toMatchObject({
      enabled: true,
      permissionStatus: "checking",
    });
    expect(env.controller.canArm("body")).toBe(true);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.bridge.startCalls).toHaveLength(1);
    expect(env.controller.getState().phase).toBe("preparing");
    resolvePrepare!("ready");
    await flushMicrotasks();
    expect(env.controller.getState().permissionStatus).toBe("ready");
  });

  it("ignores stale passive probe results from older requests", async () => {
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

  it("maps an unknown prepare rejection to failed and keeps the reason actionable", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => {
      throw new Error("weird native payload");
    };
    await enable(env);
    expect(env.controller.getState()).toMatchObject({
      permissionStatus: "failed",
      permissionErrorCode: "failed",
    });
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState()).toMatchObject({ phase: "error", errorCode: "failed" });
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("does not swallow body presses when the editor refuses to arm", async () => {
    const env = setup();
    await enable(env);
    env.editor.canArmResult = false;
    expect(env.controller.canArm("body")).toBe(false);
    // capture 失败于 blocked / unavailable 时返回 false，让普通编辑继续。
    env.editor.canArmResult = true;
    env.editor.captureResult = { ok: false, reason: "blocked" };
    expect(env.controller.handleHoldStart("body")).toBe(false);
    expect(env.bridge.startCalls).toHaveLength(0);
    // 选区/输入法竞态（非 blocked/unavailable）安静忽略，但这次按压仍被消费。
    env.editor.captureResult = { ok: false, reason: "selection" };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState().phase).toBe("idle");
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

  it("cancels the active session when the setting is turned off mid-recording", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.controller.syncExternalConfig({ enabled: false, locale: null, hapticFeedback: true });
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState()).toMatchObject({ phase: "idle", enabled: false });
    expect(env.clock.pendingCount()).toBe(0);
    // 关闭后即使原生侧补发 final 也不会写入文档。
    env.bridge.emit(sessionId, { type: "final", text: "late" });
    expect(env.editor.commit).not.toHaveBeenCalled();
  });

  it("stops everything on dispose and ignores late finals", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.controller.dispose();
    expect(env.bridge.stopCalls.at(-1)).toEqual({ sessionId, cancel: true });
    expect(env.controller.getState()).toMatchObject({ phase: "idle", partial: "" });
    env.bridge.emit(sessionId, { type: "final", text: "late" });
    expect(env.editor.commit).not.toHaveBeenCalled();
  });

  it("dismisses transient feedback with Escape", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "microphoneDenied";
    await enable(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState().phase).toBe("error");
    expect(env.controller.cancelActive("escape")).toBe(true);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.controller.cancelActive("escape")).toBe(false);
  });
});

describe("DictationController runtime permission loss", () => {
  it("writes a revoked permission back into state so the next hold explains itself", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    expect(env.controller.getState().permissionStatus).toBe("ready");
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
    // 下一次长按不再尝试启动，而是立刻给出原因（浮条带「打开设置」）。
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "microphoneDenied",
    });
    expect(env.bridge.startCalls).toHaveLength(1);
  });

  it("records unavailable from a disabled-dictation recognition error and recovers on passive recheck", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.bridge.emit(sessionId, { type: "error", code: "unavailable" });
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "unavailable",
      permissionStatus: "unavailable",
      permissionErrorCode: null,
      partial: "",
      level: 0,
    });
    expect(env.editor.commit).not.toHaveBeenCalled();
    env.clock.advance(DICTATION_ERROR_SHOW_MS);
    expect(env.controller.getState().phase).toBe("idle");
    // 下一次长按不再尝试启动，而是立刻给出系统听写未开启的原因浮条（含「打开设置」）。
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "unavailable",
    });
    expect(env.bridge.startCalls).toHaveLength(1);
    env.clock.advance(DICTATION_ERROR_SHOW_MS);
    // 用户去系统设置开启听写后回到窗口：被动重查恢复 ready，随后可正常启动。
    await recoverPermission(env);
    expect(env.controller.getState().permissionStatus).toBe("ready");
    expect(env.controller.handleHoldStart("body")).toBe(true);
    await flushMicrotasks();
    expect(env.bridge.startCalls).toHaveLength(2);
  });

  it("keeps non-permission failures out of the permission state", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.bridge.emit(sessionId, { type: "error", code: "timeout" });
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "timeout",
      permissionStatus: "ready",
    });
  });
});

describe("DictationController transient feedback dismissal", () => {
  it("dismisses the permission error bar when the user opens settings from it", async () => {
    // 浮条上的「打开设置」必须先把浮条关掉再跳转，否则设置页盖上来后错误还挂在下面。
    const env = setup();
    env.bridge.prepareImpl = async () => "microphoneDenied";
    await enable(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "microphoneDenied",
    });
    expect(env.controller.cancelActive("settings")).toBe(true);
    expect(env.controller.getState()).toMatchObject({ phase: "idle", errorCode: null });
    // 已回到 idle，重复调用不再声称处理过任何东西。
    expect(env.controller.cancelActive("settings")).toBe(false);
  });

  it("keeps Escape working and ignores unrelated reasons with no transient feedback", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "speechDenied";
    await enable(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    // 其它 reason（blur / document / dialog…）在无会话时不得清掉错误浮条：
    // 它们由宿主在会话期间调用，无会话时没有可取消的东西。
    expect(env.controller.cancelActive("blur")).toBe(false);
    expect(env.controller.getState().phase).toBe("error");
    expect(env.controller.cancelActive("escape")).toBe(true);
    expect(env.controller.getState().phase).toBe("idle");
  });
});

describe("DictationController config-driven rechecks", () => {
  it("rechecks passively when the language changes while already enabled", async () => {
    const env = setup();
    await enable(env);
    expect(env.controller.getState()).toMatchObject({ enabled: true, locale: "zh-CN" });
    expect(env.controller.getState().permissionStatus).toBe("ready");

    env.bridge.prepareCalls.length = 0;
    env.controller.syncExternalConfig({ enabled: true, locale: "en-US", hapticFeedback: true });
    await flushMicrotasks();
    // 语言变了 ⇒ 必须用新语言重新被动检查，否则会拿旧语言的支持结论去启动。
    expect(env.bridge.prepareCalls).toEqual([{ locale: "en-US", requestAccess: false }]);
    expect(env.controller.getState()).toMatchObject({ enabled: true, locale: "en-US" });
    expect(env.bridge.startCalls).toHaveLength(0);
  });

  it("rechecks passively when the permission is not ready even if nothing else changed", async () => {
    const env = setup();
    env.bridge.prepareImpl = async () => "microphoneDenied";
    await enable(env);
    expect(env.controller.getState().permissionStatus).toBe("microphoneDenied");

    // 用户在系统设置里改回权限后回到应用：配置对象相同，但仍需重新确认。
    env.bridge.prepareCalls.length = 0;
    env.bridge.prepareImpl = async () => "ready";
    env.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    await flushMicrotasks();
    expect(env.bridge.prepareCalls).toEqual([{ locale: "zh-CN", requestAccess: false }]);
    expect(env.controller.getState().permissionStatus).toBe("ready");
  });

  it("does not recheck when an already-ready config is re-synced unchanged", async () => {
    // 稳态下重复同步（父组件重渲染 / 跨窗口广播）不该产生额外探测。
    const env = setup();
    await enable(env);
    expect(env.controller.getState().permissionStatus).toBe("ready");
    env.bridge.prepareCalls.length = 0;
    env.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    await flushMicrotasks();
    expect(env.bridge.prepareCalls).toHaveLength(0);
  });
});

describe("DictationController haptic feedback", () => {
  it("buzzes dictationStart immediately at the hold threshold when permission is ready and stays silent through listening, level, partial and normal completion", async () => {
    const env = setup();
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    // 权限 ready：满 450ms 瞬间即刻起震，不等 native start / listening。
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;

    await emitEvent(env, sessionId, { type: "listening" });
    await emitEvent(env, sessionId, { type: "listening" });
    await emitEvent(env, sessionId, { type: "level", level: 0.5 });
    await emitEvent(env, sessionId, { type: "partial", text: "你好" });
    env.controller.handleRelease("body");
    await emitEvent(env, sessionId, { type: "final", text: "你好" });

    expect(env.editor.commit).toHaveBeenCalledTimes(1);
    expect(env.controller.getState().phase).toBe("success");
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
  });

  it("delays dictationStart until native listening when initial permission is unknown or checking", async () => {
    // unknown：构造后尚未完成初始权限探测。
    const unknown = setup({ enabled: true });
    expect(unknown.controller.getState().permissionStatus).toBe("unknown");
    expect(unknown.controller.handleHoldStart("body")).toBe(true);
    expect(unknown.bridge.hapticCalls).toEqual([]);
    const unknownSession = unknown.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(unknown, unknownSession, { type: "listening" });
    expect(unknown.bridge.hapticCalls).toEqual(["dictationStart"]);
    await emitEvent(unknown, unknownSession, { type: "listening" });
    expect(unknown.bridge.hapticCalls).toEqual(["dictationStart"]);

    // checking：被动探测还在飞，同样等首次 native listening 才起震。
    const checking = setup();
    checking.bridge.prepareImpl = () => new Promise<DictationPrepareStatus>(() => {});
    checking.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: true });
    expect(checking.controller.getState().permissionStatus).toBe("checking");
    expect(checking.controller.handleHoldStart("body")).toBe(true);
    expect(checking.bridge.hapticCalls).toEqual([]);
    const checkingSession = checking.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(checking, checkingSession, { type: "listening" });
    expect(checking.bridge.hapticCalls).toEqual(["dictationStart"]);
  });

  it("buzzes dictationInterrupt once when an active session is canceled, but not on short silent taps", async () => {
    const canceled = setup();
    const sessionId = await startListening(canceled);
    canceled.clock.advance(320);
    expect(canceled.controller.cancelActive("escape")).toBe(true);
    expect(canceled.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
    await emitEvent(canceled, sessionId, { type: "final", text: "late" });
    expect(canceled.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    // <300ms 且无转写的极短静默松手：只有起振，不补打断震感。
    const silentTap = setup();
    await becomeReady(silentTap);
    silentTap.bridge.startImpl = (input) => {
      silentTap.bridge.handlers.set(input.sessionId, input.onEvent);
      return new Promise<void>(() => {});
    };
    expect(silentTap.controller.handleHoldStart("body")).toBe(true);
    silentTap.controller.handleRelease("body");
    expect(silentTap.bridge.hapticCalls).toEqual(["dictationStart"]);

    const silentBlur = setup();
    await becomeReady(silentBlur);
    expect(silentBlur.controller.handleHoldStart("body")).toBe(true);
    silentBlur.clock.advance(120);
    expect(silentBlur.controller.cancelActive("blur")).toBe(true);
    expect(silentBlur.bridge.hapticCalls).toEqual(["dictationStart"]);
  });

  it("buzzes dictationInterrupt once on max hold, final timeout and write failures", async () => {
    const maxHold = setup();
    const sessionId = await startListening(maxHold);
    maxHold.clock.advance(DICTATION_MAX_HOLD_MS);
    expect(maxHold.controller.getState().phase).toBe("finalizing");
    expect(maxHold.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
    await emitEvent(maxHold, sessionId, { type: "final", text: "久等了" });
    expect(maxHold.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    const finalTimeout = setup();
    await startListening(finalTimeout);
    finalTimeout.controller.handleRelease("body");
    finalTimeout.clock.advance(DICTATION_STOP_FINAL_TIMEOUT_MS);
    expect(finalTimeout.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "timeout",
    });
    expect(finalTimeout.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    const stale = setup();
    const staleSession = await startListening(stale);
    stale.editor.valid = false;
    stale.controller.handleRelease("body");
    await emitEvent(stale, staleSession, { type: "final", text: "旧目标" });
    expect(stale.controller.getState()).toMatchObject({ phase: "error", errorCode: "stale" });
    expect(stale.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
  });

  it("dedupes dictationInterrupt after max hold while keeping the first cue", async () => {
    const finalTimeout = setup();
    await startListening(finalTimeout);
    finalTimeout.clock.advance(DICTATION_MAX_HOLD_MS);
    expect(finalTimeout.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
    finalTimeout.clock.advance(DICTATION_AUTO_FINAL_TIMEOUT_MS);
    expect(finalTimeout.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "timeout",
    });
    expect(finalTimeout.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    const nativeError = setup();
    const nativeSession = await startListening(nativeError);
    nativeError.clock.advance(DICTATION_MAX_HOLD_MS);
    await emitEvent(nativeError, nativeSession, { type: "error", code: "failed" });
    expect(nativeError.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "failed",
    });
    expect(nativeError.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    const stopFailure = setup();
    await startListening(stopFailure);
    stopFailure.bridge.stopImpl = async () => {
      throw new Error("stop failed");
    };
    stopFailure.clock.advance(DICTATION_MAX_HOLD_MS);
    await flushMicrotasks();
    expect(stopFailure.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "failed",
    });
    expect(stopFailure.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
  });

  it("buzzes dictationInterrupt once for known permission failures, start rejection and native errors", async () => {
    const blocked = setup();
    blocked.bridge.prepareImpl = async () => "speechDenied";
    await enable(blocked);
    expect(blocked.controller.handleHoldStart("body")).toBe(true);
    expect(blocked.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "speechDenied",
    });
    expect(blocked.bridge.hapticCalls).toEqual(["dictationInterrupt"]);
    expect(blocked.bridge.startCalls).toHaveLength(0);

    const rejected = setup();
    await becomeReady(rejected);
    rejected.bridge.startImpl = async () => {
      throw new Error("permissionRequired");
    };
    expect(rejected.controller.handleHoldStart("body")).toBe(true);
    await flushMicrotasks();
    expect(rejected.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "permissionRequired",
    });
    expect(rejected.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);

    const nativeError = setup();
    const nativeSession = await startListening(nativeError);
    await emitEvent(nativeError, nativeSession, { type: "error", code: "microphoneDenied" });
    expect(nativeError.controller.getState()).toMatchObject({
      phase: "error",
      errorCode: "microphoneDenied",
    });
    expect(nativeError.bridge.hapticCalls).toEqual(["dictationStart", "dictationInterrupt"]);
  });

  it("stays silent when hapticFeedback is off and swallows bridge failures", async () => {
    const disabled = setup({ hapticFeedback: false });
    disabled.controller.syncExternalConfig({
      enabled: true,
      locale: null,
      hapticFeedback: false,
    });
    await flushMicrotasks();
    expect(disabled.controller.handleHoldStart("body")).toBe(true);
    const disabledSession = disabled.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(disabled, disabledSession, { type: "listening" });
    await emitEvent(disabled, disabledSession, { type: "partial", text: "静音" });
    disabled.clock.advance(320);
    disabled.controller.cancelActive("escape");
    expect(disabled.controller.getState().phase).toBe("canceled");
    await emitEvent(disabled, disabledSession, { type: "error", code: "failed" });
    expect(disabled.bridge.hapticCalls).toEqual([]);

    const failing = setup();
    failing.bridge.hapticImpl = () => {
      throw new Error("haptic bridge unavailable");
    };
    await becomeReady(failing);
    const failingSession = await startListening(failing);
    expect(failing.controller.getState().phase).toBe("listening");
    failing.clock.advance(320);
    failing.controller.cancelActive("escape");
    expect(failing.controller.getState().phase).toBe("canceled");
    await emitEvent(failing, failingSession, { type: "final", text: "late" });
    expect(failing.editor.commit).not.toHaveBeenCalled();
  });

  it("does not buzz when haptics are disabled mid-session before cancel", async () => {
    const env = setup();
    await startListening(env);
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
    env.controller.syncExternalConfig({ enabled: true, locale: null, hapticFeedback: false });
    env.clock.advance(320);
    env.controller.cancelActive("escape");
    expect(env.bridge.hapticCalls).toEqual(["dictationStart"]);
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
      const logged = spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n");
      expect(logged).not.toContain("机密口述内容");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("DictationController microphone activity gate", () => {
  it("notifies active before bridge.start and releases on terminal final", async () => {
    const order: string[] = [];
    const env = setup({
      onMicrophoneActiveChange: (active) => order.push(active ? "mic:true" : "mic:false"),
    });
    await becomeReady(env);
    env.bridge.startImpl = async () => {
      order.push("bridge.start");
    };
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(order).toEqual(["mic:true", "bridge.start"]);
    expect(env.controller.getState().phase).toBe("preparing");

    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(env, sessionId, { type: "listening" });
    expect(order).toEqual(["mic:true", "bridge.start"]);
    env.controller.handleRelease("body");
    expect(env.controller.getState().phase).toBe("finalizing");
    // 停止请求已发出但原生 final 未到：仍保持静音门。
    expect(order).toEqual(["mic:true", "bridge.start"]);
    await emitEvent(env, sessionId, { type: "final", text: "完成" });
    expect(env.controller.getState().phase).toBe("success");
    expect(order).toEqual(["mic:true", "bridge.start", "mic:false"]);
  });

  it("stays muted while cancel stop is pending, then releases without replay", async () => {
    const env = setup();
    let resolveStop!: (confirmed: boolean) => void;
    env.bridge.stopImpl = () =>
      new Promise<boolean>((resolve) => {
        resolveStop = resolve;
      });
    const sessionId = await startListening(env);
    expect(env.micEvents).toEqual([true]);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.clock.pendingCount()).toBe(1);
    resolveStop(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.clock.pendingCount()).toBe(0);
    await emitEvent(env, sessionId, { type: "final", text: "late" });
    expect(env.micEvents).toEqual([true, false]);
  });

  it("treats a resolved false stop as pending and releases only when a retry confirms", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => false;
    await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[0]);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(2);
    expect(env.clock.pendingCount()).toBe(1);

    env.bridge.stopImpl = async () => true;
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[1]);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(3);
    expect(env.clock.pendingCount()).toBe(0);
    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(3);
  });

  it("bounds a never-settling stop to three retries and accepts a late confirmation after exhaustion", async () => {
    const env = setup();
    const attempts: Array<{ resolve: (value: boolean) => void; reject: (error: Error) => void }> =
      [];
    env.bridge.stopImpl = () =>
      new Promise<boolean>((resolve, reject) => {
        attempts.push({ resolve, reject });
      });
    await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[0] - 1);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(1);
    env.clock.advance(1);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(2);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[1]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(3);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[2]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(attempts).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);

    // No automatic retry extends beyond the three scheduled delays.
    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.micEvents).toEqual([true]);

    // Late failures never re-arm timers; a late true confirmation recovers.
    attempts[3]!.reject(new Error("late ipc failure"));
    await flushMicrotasks();
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.micEvents).toEqual([true]);

    attempts[0]!.resolve(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    attempts[1]!.resolve(false);
    await flushMicrotasks();
    env.clock.advance(60_000);
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.micEvents).toEqual([true, false]);
  });

  it("stops automatic retries after three rejected attempts and keeps the gate muted", async () => {
    const env = setup();
    env.bridge.stopImpl = () => Promise.reject(new Error("ipc response lost"));
    await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[0]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(2);
    expect(env.clock.pendingCount()).toBe(1);
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[1]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(3);
    expect(env.clock.pendingCount()).toBe(1);
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[2]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);

    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.micEvents).toEqual([true]);
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("keeps the gate muted on rejected stop calls and recovers when a retry confirms", async () => {
    const env = setup();
    env.bridge.stopImpl = () => Promise.reject(new Error("ipc response lost"));
    await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[0]);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(2);

    env.bridge.stopImpl = async () => true;
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[1]);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(3);
    expect(env.clock.pendingCount()).toBe(0);
    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(3);
  });

  it("re-mutes if a canceled session's start resolves late until that stop completes", async () => {
    const env = setup();
    let resolveStart!: () => void;
    env.bridge.startImpl = () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(env.micEvents).toEqual([true]);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    resolveStart();
    await flushMicrotasks();
    // 迟到的 start 落地后先重新静音（true），该次补发 stop 完成后才释放（false）。
    expect(env.micEvents).toEqual([true, false, true, false]);
    expect(env.bridge.stopCalls.length).toBeGreaterThanOrEqual(2);
    expect(sessionId).toBeTruthy();
  });

  it("ignores a stale stop confirmation from before a late start re-muted the same session", async () => {
    const env = setup();
    let resolveStart!: () => void;
    env.bridge.startImpl = () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    const stopResolvers: Array<(confirmed: boolean) => void> = [];
    env.bridge.stopImpl = () =>
      new Promise<boolean>((resolve) => {
        stopResolvers.push(resolve);
      });
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    resolveStart();
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(2);
    expect(env.clock.pendingCount()).toBe(1);

    stopResolvers[0]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    stopResolvers[1]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("ignores pre-removal stop and stopped confirmations after a late start re-arms the same session", async () => {
    const env = setup();
    let resolveStart!: () => void;
    env.bridge.startImpl = () =>
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      });
    const stopResolvers: Array<(confirmed: boolean) => void> = [];
    env.bridge.stopImpl = () =>
      new Promise<boolean>((resolve) => {
        stopResolvers.push(resolve);
      });
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const sessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);

    // 原通道当前代的 stopped 先确认并移除条目，但旧 stop Promise 仍悬空。
    env.bridge.emit(sessionId, { type: "stopped", sessionId });
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);

    // 迟到 start 让同一 session 对象重新静音（代际前进），补发当前代 stop。
    resolveStart();
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false, true]);
    expect(env.bridge.stopCalls).toHaveLength(2);
    expect(env.clock.pendingCount()).toBe(1);

    // 旧代 stop 确认和旧通道的 stopped 都不得解除新的静音门。
    stopResolvers[0]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false, true]);
    env.bridge.emit(sessionId, { type: "stopped", sessionId });
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false, true]);

    // 只有当前代 stop 完成才解禁且不补播。
    stopResolvers[1]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false, true, false]);
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("keeps a new session muted when an older session's stop confirms late", async () => {
    const env = setup();
    const pendingBySession = new Map<string, Array<(confirmed: boolean) => void>>();
    env.bridge.stopImpl = ({ sessionId }) =>
      new Promise<boolean>((resolve) => {
        const pending = pendingBySession.get(sessionId) ?? [];
        pending.push(resolve);
        pendingBySession.set(sessionId, pending);
      });
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const oldSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(env, oldSessionId, { type: "listening" });
    expect(env.micEvents).toEqual([true]);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();

    expect(env.controller.handleHoldStart("body")).toBe(true);
    const newSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(newSessionId).not.toBe(oldSessionId);
    await emitEvent(env, newSessionId, { type: "listening" });
    expect(env.micEvents).toEqual([true]);

    // 旧会话的停止确认迟到：新会话仍活跃，绝不能解除静音。
    pendingBySession.get(oldSessionId)![0]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);

    await emitEvent(env, newSessionId, { type: "final", text: "新会话" });
    expect(env.micEvents).toEqual([true, false]);
    env.clock.advance(DICTATION_SUCCESS_FADE_MS);
    await flushMicrotasks();
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("keeps mute across dispose, bounds retries after unmount, and releases on late confirmation", async () => {
    const env = setup();
    const attempts: Array<(confirmed: boolean) => void> = [];
    env.bridge.stopImpl = () =>
      new Promise<boolean>((resolve) => {
        attempts.push(resolve);
      });
    await startListening(env);
    env.controller.dispose();
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[0]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(2);
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[1]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(3);
    env.controller.dispose();
    env.clock.advance(DICTATION_MIC_STOP_RETRY_DELAYS_MS[2]);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);

    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.bridge.stopCalls).toHaveLength(4);

    attempts[0]!(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    for (const resolve of attempts.slice(1)) resolve(false);
    env.clock.advance(60_000);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(4);
  });
});

describe("DictationController native stop confirmation and recovery", () => {
  it("resolves false stops without hanging, exhausts three retries, and releases on a later native stopped notification", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => false;
    const sessionId = await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(1);
    expect(env.clock.pendingCount()).toBe(1);

    for (const delay of DICTATION_MIC_STOP_RETRY_DELAYS_MS) {
      env.clock.advance(delay);
      await flushMicrotasks();
    }
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);
    expect(env.controller.getState().phase).toBe("idle");
    expect(env.clock.now).toBeGreaterThanOrEqual(3_500);

    await emitEvent(env, sessionId, { type: "stopped", sessionId });
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(4);
    await emitEvent(env, sessionId, { type: "stopped", sessionId });
    expect(env.micEvents).toEqual([true, false]);
  });

  it("does not change dictation UI phase when a native stopped notification arrives during finalizing", async () => {
    const env = setup();
    const sessionId = await startListening(env);
    env.controller.handleRelease("body");
    expect(env.controller.getState().phase).toBe("finalizing");
    await emitEvent(env, sessionId, { type: "stopped", sessionId });
    expect(env.micEvents).toEqual([true, false]);
    expect(env.controller.getState().phase).toBe("finalizing");
    await emitEvent(env, sessionId, { type: "final", text: "完成" });
    expect(env.controller.getState().phase).toBe("success");
    expect(env.micEvents).toEqual([true, false]);
  });

  it("reconciles a coalesced confirmation query only for the original session without touching a new session", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => false;
    await startListening(env);
    const oldSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    for (const delay of DICTATION_MIC_STOP_RETRY_DELAYS_MS) {
      env.clock.advance(delay);
      await flushMicrotasks();
    }
    expect(env.clock.pendingCount()).toBe(0);

    expect(env.controller.handleHoldStart("body")).toBe(true);
    const newSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(newSessionId).not.toBe(oldSessionId);
    await emitEvent(env, newSessionId, { type: "listening" });
    expect(env.micEvents).toEqual([true]);

    let resolveQuery!: (ids: readonly string[]) => void;
    env.bridge.confirmStoppedImpl = () =>
      new Promise<readonly string[]>((resolve) => {
        resolveQuery = resolve;
      });
    const first = env.controller.reconcileStoppedSessions();
    const second = env.controller.reconcileStoppedSessions();
    await flushMicrotasks();
    expect(env.bridge.confirmStoppedCalls).toHaveLength(1);
    expect(env.bridge.confirmStoppedCalls[0]).toEqual([oldSessionId, newSessionId]);
    resolveQuery([oldSessionId]);
    await Promise.all([first, second]);
    expect(env.micEvents).toEqual([true]);
    expect(env.bridge.stopCalls).toHaveLength(4);

    await emitEvent(env, newSessionId, { type: "stopped", sessionId: oldSessionId });
    expect(env.micEvents).toEqual([true]);
    await emitEvent(env, newSessionId, { type: "stopped", sessionId: newSessionId });
    expect(env.micEvents).toEqual([true, false]);
  });

  it("keeps mute when recovery query fails and releases on a later confirmed recovery without replay", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => Promise.reject(new Error("ipc unavailable"));
    const sessionId = await startListening(env);
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();
    for (const delay of DICTATION_MIC_STOP_RETRY_DELAYS_MS) {
      env.clock.advance(delay);
      await flushMicrotasks();
    }
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);

    env.bridge.confirmStoppedImpl = async () => {
      throw new Error("query unavailable");
    };
    await env.controller.reconcileStoppedSessions();
    expect(env.micEvents).toEqual([true]);
    expect(env.clock.pendingCount()).toBe(0);

    env.bridge.confirmStoppedImpl = async () => [sessionId];
    await env.controller.reconcileStoppedSessions();
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("releases after dispose via a late native stopped notification without queued replay", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => false;
    const sessionId = await startListening(env);
    env.controller.dispose();
    await flushMicrotasks();
    for (const delay of DICTATION_MIC_STOP_RETRY_DELAYS_MS) {
      env.clock.advance(delay);
      await flushMicrotasks();
    }
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.micEvents).toEqual([true]);

    await emitEvent(env, sessionId, { type: "stopped", sessionId });
    expect(env.micEvents).toEqual([true, false]);
    expect(env.bridge.stopCalls).toHaveLength(4);
    expect(env.controller.getState().phase).toBe("idle");
  });

  it("keeps an overlapping new session muted when the older session's stopped notification arrives", async () => {
    const env = setup();
    env.bridge.stopImpl = async () => false;
    await becomeReady(env);
    expect(env.controller.handleHoldStart("body")).toBe(true);
    const oldSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    await emitEvent(env, oldSessionId, { type: "listening" });
    expect(env.controller.cancelActive("escape")).toBe(true);
    await flushMicrotasks();

    expect(env.controller.handleHoldStart("body")).toBe(true);
    const newSessionId = env.bridge.startCalls.at(-1)!.sessionId;
    expect(newSessionId).not.toBe(oldSessionId);
    await emitEvent(env, newSessionId, { type: "listening" });
    expect(env.micEvents).toEqual([true]);

    await emitEvent(env, oldSessionId, { type: "stopped", sessionId: oldSessionId });
    expect(env.micEvents).toEqual([true]);
    await emitEvent(env, oldSessionId, { type: "stopped", sessionId: newSessionId });
    expect(env.micEvents).toEqual([true]);

    await emitEvent(env, newSessionId, { type: "stopped", sessionId: newSessionId });
    expect(env.micEvents).toEqual([true, false]);
  });

  it("skips the confirmation query when nothing is pending", async () => {
    const env = setup();
    await env.controller.reconcileStoppedSessions();
    expect(env.bridge.confirmStoppedCalls).toHaveLength(0);
  });
});
