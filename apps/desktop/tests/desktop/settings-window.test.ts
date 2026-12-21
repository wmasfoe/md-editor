// @vitest-environment jsdom
/**
 * @file settings-window.test.ts
 * @description 设置窗口 reveal 的 rAF 超时兜底与正常两帧路径时序测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMocks = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  invoke: vi.fn(async () => undefined),
  show: vi.fn(async () => undefined),
  setFocus: vi.fn(async () => undefined),
  surface: "settings",
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauriMocks.invoke,
  isTauri: tauriMocks.isTauri,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    show: tauriMocks.show,
    setFocus: tauriMocks.setFocus,
  }),
}));

vi.mock("../../src/desktop/window-labels", () => ({
  SETTINGS_WINDOW_LABEL: "settings",
  isSettingsWindowSurface: (surface: string) => surface === "settings",
  resolveDesktopWindowSurface: () => tauriMocks.surface,
}));

import {
  SETTINGS_WINDOW_PAINT_FRAME_TIMEOUT_MS,
  revealCurrentSettingsWindow,
  waitForNextPaintFrames,
} from "../../src/desktop/settings-window";

describe("settings window reveal paint-frame gating", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    tauriMocks.isTauri.mockReturnValue(true);
    tauriMocks.show.mockClear();
    tauriMocks.setFocus.mockClear();
    tauriMocks.surface = "settings";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("resolves after the timeout and cancels pending rAF when a hidden WebView suspends frames", async () => {
    const cancelAnimationFrame = vi.fn();
    const requestAnimationFrame = vi.fn(() => 42);
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);

    const reveal = revealCurrentSettingsWindow();
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(tauriMocks.show).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SETTINGS_WINDOW_PAINT_FRAME_TIMEOUT_MS - 1);
    expect(tauriMocks.show).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(reveal).resolves.toBe(true);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
    expect(tauriMocks.show).toHaveBeenCalledOnce();
    expect(tauriMocks.setFocus).toHaveBeenCalledOnce();
  });

  it("resolves immediately after two dispatched frames and clears the timeout fallback", async () => {
    const queuedFrames: FrameRequestCallback[] = [];
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      queuedFrames.push(callback);
      return queuedFrames.length;
    });
    const cancelAnimationFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);

    const pending = waitForNextPaintFrames();
    expect(vi.getTimerCount()).toBe(1);
    expect(queuedFrames).toHaveLength(1);

    queuedFrames.shift()!(0);
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    expect(queuedFrames).toHaveLength(1);

    queuedFrames.shift()!(16);
    await expect(pending).resolves.toBeUndefined();
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    // 正常路径已清理超时定时器，之后不会再次触发或取消任何帧。
    await vi.advanceTimersByTimeAsync(SETTINGS_WINDOW_PAINT_FRAME_TIMEOUT_MS);
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it("shows the window after two normal frames through revealCurrentSettingsWindow", async () => {
    const queuedFrames: FrameRequestCallback[] = [];
    const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      queuedFrames.push(callback);
      return queuedFrames.length;
    });
    const cancelAnimationFrame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", cancelAnimationFrame);

    const reveal = revealCurrentSettingsWindow();
    expect(tauriMocks.show).not.toHaveBeenCalled();
    queuedFrames.shift()!(0);
    expect(tauriMocks.show).not.toHaveBeenCalled();
    queuedFrames.shift()!(16);
    await expect(reveal).resolves.toBe(true);
    expect(cancelAnimationFrame).not.toHaveBeenCalled();
    expect(tauriMocks.show).toHaveBeenCalledOnce();
    expect(tauriMocks.setFocus).toHaveBeenCalledOnce();
  });
});
