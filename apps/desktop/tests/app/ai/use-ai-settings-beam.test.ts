// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeBeamBackdrop } from "@md-editor/app-ui/ai-beam";
import type { AiEngineId, AiEngineToggleSource } from "../../../src/app/ai/ai-settings-beam-types";
import type { AiSettingsBeamController } from "../../../src/app/ai/use-ai-settings-beam";

const beamEmit = vi.hoisted(() => ({
  emitBeam: vi.fn(),
  emitCancel: vi.fn(),
  warmSender: vi.fn(),
  disposeWarm: vi.fn(),
  isTauri: vi.fn(() => false),
  captureSnapshot: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: beamEmit.isTauri,
  invoke: vi.fn(),
}));

vi.mock("../../../src/desktop/webview-snapshot", () => ({
  WEBVIEW_SNAPSHOT_DEFAULT_MAX_WIDTH: 1024,
  captureSelfWebviewSnapshot: beamEmit.captureSnapshot,
  isGpuBeamSnapshotDisabled: () => Boolean(window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__),
  isMacosWebviewSnapshotSupported: () =>
    beamEmit.isTauri() && (navigator.platform || "").toLowerCase().includes("mac"),
}));
const soundMock = vi.hoisted(() => ({ play: vi.fn() }));
const hapticMock = vi.hoisted(() => ({ trigger: vi.fn() }));

vi.mock("@md-editor/app-ui/sound", () => ({
  playOperationSound: soundMock.play,
}));

vi.mock("../../../src/app/haptic/activation-haptic", () => ({
  triggerActivationHaptic: hapticMock.trigger,
}));

vi.mock("../../../src/desktop/ai-activation-beam", () => ({
  emitCrossWindowAiBeam: beamEmit.emitBeam,
  emitCrossWindowAiBeamCancel: beamEmit.emitCancel,
  warmCrossWindowAiBeamSender: beamEmit.warmSender,
}));

import { useAiSettingsBeam } from "../../../src/app/ai/use-ai-settings-beam";

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let latest!: AiSettingsBeamController;

