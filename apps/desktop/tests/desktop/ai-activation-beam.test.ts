import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AiBeamModule from "@md-editor/app-ui/ai-beam";
import type { AiActivationBeamEventPayload } from "@md-editor/app-ui/ai-beam";

type BeamGeometryModule = typeof AiBeamModule;

interface MovedEvent {
  readonly payload: { readonly x: number; readonly y: number };
}
interface ScaleEvent {
  readonly payload: { readonly scaleFactor: number };
}
interface ResizedEvent {
  readonly payload: { readonly width: number; readonly height: number };
}

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  innerPosition: vi.fn(),
  scaleFactor: vi.fn(),
  emitTo: vi.fn(async () => undefined),
  listen: vi.fn(),
  surface: "settings" as "settings" | "main",
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  movedHandler: null as ((event: MovedEvent) => void) | null,
  scaleHandler: null as ((event: ScaleEvent) => void) | null,
  resizedHandler: null as ((event: ResizedEvent) => void) | null,
  onMoved: vi.fn(),
  onScaleChanged: vi.fn(),
  onResized: vi.fn(),
  unlistenMoved: vi.fn(),
  unlistenScale: vi.fn(),
  unlistenResized: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: tauri.emitTo, listen: tauri.listen }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    innerPosition: tauri.innerPosition,
    scaleFactor: tauri.scaleFactor,
    onMoved: tauri.onMoved,
    onScaleChanged: tauri.onScaleChanged,
    onResized: tauri.onResized,
  }),
}));
vi.mock("../../src/desktop/settings-window", () => ({
  isSettingsWindow: () => tauri.surface === "settings",
}));

import {
  AI_ACTIVATION_BEAM_CANCEL_EVENT,
  AI_ACTIVATION_BEAM_EVENT,
  emitCrossWindowAiBeam,
  emitCrossWindowAiBeamCancel,
  listenToCrossWindowAiBeam,
  warmCrossWindowAiBeamSender,
} from "../../src/desktop/ai-activation-beam";

