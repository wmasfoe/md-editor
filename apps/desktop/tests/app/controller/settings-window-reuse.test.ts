// @vitest-environment jsdom
/**
 * @file settings-window-reuse.test.ts
 * @description 设置窗口热复用（取消回滚→隐藏→再次显示同步最新草稿→保存→隐藏）与原生主题同步契约。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import type { AppSettings, AppThemeSettings } from "../../../src/app/settings/app-settings";
import type * as AppSettingsModule from "../../../src/app/settings/app-settings";

const publishedThemes = vi.hoisted(() => [] as Array<AppThemeSettings | null>);
const savedPayloads = vi.hoisted(() => [] as AppSettings[]);
const mockHideWindow = vi.hoisted(() => vi.fn(async () => true));
const mockRevealWindow = vi.hoisted(() => vi.fn(async () => true));
const mockSyncNativeWindowTheme = vi.hoisted(() => vi.fn(async () => undefined));
const mockCloseEmbedded = vi.hoisted(() => vi.fn());
const mockShowToast = vi.hoisted(() => vi.fn());
const loadedRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const diskSettingsRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const shownListeners = vi.hoisted(() => new Set<() => void>());

vi.mock("../../../src/app/ai/local-ai-model", () => ({
  cancelLocalAiModelDownload: vi.fn(),
  checkLocalAiModelsRemoteUpdate: vi.fn(async () => []),
  deleteLocalAiModel: vi.fn(),
  downloadLocalAiModel: vi.fn(),
  listenToLocalAiModelProgress: vi.fn(() => () => {}),
  mergeLocalAiModelStatus: vi.fn((local: unknown) => local),
  readAllLocalAiModelsStatus: vi.fn(async () => []),
  readSystemSpecs: vi.fn(async () => null),
}));

vi.mock("../../../src/desktop/settings-window", () => ({
  hideCurrentSettingsWindow: mockHideWindow,
  revealCurrentSettingsWindow: mockRevealWindow,
  syncNativeWindowTheme: mockSyncNativeWindowTheme,
  listenToSettingsWindowShown: vi.fn((handler: () => void) => {
    shownListeners.add(handler);
    return () => {
      shownListeners.delete(handler);
    };
  }),
}));

vi.mock("../../../src/app/updates/update-bridge", () => ({
  sendUpdateCommand: vi.fn(),
}));

vi.mock("../../../src/app/settings/app-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    createAppThemePreviewSession: () => ({
      sessionId: "test-session",
      publish: vi.fn(async (theme: AppThemeSettings | null) => {
        publishedThemes.push(theme);
      }),
    }),
    createAppEditorPreviewSession: () => ({
      sessionId: "test-editor-session",
      publish: vi.fn(async () => undefined),
    }),
    loadAppSettings: vi.fn(async () => structuredClone(diskSettingsRef.current!)),
    listenToAppSettingsChanged: vi.fn(() => () => {}),
    publishAppLanguagePreview: vi.fn(async () => undefined),
    saveAppSettings: vi.fn(async (next: AppSettings) => {
      savedPayloads.push(next);
      diskSettingsRef.current = structuredClone(next);
    }),
  };
});

vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: loadedRef.current!,
    hasLoadedSettings: true,
    updateStatus: { currentVersion: "0.28.1", state: "idle" },
    isSettingsOpen: true,
    openSettings: vi.fn(),
    closeSettings: mockCloseEmbedded,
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

import { createDefaultSettings } from "../../../src/app/settings/app-settings";
import { useSettingsController } from "../../../src/app/controller/useSettingsController";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

async function mountController(surface: "settings-window" | "main") {
  let latest!: ReturnType<typeof useSettingsController>;
  function Harness() {
    latest = useSettingsController({ showToast: mockShowToast, surface });
    return null;
  }
  await act(async () => {
    root.render(createElement(Harness));
    await Promise.resolve();
  });
  return {
    get ctrl() {
      return latest;
    },
  };
}

beforeEach(async () => {
  await changeLanguage("zh");
  publishedThemes.length = 0;
  savedPayloads.length = 0;
  shownListeners.clear();
  mockHideWindow.mockClear();
  mockRevealWindow.mockClear();
  mockSyncNativeWindowTheme.mockClear();
  mockCloseEmbedded.mockClear();
  mockShowToast.mockClear();

  const initial: AppSettings = {
    ...createDefaultSettings(),
    theme: {
      ...createDefaultSettings().theme,
      mode: "light",
    },
  };
  loadedRef.current = initial;
  diskSettingsRef.current = structuredClone(initial);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useSettingsController hot-reuse lifecycle", () => {
  it("rolls back preview, hides window, syncs latest disk drafts on re-show, and hides on save", async () => {
    const harness = await mountController("settings-window");

    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(mockSyncNativeWindowTheme).toHaveBeenCalledWith("light");
    expect(document.documentElement.dataset.themeScheme).toBe("light");

    // 1. 修改草稿并触发校验错误（尚未保存）
    act(() => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
      harness.ctrl.setAssetsDirectoryDraft("/absolute/outside");
    });

    expect(harness.ctrl.themeDraft.mode).toBe("dark");
    expect(document.documentElement.dataset.themeScheme).toBe("dark");
    expect(mockSyncNativeWindowTheme).toHaveBeenLastCalledWith("dark");
    expect(publishedThemes.at(-1)?.mode).toBe("dark");

    await act(async () => {
      await harness.ctrl.saveSettings();
    });
    expect(harness.ctrl.settingsErrorMessage).not.toBeNull();
    expect(mockHideWindow).not.toHaveBeenCalled();

    // 2. 取消关闭：回滚预览、隐藏窗口，且不得在隐藏后重新广播预览
    const publishCountBeforeCancel = publishedThemes.length;
    await act(async () => {
      harness.ctrl.closeSettings();
      await Promise.resolve();
    });

    expect(savedPayloads).toHaveLength(0);
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(publishedThemes).toHaveLength(publishCountBeforeCancel + 1);
    expect(publishedThemes.at(-1)).toBeNull();
    expect(harness.ctrl.themeDraft.mode).toBe("light");
    expect(harness.ctrl.assetsDirectoryDraft).toBe("assets");
    expect(harness.ctrl.settingsErrorMessage).toBeNull();
    expect(document.documentElement.dataset.themeScheme).toBe("light");
    expect(mockSyncNativeWindowTheme).toHaveBeenLastCalledWith("light");

    // 3. 模拟隐藏期间磁盘设置被外部更新，再次触发 Cmd+, 热复用显示
    const updatedOnDisk: AppSettings = {
      ...createDefaultSettings(),
      assetsDirectory: "media",
      language: "en",
      theme: {
        ...createDefaultSettings().theme,
        mode: "dark",
      },
    };
    diskSettingsRef.current = structuredClone(updatedOnDisk);

    const publishCountBeforeReshow = publishedThemes.length;
    await act(async () => {
      for (const listener of shownListeners) {
        listener();
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    // 重新同步最新草稿，不重复执行首次 reveal，也不误广播预览事件
    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(publishedThemes).toHaveLength(publishCountBeforeReshow);
    expect(harness.ctrl.assetsDirectoryDraft).toBe("media");
    expect(harness.ctrl.languageDraft).toBe("en");
    expect(harness.ctrl.themeDraft.mode).toBe("dark");
    expect(mockSyncNativeWindowTheme).toHaveBeenLastCalledWith("dark");

    // 4. 在新基线上修改并保存：写入设置并隐藏窗口以备下次复用
    act(() => {
      harness.ctrl.setAssetsDirectoryDraft("images/docs");
    });

    await act(async () => {
      await harness.ctrl.saveSettings();
    });

    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.assetsDirectory).toBe("images/docs");
    expect(savedPayloads[0]?.theme.mode).toBe("dark");
    expect(publishedThemes.at(-1)).toBeNull();
    expect(mockHideWindow).toHaveBeenCalledTimes(2);
  });

  it("rolls back native window close request by hiding after restoring preview", async () => {
    const harness = await mountController("settings-window");

    act(() => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
    });
    expect(publishedThemes.at(-1)?.mode).toBe("dark");

    await act(async () => {
      await harness.ctrl.hideSettingsWindowAfterRollback();
    });

    expect(publishedThemes.at(-1)).toBeNull();
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.themeDraft.mode).toBe("light");
  });
});