function Harness({ surface }: { readonly surface: "main" | "settings-window" }) {
  latest = useAiSettingsBeam({ surface });
  return createElement(
    "div",
    { ref: latest.refractionTargetRef, "data-testid": "content" },
    createElement("button", { "data-testid": "switch" }, "switch"),
    createElement("div", { "data-testid": "card" }),
    createElement("span", {
      "data-testid": "full",
      "data-intensity": latest.fullTrigger?.intensity ?? "",
    }),
    createElement("span", {
      "data-testid": "cloud",
      "data-intensity": latest.cloudTrigger?.intensity ?? "",
    }),
    createElement("span", {
      "data-testid": "local",
      "data-intensity": latest.localTrigger?.intensity ?? "",
    }),
    createElement("span", { "data-testid": "cancel" }, String(latest.cancelToken)),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  beamEmit.isTauri.mockReturnValue(false);
  beamEmit.captureSnapshot.mockReset();
  beamEmit.emitBeam.mockClear();
  beamEmit.emitCancel.mockClear();
  beamEmit.warmSender.mockReset();
  beamEmit.disposeWarm.mockReset();
  beamEmit.warmSender.mockReturnValue(beamEmit.disposeWarm);
  delete window.__INKPOINT_SETTINGS_BEAM_MODE__;
  delete window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__;
  soundMock.play.mockClear();
  hapticMock.trigger.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  delete window.__INKPOINT_SETTINGS_BEAM_MODE__;
  delete window.__INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__;
  vi.unstubAllGlobals();
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function source(trustedPointerClick?: boolean): AiEngineToggleSource {
  const switchElement = container!.querySelector<HTMLElement>('[data-testid="switch"]')!;
  const cardElement = container!.querySelector<HTMLElement>('[data-testid="card"]')!;
  switchElement.getBoundingClientRect = () => rect(120, 60, 20, 20);
  cardElement.getBoundingClientRect = () => rect(100, 40, 200, 100);
  return { switchElement, cardElement, trustedPointerClick };
}

function notify(
  input: {
    engine: AiEngineId;
    enabled: boolean;
    previousActiveCount: number;
    nextActiveCount: number;
  },
  trustedPointerClick?: boolean,
) {
  act(() => {
    latest.notifyEngineToggle({ ...input, source: source(trustedPointerClick) });
  });
}

describe("useAiSettingsBeam", () => {
  it("plays full beam locally and broadcasts cross-window for 0 → 1 in settings window", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    const content = container!.querySelector<HTMLElement>('[data-testid="content"]')!;
    content.getBoundingClientRect = () => rect(50, 10, 800, 600);
    // 在 source() 重建前给 content rect 打桩：直接覆盖 content 上的测量。
    const originalGet = content.getBoundingClientRect;
    expect(originalGet).toBeDefined();

    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    expect(beamEmit.emitBeam).toHaveBeenCalledWith(expect.any(HTMLElement), "full");
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(soundMock.play).toHaveBeenCalledWith("soft-thump", {
      actionId: expect.stringMatching(/^ai-settings-beam-/),
    });
    expect(container!.querySelector('[data-testid="full"]')?.getAttribute("data-intensity")).toBe(
      "full",
    );
    expect(latest.fullTrigger).toMatchObject({ intensity: "full" });
    // content rect 在测量时是 jsdom 默认 0，但触发仍然创建。
    expect(Number.isFinite(latest.fullTrigger?.originX)).toBe(true);
  });

  it("plays subtle card-only feedback for 1 → 2 without notifying main window", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    beamEmit.emitBeam.mockClear();
    notify({ engine: "local", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    expect(beamEmit.emitBeam).not.toHaveBeenCalled();
    // 1 → 2 轻量卡片呼应不重播 Soft thump。
    expect(soundMock.play).toHaveBeenCalledTimes(1);
    expect(container!.querySelector('[data-testid="local"]')?.getAttribute("data-intensity")).toBe(
      "subtle",
    );
    expect(container!.querySelector('[data-testid="cloud"]')?.getAttribute("data-intensity")).toBe(
      "",
    );
    expect(latest.localTrigger?.intensity).toBe("subtle");
  });

  it("cancels and notifies main when all engines return to zero", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    notify({ engine: "local", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    const before = latest.cancelToken;
    notify({ engine: "local", enabled: false, previousActiveCount: 1, nextActiveCount: 0 });
    expect(latest.cancelToken).toBe(before + 1);
    expect(beamEmit.emitCancel).toHaveBeenCalledTimes(1);
    expect(soundMock.play).toHaveBeenCalledTimes(1);
  });

  it("clears a 1 → 2 card trigger on complete only for the matching id", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "main" })));
    notify({ engine: "local", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    notify({ engine: "cloud", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    const cloudId = latest.cloudTrigger?.id;
    expect(cloudId).toBeTruthy();
    expect(latest.localTrigger).toBeNull();

    act(() => latest.handleCloudComplete("another-trigger"));
    expect(latest.cloudTrigger?.id).toBe(cloudId);
    act(() => latest.handleCloudComplete(cloudId!));
    expect(latest.cloudTrigger).toBeNull();

    // 反向（本地作为 1 → 2）也按 triggerId 精确清空。
    notify({ engine: "cloud", enabled: false, previousActiveCount: 2, nextActiveCount: 1 });
    notify({ engine: "local", enabled: false, previousActiveCount: 1, nextActiveCount: 0 });
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    notify({ engine: "local", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    const localId = latest.localTrigger?.id;
    expect(localId).toBeTruthy();
    act(() => latest.handleLocalComplete("wrong-id"));
    expect(latest.localTrigger?.id).toBe(localId);
    act(() => latest.handleLocalComplete(localId!));
    expect(latest.localTrigger).toBeNull();
  });

  it("immediately clears the toggled engine card trigger when disabling it", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "main" })));
    notify({ engine: "local", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    notify({ engine: "cloud", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    const cloudId = latest.cloudTrigger?.id;
    expect(cloudId).toBeTruthy();
    const cancelBefore = latest.cancelToken;

    notify({ engine: "cloud", enabled: false, previousActiveCount: 2, nextActiveCount: 1 });
    expect(latest.cloudTrigger).toBeNull();
    expect(latest.localTrigger).toBeNull();
    expect(latest.cancelToken).toBe(cancelBefore);

    // 再次产生 cloud 触发后，clearCardTriggers 同时清空两张卡片触发。
    notify({ engine: "cloud", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    expect(latest.cloudTrigger).not.toBeNull();
    act(() => latest.clearCardTriggers());
    expect(latest.cloudTrigger).toBeNull();
    expect(latest.localTrigger).toBeNull();
  });

  it("clears all card triggers when the last active engine is turned off", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    notify({ engine: "local", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    notify({ engine: "cloud", enabled: true, previousActiveCount: 1, nextActiveCount: 2 });
    expect(latest.cloudTrigger).not.toBeNull();
    const cancelBefore = latest.cancelToken;

    notify({ engine: "local", enabled: false, previousActiveCount: 2, nextActiveCount: 1 });
    notify({ engine: "cloud", enabled: false, previousActiveCount: 1, nextActiveCount: 0 });
    expect(latest.cloudTrigger).toBeNull();
    expect(latest.localTrigger).toBeNull();
    expect(latest.cancelToken).toBe(cancelBefore + 1);
    expect(beamEmit.emitCancel).toHaveBeenCalledTimes(1);
  });

  it("preheats the sender geometry cache while mounted and disposes it on unmount", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    expect(beamEmit.warmSender).toHaveBeenCalledTimes(1);
    expect(beamEmit.disposeWarm).not.toHaveBeenCalled();
    act(() => root?.unmount());
    root = undefined;
    expect(beamEmit.disposeWarm).toHaveBeenCalledTimes(1);
  });

  it("keeps main-surface embedded settings local without cross-window emission", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "main" })));
    expect(beamEmit.warmSender).not.toHaveBeenCalled();
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    expect(beamEmit.emitBeam).not.toHaveBeenCalled();
    expect(container!.querySelector('[data-testid="full"]')?.getAttribute("data-intensity")).toBe(
      "full",
    );
    notify({ engine: "cloud", enabled: false, previousActiveCount: 1, nextActiveCount: 0 });
    expect(beamEmit.emitCancel).not.toHaveBeenCalled();
    expect(latest.cancelToken).toBe(1);
  });

  it("in macOS Tauri settings-window, emits cross-window synchronously before 70ms GPU snapshot and honors A/B mode flags", async () => {
    beamEmit.isTauri.mockReturnValue(true);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
    });

    const callOrder: string[] = [];
    const backdrop = { width: 4, height: 4, pixels: new Uint8Array(64), premultiplied: true };
    beamEmit.emitBeam.mockImplementation(() => {
      callOrder.push("emitTo");
    });
    beamEmit.captureSnapshot.mockImplementation(async () => {
      callOrder.push("snapshot");
      return { backdrop, reason: "ok", durationMs: 22 };
    });

    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    await act(async () => {
      latest.notifyEngineToggle({
        engine: "cloud",
        enabled: true,
        previousActiveCount: 0,
        nextActiveCount: 1,
        source: source(),
      });
    });

    await vi.waitFor(() => {
      expect(callOrder).toEqual(["emitTo", "snapshot"]);
      expect(latest.fullTrigger).toMatchObject({ intensity: "full" });
      expect(typeof latest.fullTrigger?.backdropToken).toBe("string");
    });
    expect("backdrop" in (latest.fullTrigger ?? {})).toBe(false);
    expect(takeBeamBackdrop(latest.fullTrigger?.backdropToken)).toEqual(backdrop);
    expect(beamEmit.captureSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 70 }),
    );

    // A/B switch: svg-single skips snapshot and sets refractionMode to "single".
    window.__INKPOINT_SETTINGS_BEAM_MODE__ = "svg-single";
    beamEmit.captureSnapshot.mockClear();
    notify({ engine: "local", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    expect(beamEmit.captureSnapshot).not.toHaveBeenCalled();
    expect(latest.refractionMode).toBe("single");
    expect(latest.fullTrigger?.backdropToken).toBeUndefined();

    // 归零取消会立即释放未消费的 backdropToken。
    window.__INKPOINT_SETTINGS_BEAM_MODE__ = "gpu-snapshot";
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    await vi.waitFor(() => expect(typeof latest.fullTrigger?.backdropToken).toBe("string"));
    const cancelTokenId = latest.fullTrigger?.backdropToken;
    notify({ engine: "cloud", enabled: false, previousActiveCount: 1, nextActiveCount: 0 });
    expect(takeBeamBackdrop(cancelTokenId)).toBeNull();
  });

  it("skips GPU snapshot in settings-window when prefers-reduced-motion: reduce is active", async () => {
    beamEmit.isTauri.mockReturnValue(true);
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });

    expect(beamEmit.emitBeam).toHaveBeenCalledWith(expect.any(HTMLElement), "full");
    expect(beamEmit.captureSnapshot).not.toHaveBeenCalled();
    expect(latest.fullTrigger).toMatchObject({ intensity: "full" });
    expect(latest.fullTrigger?.backdropToken).toBeUndefined();
  });
});

