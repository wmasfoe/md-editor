// @vitest-environment jsdom
/**
 * @file settings-context-hydration.test.ts
 * @description 设置上下文首帧非阻塞解锁与原生窗口主题同步测试。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultSettings, type AppSettings } from "../../src/app/settings/app-settings";
import type * as AppSettingsModule from "../../src/app/settings/app-settings";

const mockSyncNativeWindowTheme = vi.hoisted(() => vi.fn(async () => undefined));
const mockApplyCustomThemeCss = vi.hoisted(() => vi.fn(() => () => {}));
const loadDeferred = vi.hoisted(() => ({
  resolveSettings: null as ((value: AppSettings) => void) | null,
  resolveModelStatus: null as
    | ((value: {
        modelId: string;
        status: "available";
        downloadedBytes: number;
        totalBytes: number;
        version: string;
      }) => void)
    | null,
}));

vi.mock("../../src/desktop/settings-window", () => ({
  openSettingsWindow: vi.fn(async () => true),
  syncNativeWindowTheme: mockSyncNativeWindowTheme,
}));

vi.mock("../../src/app/settings/theme-css", () => ({
  applyCustomThemeCss: mockApplyCustomThemeCss,
}));

vi.mock("../../src/app/ai/local-ai-model", () => ({
  mergeLocalAiModelStatus: vi.fn(
    (local: AppSettings["ai"]["localModel"], status: { status: string; version: string }) => ({
      ...local,
      status: status.status,
      version: status.version,
    }),
  ),
  readLocalAiModelStatus: vi.fn(
    () =>
      new Promise((resolve) => {
        loadDeferred.resolveModelStatus = resolve;
      }),
  ),
}));

vi.mock("../../src/app/updates/use-app-updates", () => ({
  useAppUpdates: () => ({
    updateStatus: { currentVersion: "0.28.1", state: "idle" },
    checkForUpdate: vi.fn(),
    relaunchUpdate: vi.fn(),
    downloadUpdate: vi.fn(),
    applyDownloadedUpdate: vi.fn(),
    updateNotice: null,
    resolveUpdateNotice: vi.fn(),
    skipUpdateVersion: vi.fn(),
    updatePromptState: { skippedVersion: null, lastNotifiedVersion: null },
    lastCheckedAt: null,
  }),
}));

vi.mock("../../src/app/error-reporting/sentry", () => ({
  syncSentryWithSettings: vi.fn(),
}));

vi.mock("../../src/app/settings/app-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    loadAppSettings: vi.fn(
      () =>
        new Promise<AppSettings>((resolve) => {
          loadDeferred.resolveSettings = resolve;
        }),
    ),
    listenToAppSettingsChanged: vi.fn(() => () => {}),
    listenToAppThemePreviewChanged: vi.fn(() => () => {}),
    listenToAppEditorPreviewChanged: vi.fn(() => () => {}),
    listenToAppLanguagePreviewChanged: vi.fn(() => () => {}),
  };
});

import { AppSettingsProvider, useAppSettings } from "../../src/app/settings-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  mockSyncNativeWindowTheme.mockClear();
  mockApplyCustomThemeCss.mockClear();
  loadDeferred.resolveSettings = null;
  loadDeferred.resolveModelStatus = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AppSettingsProvider non-blocking hydration & native theme sync", () => {
  it("marks settings loaded before local AI model disk scan finishes and syncs native theme", async () => {
    let latestContext!: ReturnType<typeof useAppSettings>;
    function Consumer() {
      latestContext = useAppSettings();
      return null;
    }

    await act(async () => {
      root.render(
        createElement(
          AppSettingsProvider,
          { showToast: vi.fn(), surface: "main" },
          createElement(Consumer),
        ),
      );
      await Promise.resolve();
    });

    // 加载完成前不应提前把 Rust 已设好的窗口主题覆盖回 "system"
    expect(latestContext.hasLoadedSettings).toBe(false);
    expect(mockSyncNativeWindowTheme).not.toHaveBeenCalled();

    const loaded: AppSettings = {
      ...createDefaultSettings(),
      theme: {
        ...createDefaultSettings().theme,
        mode: "light",
      },
    };

    await act(async () => {
      loadDeferred.resolveSettings?.(loaded);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 即使本地模型扫描尚未返回，hasLoadedSettings 也必须立刻就绪，且同步原生主题
    expect(latestContext.hasLoadedSettings).toBe(true);
    expect(latestContext.settings.theme.mode).toBe("light");
    expect(mockSyncNativeWindowTheme).toHaveBeenCalledWith("light");

    await act(async () => {
      loadDeferred.resolveModelStatus?.({
        modelId: loaded.ai.localModel.modelId,
        status: "available",
        downloadedBytes: 1024,
        totalBytes: 1024,
        version: "1.2.0",
      });
      await Promise.resolve();
    });

    // 后台扫描完成后无感水合本地模型状态
    expect(latestContext.settings.ai.localModel.status).toBe("available");
    expect(latestContext.settings.ai.localModel.version).toBe("1.2.0");
  });
});