function fakeElement(rect: { left: number; top: number; width: number; height: number }) {
  return {
    getBoundingClientRect: vi.fn(() => rect as DOMRect),
  } as unknown as HTMLElement;
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  tauri.isTauri.mockReturnValue(true);
  tauri.surface = "settings";
  tauri.innerPosition.mockReset();
  tauri.innerPosition.mockResolvedValue({ x: 1000, y: 200 });
  tauri.scaleFactor.mockReset();
  tauri.scaleFactor.mockResolvedValue(2);
  tauri.emitTo.mockReset();
  tauri.emitTo.mockResolvedValue(undefined);
  tauri.listen.mockReset();
  tauri.listeners.clear();
  tauri.movedHandler = null;
  tauri.scaleHandler = null;
  tauri.resizedHandler = null;
  tauri.unlistenMoved.mockReset();
  tauri.unlistenScale.mockReset();
  tauri.unlistenResized.mockReset();
  tauri.onMoved.mockReset();
  tauri.onMoved.mockImplementation((handler: (event: MovedEvent) => void) => {
    tauri.movedHandler = handler;
    return Promise.resolve(tauri.unlistenMoved);
  });
  tauri.onScaleChanged.mockReset();
  tauri.onScaleChanged.mockImplementation((handler: (event: ScaleEvent) => void) => {
    tauri.scaleHandler = handler;
    return Promise.resolve(tauri.unlistenScale);
  });
  tauri.onResized.mockReset();
  tauri.onResized.mockImplementation((handler: (event: ResizedEvent) => void) => {
    tauri.resizedHandler = handler;
    return Promise.resolve(tauri.unlistenResized);
  });
  tauri.listen.mockImplementation(
    async (event: string, handler: (payload: { payload: unknown }) => void) => {
      tauri.listeners.set(event, handler);
      return () => {};
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cross-window AI activation beam emitter", () => {
  it("captures the switch center synchronously and emits a physical-coordinate payload to main", async () => {
    const element = fakeElement({ left: 90, top: 40, width: 20, height: 20 });
    emitCrossWindowAiBeam(element, "full");
    // 同步读取坐标，不依赖异步 Tauri 窗口信息。
    expect(
      (element as unknown as { getBoundingClientRect: ReturnType<typeof vi.fn> })
        .getBoundingClientRect,
    ).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(tauri.emitTo).toHaveBeenCalledTimes(1));
    expect(tauri.emitTo).toHaveBeenCalledWith(
      "main",
      AI_ACTIVATION_BEAM_EVENT,
      expect.objectContaining({
        intensity: "full",
        sourceInnerPhysX: 1000,
        sourceInnerPhysY: 200,
        sourceScale: 2,
        sourceCssX: 100,
        sourceCssY: 50,
      }),
    );
    const payload = tauri.emitTo.mock.calls[0]?.[2] as AiActivationBeamEventPayload;
    expect(payload.eventId).toBeTruthy();
    expect(Number.isFinite(payload.emittedAt)).toBe(true);
  });

  it("preheats sender geometry, emits zero-await synchronously, and refreshes cache from window events", async () => {
    const dispose = warmCrossWindowAiBeamSender();
    await vi.waitFor(() => expect(tauri.innerPosition).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(tauri.movedHandler).not.toBeNull());
    await flushMicrotasks();

    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(5000);
    const element = fakeElement({ left: 90, top: 40, width: 20, height: 20 });

    emitCrossWindowAiBeam(element, "full");
    // 缓存就绪路径不得等待任何 await，点击调用返回前 emitTo 已发生。
    expect(tauri.emitTo).toHaveBeenCalledTimes(1);
    const firstPayload = tauri.emitTo.mock.calls[0]?.[2] as AiActivationBeamEventPayload;
    expect(firstPayload).toMatchObject({
      emittedAt: 5000,
      sourceInnerPhysX: 1000,
      sourceInnerPhysY: 200,
      sourceScale: 2,
    });

    tauri.emitTo.mockClear();
    dateSpy.mockReturnValue(5100);
    tauri.movedHandler?.({ payload: { x: 1100, y: 250 } });
    emitCrossWindowAiBeam(element, "full");
    expect(tauri.emitTo).toHaveBeenCalledTimes(1);
    expect(tauri.emitTo.mock.calls[0]?.[2]).toMatchObject({
      emittedAt: 5100,
      sourceInnerPhysX: 1100,
      sourceInnerPhysY: 250,
      sourceScale: 2,
    });

    tauri.emitTo.mockClear();
    tauri.scaleHandler?.({ payload: { scaleFactor: 1.5 } });
    emitCrossWindowAiBeam(element, "full");
    expect(tauri.emitTo.mock.calls[0]?.[2]).toMatchObject({
      sourceInnerPhysX: 1100,
      sourceInnerPhysY: 250,
      sourceScale: 1.5,
    });

    // resize 触发一次异步刷新；等待后缓存应更新为最新的窗口内区原点与缩放。
    tauri.emitTo.mockClear();
    tauri.innerPosition.mockResolvedValue({ x: 1300, y: 350 });
    tauri.scaleFactor.mockResolvedValue(2);
    tauri.resizedHandler?.({ payload: { width: 900, height: 700 } });
    await flushMicrotasks();
    emitCrossWindowAiBeam(element, "full");
    expect(tauri.emitTo.mock.calls[0]?.[2]).toMatchObject({
      sourceInnerPhysX: 1300,
      sourceInnerPhysY: 350,
      sourceScale: 2,
    });

    dispose();
    await flushMicrotasks();
    expect(tauri.unlistenMoved).toHaveBeenCalledTimes(1);
    expect(tauri.unlistenScale).toHaveBeenCalledTimes(1);
    expect(tauri.unlistenResized).toHaveBeenCalledTimes(1);
    dateSpy.mockRestore();
  });

  it("records emittedAt synchronously at click time even when geometry fallback stays pending", async () => {
    let resolvePosition!: (position: { x: number; y: number }) => void;
    const deferredPosition = new Promise<{ x: number; y: number }>((resolve) => {
      resolvePosition = resolve;
    });
    tauri.innerPosition.mockReturnValueOnce(deferredPosition);
    tauri.scaleFactor.mockResolvedValueOnce(2);
    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(7000);
    const element = fakeElement({ left: 10, top: 10, width: 10, height: 10 });

    emitCrossWindowAiBeam(element, "full");
    expect(tauri.emitTo).not.toHaveBeenCalled();
    dateSpy.mockReturnValue(9999);
    resolvePosition({ x: 42, y: 84 });
    await vi.waitFor(() => expect(tauri.emitTo).toHaveBeenCalledTimes(1));
    expect(tauri.emitTo.mock.calls[0]?.[2]).toMatchObject({
      emittedAt: 7000,
      sourceInnerPhysX: 42,
      sourceInnerPhysY: 84,
      sourceScale: 2,
    });
    dateSpy.mockRestore();
  });

  it("ignores subtle beams, non-settings windows and non-Tauri runtimes silently", async () => {
    const element = fakeElement({ left: 10, top: 10, width: 10, height: 10 });
    emitCrossWindowAiBeam(element, "subtle");
    tauri.surface = "main";
    emitCrossWindowAiBeam(element, "full");
    tauri.surface = "settings";
    tauri.isTauri.mockReturnValue(false);
    emitCrossWindowAiBeam(element, "full");
    await Promise.resolve();
    expect(tauri.emitTo).not.toHaveBeenCalled();

    // innerPosition 拒绝也不抛出未处理异常。
    tauri.isTauri.mockReturnValue(true);
    tauri.innerPosition.mockRejectedValueOnce(new Error("ipc down"));
    expect(() => emitCrossWindowAiBeam(element, "full")).not.toThrow();
    await flushMicrotasks();
    expect(tauri.emitTo).not.toHaveBeenCalled();
  });

  it("emits the cancel event only from the standalone settings window", async () => {
    emitCrossWindowAiBeamCancel();
    await vi.waitFor(() => expect(tauri.emitTo).toHaveBeenCalledTimes(1));
    expect(tauri.emitTo).toHaveBeenCalledWith(
      "main",
      AI_ACTIVATION_BEAM_CANCEL_EVENT,
      expect.any(Object),
    );
    tauri.emitTo.mockClear();
    tauri.surface = "main";
    emitCrossWindowAiBeamCancel();
    await Promise.resolve();
    expect(tauri.emitTo).not.toHaveBeenCalled();
  });
});

