import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiActivationBeamEventPayload } from "@md-editor/app-ui/ai-beam";

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  innerPosition: vi.fn(),
  scaleFactor: vi.fn(),
  emitTo: vi.fn(async () => undefined),
  listen: vi.fn(),
  surface: "settings" as "settings" | "main",
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: tauri.emitTo, listen: tauri.listen }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    innerPosition: tauri.innerPosition,
    scaleFactor: tauri.scaleFactor,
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
} from "../../src/desktop/ai-activation-beam";

function fakeElement(rect: { left: number; top: number; width: number; height: number }) {
  return {
    getBoundingClientRect: vi.fn(() => rect as DOMRect),
  } as unknown as HTMLElement;
}

beforeEach(() => {
  tauri.isTauri.mockReturnValue(true);
  tauri.surface = "settings";
  tauri.innerPosition.mockResolvedValue({ x: 1000, y: 200 });
  tauri.scaleFactor.mockResolvedValue(2);
  tauri.emitTo.mockClear();
  tauri.listen.mockReset();
  tauri.listeners.clear();
  tauri.listen.mockImplementation(
    async (event: string, handler: (payload: { payload: unknown }) => void) => {
      tauri.listeners.set(event, handler);
      return () => {};
    },
  );
});

afterEach(() => {
  vi.clearAllMocks();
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
    await Promise.resolve();
    await Promise.resolve();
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
  it("projects physical coordinates, clamps off-rect origins, dedupes and handles cancel", async () => {
    const onTrigger = vi.fn();
    const onCancel = vi.fn();
    const now = 1000;
    const geometry = await import("@md-editor/app-ui/ai-beam");
    const dispose = listenToCrossWindowAiBeam(
      { onTrigger, onCancel },
      {
        now: () => now,
        readWindowBounds: () => ({ width: 800, height: 600 }),
        loadGeometry: async () => geometry,
      },
    );
    await vi.waitFor(() => expect(tauri.listeners.size).toBe(2));
    tauri.innerPosition.mockResolvedValue({ x: 100, y: 100 });
    tauri.scaleFactor.mockResolvedValue(1);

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
    await vi.waitFor(() => expect(onTrigger).toHaveBeenCalledTimes(1));
    expect(onTrigger).toHaveBeenCalledWith({
      id: "evt-1",
      originX: 1000,
      originY: 200,
      intensity: "full",
      delayMs: 165,
    });

    // 同 ID 去重。
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({ payload });
    await Promise.resolve();
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 过期事件丢弃。
    tauri.listeners.get(AI_ACTIVATION_BEAM_EVENT)?.({
      payload: { ...payload, eventId: "evt-old", emittedAt: 0 },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 取消事件转发。
    tauri.listeners.get(AI_ACTIVATION_BEAM_CANCEL_EVENT)?.({ payload: {} });
    expect(onCancel).toHaveBeenCalledTimes(1);
    dispose?.();
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });
});
