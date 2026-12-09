// @vitest-environment jsdom
/**
 * @file window-reveal.test.ts
 * @description 设置窗与关于窗在 show() 前等待两帧 rAF 完成主题光栅化提交的时序测试。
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
  ABOUT_WINDOW_LABEL: "about",
  isSettingsWindowSurface: (surface: string) => surface === "settings",
  resolveDesktopWindowSurface: () => tauriMocks.surface,
}));

import {
  revealCurrentSettingsWindow,
  syncNativeWindowTheme,
} from "../../src/desktop/settings-window";
import { revealCurrentAboutWindow } from "../../src/desktop/about-window";
import { DEFAULT_THEME_SETTINGS } from "../../src/app/settings/app-settings";
import { applyThemeBeforeWindowReveal } from "../../src/app/settings/theme-css";

describe("window reveal frame gating", () => {
  beforeEach(() => {
    tauriMocks.isTauri.mockReturnValue(true);
    tauriMocks.invoke.mockClear();
    tauriMocks.show.mockClear();
    tauriMocks.setFocus.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("waits two animation frames before showing the settings and about windows", async () => {
    const queuedFrames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });

    tauriMocks.surface = "settings";
    const settingsPromise = revealCurrentSettingsWindow();
    expect(tauriMocks.show).not.toHaveBeenCalled();
    expect(queuedFrames).toHaveLength(1);
    queuedFrames.shift()!(16);
    expect(tauriMocks.show).not.toHaveBeenCalled();
    expect(queuedFrames).toHaveLength(1);
    queuedFrames.shift()!(32);
    await expect(settingsPromise).resolves.toBe(true);
    expect(tauriMocks.show).toHaveBeenCalledOnce();
    expect(tauriMocks.setFocus).toHaveBeenCalledOnce();

    tauriMocks.show.mockClear();
    tauriMocks.setFocus.mockClear();
    tauriMocks.surface = "about";

    const aboutPromise = revealCurrentAboutWindow();
    expect(tauriMocks.show).not.toHaveBeenCalled();
    queuedFrames.shift()!(48);
    expect(tauriMocks.show).not.toHaveBeenCalled();
    queuedFrames.shift()!(64);
    await expect(aboutPromise).resolves.toBe(true);
    expect(tauriMocks.show).toHaveBeenCalledOnce();
    expect(tauriMocks.setFocus).toHaveBeenCalledOnce();
  });

  it("applies the hydrated theme CSS before the hot-reuse reveal shows the window", async () => {
    // 热复用：原生侧不再先行 show，前端在「应用主题 CSS → 两帧提交」之后才 reveal。
    const queuedFrames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });
    const schemesSeenAtShow: Array<string | undefined> = [];
    tauriMocks.show.mockImplementation(async () => {
      schemesSeenAtShow.push(document.documentElement.dataset.themeScheme);
    });

    tauriMocks.surface = "settings";
    document.documentElement.dataset.themeScheme = "light";

    const darkTheme = { ...DEFAULT_THEME_SETTINGS, mode: "dark" as const };
    const pending = applyThemeBeforeWindowReveal(darkTheme, revealCurrentSettingsWindow);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // show 之前：新主题已写入文档，且仍处于等待合成提交的阶段
    expect(document.documentElement.dataset.themeScheme).toBe("dark");
    expect(queuedFrames).toHaveLength(1);
    expect(tauriMocks.show).not.toHaveBeenCalled();

    queuedFrames.shift()!(16);
    expect(tauriMocks.show).not.toHaveBeenCalled();
    queuedFrames.shift()!(32);
    await pending.revealed;

    expect(tauriMocks.show).toHaveBeenCalledOnce();
    expect(schemesSeenAtShow).toEqual(["dark"]);
    pending.dispose();
  });

  it("ignores sync_window_theme errors in non-Tauri or test contexts", async () => {
    tauriMocks.invoke.mockRejectedValueOnce(new Error("unavailable"));
    await expect(syncNativeWindowTheme("light")).resolves.toBeUndefined();
    expect(tauriMocks.invoke).toHaveBeenCalledWith("sync_window_theme", { mode: "light" });
  });
});