describe("cross-window AI activation beam listener", () => {
  it("preheats geometry and coordinates, then projects synchronously with receive lag, dedupe and cancel", async () => {
    tauri.innerPosition.mockResolvedValue({ x: 100, y: 100 });
    tauri.scaleFactor.mockResolvedValue(1);
    const onTrigger = vi.fn();
    const onCancel = vi.fn();
    let nowMs = 1000;
    const geometry = await import("@md-editor/app-ui/ai-beam");
    const loadGeometry = vi.fn(async () => geometry);
    const dispose = listenToCrossWindowAiBeam(
      { onTrigger, onCancel },
      {
        now: () => nowMs,
        readWindowBounds: () => ({ width: 800, height: 600 }),
        loadGeometry,
      },
    );
    await vi.waitFor(() => expect(tauri.listeners.size).toBe(2));
    await vi.waitFor(() => expect(loadGeometry).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(tauri.innerPosition).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    const payload: AiActivationBeamEventPayload = {
      eventId: "evt-1",
      emittedAt: 1000,
      intensity: "full",
      sourceInnerPhysX: 1000,
      sourceInnerPhysY: 200,
      sourceScale: 2,
      sourceCssX: 100,
      sourceCssY: 50,
    };
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({ payload });
    // 同步快路径：事件回调返回前已触发 onTrigger，不再等待 await。
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onTrigger).toHaveBeenCalledWith({
      id: "evt-1",
      originX: 1000,
      originY: 200,
      intensity: "full",
      delayMs: 165,
      receiveLagMs: 0,
    });

    // 新事件记录接收延迟，并从 delay 中扣除传输耗时。
    nowMs = 1000;
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({
      payload: { ...payload, eventId: "evt-lag", emittedAt: 900 },
    });
    expect(onTrigger).toHaveBeenCalledTimes(2);
    expect(onTrigger).toHaveBeenLastCalledWith({
      id: "evt-lag",
      originX: 1000,
      originY: 200,
      intensity: "full",
      delayMs: 65,
      receiveLagMs: 100,
    });

    // 同 ID 去重。
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({ payload });
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(2);

    // 过期事件丢弃。
    nowMs = 5000;
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({
      payload: { ...payload, eventId: "evt-old", emittedAt: 0 },
    });
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(2);

    // 取消事件转发。
    tauri.listeners.get(AI_ACTIVATION_BEAM_CANCEL_EVENT)?.({ payload: {} });
    expect(onCancel).toHaveBeenCalledTimes(1);
    dispose?.();
    expect(onTrigger).toHaveBeenCalledTimes(2);
  });

  it("falls back asynchronously only when geometry or target coordinates are not ready", async () => {
    let resolveGeometry!: (module: BeamGeometryModule) => void;
    const geometryPromise = new Promise<BeamGeometryModule>((resolve) => {
      resolveGeometry = resolve;
    });
    let resolvePosition!: (position: { x: number; y: number }) => void;
    tauri.innerPosition.mockReturnValueOnce(
      new Promise<{ x: number; y: number }>((resolve) => {
        resolvePosition = resolve;
      }),
    );
    tauri.scaleFactor.mockResolvedValueOnce(1);
    const onTrigger = vi.fn();
    const dispose = listenToCrossWindowAiBeam(
      { onTrigger },
      {
        now: () => 1000,
        readWindowBounds: () => ({ width: 800, height: 600 }),
        loadGeometry: () => geometryPromise,
      },
    );
    await vi.waitFor(() => expect(tauri.listeners.size).toBe(2));

    const payload: AiActivationBeamEventPayload = {
      eventId: "evt-async",
      emittedAt: 1000,
      intensity: "full",
      sourceInnerPhysX: 100,
      sourceInnerPhysY: 200,
      sourceScale: 2,
      sourceCssX: 100,
      sourceCssY: 50,
    };
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({ payload });
    expect(onTrigger).not.toHaveBeenCalled();

    const geometry = await import("@md-editor/app-ui/ai-beam");
    resolvePosition({ x: 100, y: 100 });
    resolveGeometry(geometry);
    await vi.waitFor(() => expect(onTrigger).toHaveBeenCalledTimes(1));
    expect(onTrigger).toHaveBeenCalledWith({
      id: "evt-async",
      originX: 200,
      originY: 200,
      intensity: "full",
      delayMs: 55,
      receiveLagMs: 0,
    });
    dispose?.();
  });
});