describe("activation haptic orchestration on AI 0 -> 1", () => {
  it("fires haptic only for a trusted pointer 0 -> 1 and reuses the Soft thump action id", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 }, true);
    expect(soundMock.play).toHaveBeenCalledWith("soft-thump", {
      actionId: expect.stringMatching(/^ai-settings-beam-/),
    });
    const soundActionId = soundMock.play.mock.calls[0]?.[1]?.actionId;
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);
    expect(hapticMock.trigger).toHaveBeenCalledWith({
      actionId: soundActionId,
      trustedPointerClick: true,
    });

    // 1 → 2 不震、不重播。
    notify({ engine: "local", enabled: true, previousActiveCount: 1, nextActiveCount: 2 }, true);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);

    // 键盘/脚本（非可信指针）0 → 1 只播声音，不震颤。
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 }, false);
    notify({ engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 });
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);
    expect(soundMock.play).toHaveBeenCalledTimes(3);

    // 关闭与归零不震。
    notify({ engine: "local", enabled: false, previousActiveCount: 1, nextActiveCount: 0 }, true);
    expect(hapticMock.trigger).toHaveBeenCalledTimes(1);
  });

  it("keeps sound and haptic gates independent across the four combinations", async () => {
    await act(async () => root?.render(createElement(Harness, { surface: "settings-window" })));
    soundMock.play.mockReset();
    hapticMock.trigger.mockReset();
    let soundEnabled = false;
    let hapticEnabled = false;
    const soundActionIds: string[] = [];
    const hapticActionIds: string[] = [];
    soundMock.play.mockImplementation((_cue: unknown, options?: { actionId?: string }) => {
      if (!soundEnabled) return false;
      if (options?.actionId) soundActionIds.push(options.actionId);
      return true;
    });
    hapticMock.trigger.mockImplementation(
      (input: { actionId: string; trustedPointerClick: boolean }) => {
        if (!hapticEnabled || !input.trustedPointerClick) return false;
        hapticActionIds.push(input.actionId);
        return true;
      },
    );

    for (const sound of [false, true]) {
      for (const haptic of [false, true]) {
        soundEnabled = sound;
        hapticEnabled = haptic;
        soundActionIds.length = 0;
        hapticActionIds.length = 0;
        notify(
          { engine: "cloud", enabled: true, previousActiveCount: 0, nextActiveCount: 1 },
          true,
        );
        expect(soundActionIds).toHaveLength(sound ? 1 : 0);
        expect(hapticActionIds).toHaveLength(haptic ? 1 : 0);
        // 两者同时启用时共享同一动作 ID；仅一个启用或都关闭时不相同。
        expect(hapticActionIds[0] === soundActionIds[0]).toBe(sound === haptic);
      }
    }
  });
});
