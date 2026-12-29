// @vitest-environment jsdom
/**
 * @file settings-window-reuse.test.ts
 * @description 设置窗口热复用（取消回滚→隐藏→再次显示同步最新草稿→保存→隐藏）与原生主题同步契约。
 */
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import type * as TauriCore from "@tauri-apps/api/core";
import type {
  AppEditorPreviewEvent,
  AppSettings,
  AppThemePreviewEvent,
} from "../../../src/app/settings/app-settings";
import type * as AppSettingsModule from "../../../src/app/settings/app-settings";

const pluginStatus = vi.hoisted(() => vi.fn());
vi.mock("../../../src/app/plugins/storage", () => ({ requestPluginStatus: pluginStatus }));
const savedPayloads = vi.hoisted(() => [] as AppSettings[]);
const mockHideWindow = vi.hoisted(() => vi.fn(async () => true));
const mockRevealWindow = vi.hoisted(() => vi.fn(async () => true));
// 记录每次 reveal（即原生 show）发生时已经写入文档的主题明暗，用来锁住「先水合、后 show」的时序。
const revealedThemeSchemes = vi.hoisted(() => [] as Array<string | undefined>);
const mockSyncNativeWindowTheme = vi.hoisted(() => vi.fn(async () => undefined));
const mockCloseEmbedded = vi.hoisted(() => vi.fn());
const mockShowToast = vi.hoisted(() => vi.fn());
const loadedRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const diskSettingsRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const shownListeners = vi.hoisted(() => new Set<() => void>());
const waitForPreviewDelivery = vi.hoisted(() =>
  vi.fn<(event: AppThemePreviewEvent | AppEditorPreviewEvent) => Promise<void>>(),
);
const nativeStorage = vi.hoisted(() => ({ enabled: false }));
const invokeSettings = vi.hoisted(() =>
  vi.fn<(name: string, args?: { settings: AppSettings }) => Promise<unknown>>(),
);
const writeSettings = vi.hoisted(() => vi.fn<(settings: AppSettings) => Promise<unknown>>());
const announceSettings = vi.hoisted(() => vi.fn<(settings: AppSettings) => Promise<void>>());
const modelProgress = vi.hoisted(() => new Set<(status: unknown) => void>());

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof TauriCore>()),
  isTauri: () => nativeStorage.enabled,
  invoke: invokeSettings,
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: AppSettings) => {
    if (name === "md-editor-app-settings-changed") await announceSettings(payload);
    window.dispatchEvent(new CustomEvent(name, { detail: payload }));
  },
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    const listener = (event: Event) => handler({ payload: (event as CustomEvent).detail });
    window.addEventListener(name, listener);
    return () => window.removeEventListener(name, listener);
  },
}));

vi.mock("../../../src/app/ai/local-ai-model", async () => ({
  cancelLocalAiModelDownload: vi.fn(),
  checkLocalAiModelsRemoteUpdate: vi.fn(async () => []),
  deleteLocalAiModel: vi.fn(),
  downloadLocalAiModel: vi.fn(),
  listenToLocalAiModelProgress: vi.fn((listener: (status: unknown) => void) => {
    modelProgress.add(listener);
    return () => modelProgress.delete(listener);
  }),
  mergeLocalAiModelStatus: (await import("../../../src/app/ai/local-ai-model-state"))
    .mergeLocalAiModelStatus,
  readAllLocalAiModelsStatus: vi.fn(async () => []),
  readSystemSpecs: vi.fn(async () => null),
}));

// The mount-time profile probe belongs to local data cleanup, not to native menu persistence.
vi.mock("../../../src/app/ai/style-learning/style-learning-storage", () => ({
  loadStyleProfile: async () => null,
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
  // The simulated transport can hold delivery independently of the receiver's persisted read.
  const transport =
    (name: string) => async (event: AppThemePreviewEvent | AppEditorPreviewEvent) => {
      await waitForPreviewDelivery(event);
      window.dispatchEvent(new CustomEvent(name, { detail: event }));
    };
  return {
    ...actual,
    createAppThemePreviewSession: (
      options: Parameters<typeof actual.createAppThemePreviewSession>[0],
    ) =>
      actual.createAppThemePreviewSession({
        ...options,
        publishEvent: transport(actual.APP_THEME_PREVIEW_CHANGED_EVENT),
      }),
    createAppEditorPreviewSession: (
      options: Parameters<typeof actual.createAppEditorPreviewSession>[0],
    ) =>
      actual.createAppEditorPreviewSession({
        ...options,
        publishEvent: transport(actual.APP_EDITOR_PREVIEW_CHANGED_EVENT),
      }),
    loadAppSettings: vi.fn(async () =>
      nativeStorage.enabled ? actual.loadAppSettings() : structuredClone(diskSettingsRef.current!),
    ),
    listenToAppSettingsChanged: vi.fn(() => () => {}),
    publishAppLanguagePreview: vi.fn(async () => undefined),
    saveAppSettings: vi.fn(async (...args: Parameters<typeof actual.saveAppSettings>) => {
      if (nativeStorage.enabled) return actual.saveAppSettings(...args);
      const [next] = args;
      savedPayloads.push(next);
      diskSettingsRef.current = structuredClone(next);
      return next;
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

import {
  createAppEditorPreviewCoordinator,
  createAppThemePreviewCoordinator,
  createDefaultSettings,
  listenToAppEditorPreviewChanged,
  listenToAppThemePreviewChanged,
  loadAppSettings,
  saveAppSettings,
} from "../../../src/app/settings/app-settings";
import { useSettingsController } from "../../../src/app/controller/useSettingsController";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let received: ReturnType<typeof connectPreviewReceiver>;

function connectPreviewReceiver() {
  const themes: AppThemePreviewEvent[] = [];
  const editors: AppEditorPreviewEvent[] = [];
  const onPreviewTheme = vi.fn();
  const onPreviewEditor = vi.fn();
  const loadPersistedSettings = vi.fn(async () => structuredClone(diskSettingsRef.current!));
  const applyPersisted = vi.fn<(settings: AppSettings) => void>();
  const theme = createAppThemePreviewCoordinator({
    loadPersistedSettings,
    onPersistedSettings: applyPersisted,
    onPreviewTheme,
  });
  const editor = createAppEditorPreviewCoordinator({
    loadPersistedSettings,
    onPersistedSettings: applyPersisted,
    onPreviewEditor,
  });
  const stopTheme = listenToAppThemePreviewChanged((event) => {
    themes.push(event);
    void theme.handle(event);
  });
  const stopEditor = listenToAppEditorPreviewChanged((event) => {
    editors.push(event);
    void editor.handle(event);
  });
  return {
    themes,
    editors,
    onPreviewTheme,
    onPreviewEditor,
    applyPersisted,
    loadPersistedSettings,
    theme,
    editor,
    dispose() {
      stopTheme?.();
      stopEditor?.();
      theme.dispose();
      editor.dispose();
    },
  };
}

async function mountController(surface: "settings-window" | "main", { strict = false } = {}) {
  let latest!: ReturnType<typeof useSettingsController>;
  function Harness() {
    latest = useSettingsController({ showToast: mockShowToast, surface });
    return null;
  }
  await act(async () => {
    const element = createElement(Harness);
    root.render(strict ? createElement(StrictMode, null, element) : element);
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
  nativeStorage.enabled = false;
  announceSettings.mockReset().mockResolvedValue(undefined);
  writeSettings.mockReset().mockImplementation(async (settings) => {
    savedPayloads.push(settings);
    diskSettingsRef.current = structuredClone(settings);
    return { status: "saved" };
  });
  invokeSettings.mockReset().mockImplementation(async (name, args) => {
    if (name === "load_app_settings") return structuredClone(diskSettingsRef.current);
    if (name === "save_app_settings_and_update_menu" && args) {
      return writeSettings(args.settings);
    }
    if (name === "get_local_ai_runtime_status" || name === "reapply_app_menu") return {};
    throw new Error(`Unexpected simulated command: ${name}`);
  });
  received = connectPreviewReceiver();
  waitForPreviewDelivery.mockReset().mockResolvedValue(undefined);
  savedPayloads.length = 0;
  pluginStatus.mockReset();
  shownListeners.clear();
  mockHideWindow.mockReset().mockResolvedValue(true);
  mockRevealWindow.mockClear();
  revealedThemeSchemes.length = 0;
  mockRevealWindow.mockImplementation(async () => {
    revealedThemeSchemes.push(document.documentElement.dataset.themeScheme);
    return true;
  });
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
  received.dispose();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const graph = "editor.editGraphicalCodeBlock";
const free = { occupiedKeys: [] };
const conflict = { occupiedKeys: [{ id: "example.draw", key: "Mod-Shift-Y" }] };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function startCheck(harness: Awaited<ReturnType<typeof mountController>>) {
  const status = deferred<{ occupiedKeys: { id: string; key: string }[] }>();
  pluginStatus.mockReturnValueOnce(status.promise);
  act(() => harness.ctrl.captureShortcutDraft(graph, "Mod-Shift-Y"));
  let done!: Promise<void>;
  act(() => {
    done = harness.ctrl.saveSettings();
  });
  expect(harness.ctrl.isSavingSettings).toBe(true);
  return { ...status, done };
}

async function showAgain() {
  await act(async () => {
    for (const listener of shownListeners) listener();
  });
}

type SettingsController = Awaited<ReturnType<typeof mountController>>;

async function editPreviews(
  harness: SettingsController,
  mode: "dark" | "system",
  wysiwygFontSize: number,
) {
  await act(async () => {
    harness.ctrl.setThemeDraft((draft) => ({ ...draft, mode }));
    harness.ctrl.setEditorSettingsDraft((draft) => ({ ...draft, wysiwygFontSize }));
  });
}

function expectActivePreviews(mode: "dark" | "system", wysiwygFontSize: number) {
  expect(received.onPreviewTheme).toHaveBeenLastCalledWith(expect.objectContaining({ mode }));
  expect(received.onPreviewEditor).toHaveBeenLastCalledWith(
    expect.objectContaining({ wysiwygFontSize }),
  );
}

async function saveWithDeferredWrite(harness: SettingsController) {
  const themeCount = received.themes.length;
  const editorCount = received.editors.length;
  const hideCount = mockHideWindow.mock.calls.length;
  const write = deferred<AppSettings>();
  const startWrite = vi.fn((_payload: AppSettings) => write.promise);
  vi.mocked(saveAppSettings).mockImplementationOnce(startWrite);
  let saving!: Promise<void>;
  await act(async () => {
    saving = harness.ctrl.saveSettings();
  });
  expect(startWrite).toHaveBeenCalledOnce();
  expect(received.themes).toHaveLength(themeCount);
  expect(received.editors).toHaveLength(editorCount);
  expect(mockHideWindow).toHaveBeenCalledTimes(hideCount);
  await act(async () => {
    const [payload] = startWrite.mock.calls[0]!;
    diskSettingsRef.current = structuredClone(payload);
    write.resolve(payload);
    await saving;
  });
}

function clearAttempts(channel: "theme" | "editor") {
  return waitForPreviewDelivery.mock.calls.flatMap(([event]) =>
    (
      channel === "theme"
        ? "theme" in event && event.theme === null
        : "editor" in event && event.editor === null
    )
      ? [event.sessionId]
      : [],
  );
}

describe("settings save stages", () => {
  it("keeps a successful write committed through real model progress and a failed preview end", async () => {
    nativeStorage.enabled = true;
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    waitForPreviewDelivery.mockRejectedValueOnce(new Error("theme end rejected"));
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toHaveLength(1);
    expect(announceSettings).toHaveBeenCalledOnce();
    expect(harness.ctrl.settingsErrorMessage).toContain("预览清理失败");

    diskSettingsRef.current = { ...diskSettingsRef.current!, assetsDirectory: "model-side-newest" };
    await act(async () => {
      for (const listener of modelProgress) {
        listener({ ...harness.ctrl.aiSettingsDraft.localModel, status: "downloading" });
      }
    });
    expect(harness.ctrl.aiSettingsDraft.localModel.status).toBe("downloading");
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toHaveLength(1);
    expect(announceSettings).toHaveBeenCalledOnce();
    expect(diskSettingsRef.current?.assetsDirectory).toBe("model-side-newest");
    expect(clearAttempts("theme")).toEqual(Array(2).fill(received.themes[0].sessionId));
    expect(clearAttempts("editor")).toHaveLength(1);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("retries a rejected native menu refresh and broadcasts a fresh read without writing again", async () => {
    nativeStorage.enabled = true;
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    writeSettings.mockImplementationOnce(async (settings) => {
      savedPayloads.push(settings);
      const pinnedCommandIds = ["file.save", "plugin.uninstalled"];
      diskSettingsRef.current = structuredClone({
        ...settings,
        commandPalette: { pinnedCommandIds },
      });
      return { status: "menuRefreshFailed", message: "menu fault", pinnedCommandIds };
    });
    announceSettings.mockRejectedValueOnce(new Error("broadcast fault"));
    await act(async () => harness.ctrl.saveSettings());
    expect(harness.ctrl.settingsErrorMessage).toContain("menu fault");
    expect(harness.ctrl.settingsErrorMessage).toContain("broadcast fault");
    expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
    expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
    expect(mockHideWindow).not.toHaveBeenCalled();

    diskSettingsRef.current = {
      ...diskSettingsRef.current!,
      assetsDirectory: "newer-preference",
      commandPalette: { pinnedCommandIds: ["plugin.uninstalled"] },
    };
    await act(async () => harness.ctrl.saveSettings());
    expect(
      invokeSettings.mock.calls
        .map(([command]) => command)
        .filter((command) => command !== "get_local_ai_runtime_status"),
    ).toEqual(["save_app_settings_and_update_menu", "load_app_settings", "reapply_app_menu"]);
    expect(announceSettings.mock.calls.map(([value]) => value.assetsDirectory)).toEqual([
      "assets",
      "newer-preference",
    ]);
    expect(
      announceSettings.mock.calls.map(([value]) => value.commandPalette.pinnedCommandIds),
    ).toEqual([["file.save", "plugin.uninstalled"], ["plugin.uninstalled"]]);
    expect(diskSettingsRef.current?.assetsDirectory).toBe("newer-preference");
    expect(savedPayloads).toHaveLength(1);
    expect(clearAttempts("theme")).toHaveLength(1);
    expect(clearAttempts("editor")).toHaveLength(1);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("treats a reported write failure differently from a lost write receipt", async () => {
    nativeStorage.enabled = true;
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    writeSettings.mockResolvedValueOnce({ status: "writeFailed", message: "write fault" });
    await act(async () => harness.ctrl.saveSettings());
    expect(harness.ctrl.settingsErrorMessage).toBe("write fault");
    expect(announceSettings).not.toHaveBeenCalled();
    expect(clearAttempts("theme")).toHaveLength(0);

    writeSettings.mockRejectedValueOnce(new Error("receipt lost"));
    await act(async () => harness.ctrl.saveSettings());
    expect(harness.ctrl.settingsErrorMessage).toContain("无法确认");
    await act(async () => harness.ctrl.saveSettings());
    expect(writeSettings).toHaveBeenCalledTimes(2);
    expect(mockHideWindow).not.toHaveBeenCalled();
  });

  it("preserves a real edit while the first native write is pending", async () => {
    nativeStorage.enabled = true;
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    const write = deferred<void>();
    writeSettings.mockImplementationOnce(async (settings) => {
      await write.promise;
      savedPayloads.push(settings);
      diskSettingsRef.current = structuredClone(settings);
      return { status: "saved" };
    });
    let saving!: Promise<void>;
    await act(async () => {
      saving = harness.ctrl.saveSettings();
    });
    await editPreviews(harness, "system", 22);
    await act(async () => {
      write.resolve();
      await saving;
    });
    expect(savedPayloads[0].theme.mode).toBe("dark");
    expectActivePreviews("system", 22);
    expect(mockHideWindow).not.toHaveBeenCalled();

    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads.map(({ theme, editor }) => [theme.mode, editor.wysiwygFontSize])).toEqual([
      ["dark", 21],
      ["system", 22],
    ]);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it.each(["save", "cancel"] as const)(
    "settles a queued %s once across duplicate reopen reads",
    async (action) => {
      const harness = await mountController("settings-window");
      await editPreviews(harness, "dark", 21);
      const end = deferred<void>();
      waitForPreviewDelivery.mockImplementation(async (event) => {
        if ("editor" in event && event.editor === null) await end.promise;
      });
      await act(async () => harness.ctrl.closeSettings());
      const staleRead = deferred<AppSettings>();
      vi.mocked(loadAppSettings).mockReturnValueOnce(staleRead.promise);
      await showAgain();
      await editPreviews(harness, "system", 22);
      let first!: Promise<void>;
      let duplicate!: Promise<void>;
      await act(async () => {
        first = harness.ctrl.saveSettings();
        duplicate = harness.ctrl.saveSettings();
      });
      diskSettingsRef.current = { ...diskSettingsRef.current!, assetsDirectory: "fresh-untouched" };
      await showAgain();
      if (action === "cancel") await act(async () => harness.ctrl.closeSettings());
      await act(async () => {
        end.resolve();
        await Promise.all([first, duplicate]);
        staleRead.resolve(createDefaultSettings());
      });
      expect(mockHideWindow).toHaveBeenCalledOnce();
      expect(
        savedPayloads.map(({ assetsDirectory, theme, editor }) => [
          assetsDirectory,
          theme.mode,
          editor.wysiwygFontSize,
        ]),
      ).toEqual(action === "save" ? [["fresh-untouched", "system", 22]] : []);
    },
  );
});

describe("preview cleanup recovery", () => {
  it.each(["theme", "editor"] as const)(
    "retries only the %s end with its original ID after repeated rejection and overlapping close requests",
    async (channel) => {
      const harness = await mountController("settings-window");
      await editPreviews(harness, "dark", 21);
      const rejected = deferred<void>();
      let failures = 0;
      waitForPreviewDelivery.mockImplementation(async (event) => {
        const failingEnd =
          channel === "theme"
            ? "theme" in event && event.theme === null
            : "editor" in event && event.editor === null;
        if (!failingEnd) return;
        failures += 1;
        if (failures === 1) await rejected.promise;
        if (failures === 2) throw new Error("second rejection");
      });
      await act(async () => harness.ctrl.closeSettings());
      let overlapping!: Promise<void>;
      await act(async () => {
        overlapping = harness.ctrl.hideSettingsWindowAfterRollback();
      });
      expect(clearAttempts(channel)).toHaveLength(1);
      await act(async () => {
        rejected.reject(new Error("first rejection"));
        await overlapping;
      });
      expect(harness.ctrl.settingsErrorMessage).toBe("first rejection");
      await act(async () => harness.ctrl.hideSettingsWindowAfterRollback());
      expect(harness.ctrl.settingsErrorMessage).toBe("second rejection");
      expect(mockHideWindow).not.toHaveBeenCalled();
      await act(async () => harness.ctrl.closeSettings());

      const opposite = channel === "theme" ? "editor" : "theme";
      const failedId =
        channel === "theme" ? received.themes[0].sessionId : received.editors[0].sessionId;
      expect(clearAttempts(channel)).toEqual([failedId, failedId, failedId]);
      expect(clearAttempts(opposite)).toHaveLength(1);
      expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual(["dark", null]);
      expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
        21,
        null,
      ]);
      expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
      expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
      expect(harness.ctrl.settingsErrorMessage).toBeNull();
      expect(mockHideWindow).toHaveBeenCalledOnce();
    },
  );

  it("retries cleanup after a successful write without overwriting a newer disk value", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    waitForPreviewDelivery.mockRejectedValueOnce(new Error("send failed"));
    await act(async () => harness.ctrl.saveSettings());
    expect(harness.ctrl.settingsErrorMessage).toContain("设置已保存，但预览清理失败");
    expect(savedPayloads).toHaveLength(1);
    const newerDisk = { ...diskSettingsRef.current!, assetsDirectory: "newer-preference" };
    diskSettingsRef.current = newerDisk;
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toHaveLength(1);
    expect(diskSettingsRef.current).toBe(newerDisk);
    expect(received.applyPersisted).toHaveBeenLastCalledWith(newerDisk);
    expect(clearAttempts("theme")).toEqual([
      received.themes[0].sessionId,
      received.themes[0].sessionId,
    ]);
    expect(clearAttempts("editor")).toHaveLength(1);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("clears a new edit and the failed original channel without resending the successful end", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    const themeId = received.themes[0].sessionId;
    const editorId = received.editors[0].sessionId;
    waitForPreviewDelivery.mockRejectedValueOnce(new Error("theme end rejected"));
    await act(async () => harness.ctrl.closeSettings());
    await act(async () => {
      harness.ctrl.setEditorSettingsDraft((value) => ({ ...value, wysiwygFontSize: 22 }));
    });
    expectActivePreviews("dark", 22);
    const newEditorId = received.editors.at(-1)!.sessionId;
    expect(newEditorId).not.toBe(editorId);
    await act(async () => harness.ctrl.hideSettingsWindowAfterRollback());
    expect(clearAttempts("theme")).toEqual([themeId, themeId]);
    expect(clearAttempts("editor")).toEqual([editorId, newEditorId]);
    expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
    expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("retains fallback edits through a failed reopen and merges untouched fields on retry", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    const end = deferred<void>();
    waitForPreviewDelivery.mockImplementation(async (event) => {
      if ("editor" in event && event.editor === null) {
        if (event.sequence === 2) await end.promise;
        if (event.sequence === 3) throw new Error("reopen retry failed");
      }
    });
    await act(async () => harness.ctrl.closeSettings());
    await showAgain();
    await act(async () => {
      harness.ctrl.setEditorSettingsDraft((draft) => ({ ...draft, wysiwygFontSize: 22 }));
    });
    await act(async () => end.reject(new Error("first end failed")));
    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.settingsErrorMessage).toContain("reopen retry failed");
    expect(harness.ctrl.editorSettingsDraft.wysiwygFontSize).toBe(22);

    const disk = diskSettingsRef.current!;
    diskSettingsRef.current = {
      ...disk,
      theme: { ...disk.theme, mode: "system" },
      editor: { ...disk.editor, codeFontFamily: "SF Mono" },
      assetsDirectory: "newer-assets",
    };
    await showAgain();
    expect(mockRevealWindow).toHaveBeenCalledTimes(2);
    expect(harness.ctrl.settingsErrorMessage).toBeNull();
    expect(harness.ctrl.assetsDirectoryDraft).toBe("newer-assets");
    expect(harness.ctrl.themeDraft.mode).toBe("system");
    expect(received.onPreviewTheme.mock.calls.map(([value]) => value?.mode ?? null)).toEqual([
      "dark",
      null,
    ]);
    expect(received.onPreviewEditor).toHaveBeenLastCalledWith(
      expect.objectContaining({ wysiwygFontSize: 22, codeFontFamily: "SF Mono" }),
    );
    expect(new Set(clearAttempts("editor")).size).toBe(1);
    expect(clearAttempts("editor")).toHaveLength(3);
    expect(clearAttempts("theme")).toHaveLength(1);
  });

  it("saves the last fallback input after a failed open even when it returns to the earlier draft", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    const end = deferred<void>();
    waitForPreviewDelivery.mockImplementation(async (event) => {
      if ("editor" in event && event.editor === null) {
        if (event.sequence === 2) await end.promise;
        if (event.sequence === 3 && event.sessionId === received.editors[0]?.sessionId) {
          throw new Error("reopen retry failed");
        }
      }
    });
    await act(async () => harness.ctrl.closeSettings());
    await showAgain();
    await editPreviews(harness, "system", 22);
    await editPreviews(harness, "dark", 21);
    await act(async () => end.reject(new Error("first end failed")));
    expect(harness.ctrl.settingsErrorMessage).toContain("reopen retry failed");
    expect(savedPayloads).toHaveLength(0);
    const disk = diskSettingsRef.current!;
    diskSettingsRef.current = {
      ...disk,
      editor: { ...disk.editor, codeFontFamily: "SF Mono" },
      assetsDirectory: "newer-assets",
    };
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toEqual([
      expect.objectContaining({
        assetsDirectory: "newer-assets",
        theme: expect.objectContaining({ mode: "dark" }),
        editor: expect.objectContaining({ wysiwygFontSize: 21, codeFontFamily: "SF Mono" }),
      }),
    ]);
    expect(harness.ctrl.settingsErrorMessage).toBeNull();
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("rejects the unseen first messages of a retired WebView even after its replacement clears", async () => {
    vi.stubGlobal("__INKPOINT_SETTINGS_WINDOW_GENERATION__", 8);
    const old = await mountController("settings-window");
    const held = deferred<void>();
    waitForPreviewDelivery.mockImplementation(async (event) => {
      if (event.ownership?.windowGeneration === 8 && event.sequence === 1) await held.promise;
    });
    await editPreviews(old, "dark", 21);
    await act(async () => old.ctrl.closeSettings());
    await act(async () => root.render(null));
    vi.stubGlobal("__INKPOINT_SETTINGS_WINDOW_GENERATION__", 9);
    const fresh = await mountController("settings-window");
    await editPreviews(fresh, "system", 22);
    expectActivePreviews("system", 22);
    await act(async () => fresh.ctrl.closeSettings());
    await act(async () => held.resolve());
    expect(
      received.themes.map(({ ownership, sequence }) => [ownership?.windowGeneration, sequence]),
    ).toEqual([
      [9, 1],
      [9, 2],
      [8, 1],
      [8, 2],
    ]);
    expect(
      received.editors.map(({ ownership, sequence }) => [ownership?.windowGeneration, sequence]),
    ).toEqual([
      [9, 1],
      [9, 2],
      [8, 1],
      [8, 2],
    ]);
    expect(received.onPreviewTheme.mock.calls.map(([value]) => value?.mode ?? null)).toEqual([
      "system",
      null,
    ]);
    expect(
      received.onPreviewEditor.mock.calls.map(([value]) => value?.wysiwygFontSize ?? null),
    ).toEqual([22, null]);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });
});

describe("settings window preview lifecycle", () => {
  it("clears both previews once when closing embedded settings", async () => {
    const harness = await mountController("main");
    await editPreviews(harness, "dark", 21);
    expect(received.themes).toHaveLength(0);
    expect(received.editors).toHaveLength(0);
    await act(async () => harness.ctrl.closeSettings());
    expect(mockCloseEmbedded).toHaveBeenCalledOnce();
    expect(received.themes.map(({ theme }) => theme)).toEqual([null]);
    expect(received.editors.map(({ editor }) => editor)).toEqual([null]);
    expect(received.onPreviewTheme.mock.calls).toEqual([[null]]);
    expect(received.onPreviewEditor.mock.calls).toEqual([[null]]);
  });

  it.each(["save", "cancel", "native close"] as const)(
    "publishes and clears both previews once per editing session across %s and two reopens",
    async (exit) => {
      vi.stubGlobal("__INKPOINT_SETTINGS_WINDOW_GENERATION__", 42);
      const harness = await mountController("settings-window", { strict: true });
      expect(received.themes).toHaveLength(0);
      expect(received.editors).toHaveLength(0);
      const themeSessions = new Set<string>();
      const editorSessions = new Set<string>();
      const previewsAtHide: Array<readonly [unknown, unknown]> = [];
      mockHideWindow.mockImplementation(async () => {
        previewsAtHide.push([
          received.onPreviewTheme.mock.lastCall?.[0],
          received.onPreviewEditor.mock.lastCall?.[0],
        ]);
        return true;
      });
      for (const round of [0, 1, 2]) {
        const themeCount = received.themes.length;
        const editorCount = received.editors.length;
        if (round > 0) await showAgain();
        expect(received.themes).toHaveLength(themeCount);
        expect(received.editors).toHaveLength(editorCount);
        expect(mockRevealWindow).toHaveBeenCalledTimes(round + 1);

        await editPreviews(harness, "dark", 21);
        expectActivePreviews("dark", 21);
        // A delayed duplicate show notification must preserve the current drafts and session.
        await showAgain();
        expectActivePreviews("dark", 21);
        expect(harness.ctrl.themeDraft.mode).toBe("dark");
        expect(harness.ctrl.editorSettingsDraft.wysiwygFontSize).toBe(21);
        expect(mockRevealWindow).toHaveBeenCalledTimes(round + 1);
        await editPreviews(harness, "system", 22);
        expectActivePreviews("system", 22);

        if (exit === "save") {
          await saveWithDeferredWrite(harness);
        } else if (exit === "cancel") {
          await act(async () => harness.ctrl.closeSettings());
        } else {
          await act(async () => harness.ctrl.hideSettingsWindowAfterRollback());
        }

        const themes = received.themes.slice(themeCount);
        const editors = received.editors.slice(editorCount);
        expect(themes.map(({ theme }) => theme?.mode ?? null)).toEqual(["dark", "system", null]);
        expect(editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
          21,
          22,
          null,
        ]);
        expect(themes.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
        expect(editors.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
        expect(themes.map(({ ownership }) => ownership)).toEqual(
          Array.from({ length: 3 }, () => ({ windowGeneration: 42, editingSequence: round + 1 })),
        );
        expect(editors.map(({ ownership }) => ownership)).toEqual(
          themes.map(({ ownership }) => ownership),
        );
        expect(new Set(themes.map(({ sessionId }) => sessionId)).size).toBe(1);
        expect(new Set(editors.map(({ sessionId }) => sessionId)).size).toBe(1);
        themeSessions.add(themes[0].sessionId);
        editorSessions.add(editors[0].sessionId);
        expect(themeSessions.size).toBe(round + 1);
        expect(editorSessions.size).toBe(round + 1);
        expect(mockHideWindow).toHaveBeenCalledTimes(round + 1);
        expect(previewsAtHide.at(-1)).toEqual([null, null]);
        expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
        expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
        expect(received.applyPersisted).toHaveBeenLastCalledWith(diskSettingsRef.current);
      }
    },
  );

  it("keeps new previews when an old clear read, old messages and an old save arrive late", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    const staleWrite = deferred<AppSettings>();
    const write = vi.fn(() => staleWrite.promise);
    vi.mocked(saveAppSettings).mockImplementationOnce(write);
    let saving!: Promise<void>;
    await act(async () => {
      saving = harness.ctrl.saveSettings();
    });
    expect(write).toHaveBeenCalledOnce();

    const staleRead = deferred<AppSettings>();
    received.loadPersistedSettings
      .mockReturnValueOnce(staleRead.promise)
      .mockReturnValueOnce(staleRead.promise);
    await act(async () => {
      harness.ctrl.closeSettings();
      await harness.ctrl.hideSettingsWindowAfterRollback();
    });
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual(["dark", null]);
    expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
      21,
      null,
    ]);
    expect(received.loadPersistedSettings).toHaveBeenCalledTimes(2);
    await showAgain();
    await editPreviews(harness, "system", 22);
    expectActivePreviews("system", 22);

    const [oldTheme, oldThemeEnd] = received.themes;
    const [oldEditor, oldEditorEnd] = received.editors;
    await act(async () => {
      // Delivery after the new draft is already active includes even a higher old sequence.
      await received.theme.handle({ ...oldTheme, sequence: oldThemeEnd.sequence + 1 });
      await received.editor.handle({ ...oldEditor, sequence: oldEditorEnd.sequence + 1 });
      await received.theme.handle({ ...oldThemeEnd, sequence: oldThemeEnd.sequence + 2 });
      await received.editor.handle({ ...oldEditorEnd, sequence: oldEditorEnd.sequence + 2 });
      staleRead.resolve(createDefaultSettings());
      staleWrite.resolve(createDefaultSettings());
      await saving;
    });
    expectActivePreviews("system", 22);
    expect(received.onPreviewTheme).toHaveBeenCalledTimes(2);
    expect(received.onPreviewEditor).toHaveBeenCalledTimes(2);
    expect(received.applyPersisted).not.toHaveBeenCalled();
    expect(received.themes).toHaveLength(3);
    expect(received.editors).toHaveLength(3);
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.settingsErrorMessage).toBeNull();

    await act(async () => harness.ctrl.saveSettings());
    expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual([
      "dark",
      null,
      "system",
      null,
    ]);
    expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
      21,
      null,
      22,
      null,
    ]);
    expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
    expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
    expect(mockHideWindow).toHaveBeenCalledTimes(2);
  });

  it("drains both old publication queues before revealing a reopened window", async () => {
    const harness = await mountController("settings-window");
    const oldThemePreview = deferred<void>();
    const oldEditorClear = deferred<void>();
    waitForPreviewDelivery.mockImplementation((event) => {
      if ("theme" in event && event.theme !== null) return oldThemePreview.promise;
      if ("editor" in event && event.editor === null) return oldEditorClear.promise;
      return Promise.resolve();
    });
    await editPreviews(harness, "dark", 21);
    expect(received.themes).toHaveLength(0);
    expect(received.editors).toHaveLength(1);
    // The host reports a hidden window while the previous rollback still awaits delivery.
    await act(async () => harness.ctrl.closeSettings());
    await showAgain();
    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(mockHideWindow).not.toHaveBeenCalled();

    await act(async () => oldThemePreview.resolve());
    expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual(["dark", null]);
    expect(received.editors).toHaveLength(1);
    expect(mockRevealWindow).toHaveBeenCalledOnce();

    await act(async () => oldEditorClear.resolve());
    expect(mockRevealWindow).toHaveBeenCalledTimes(2);
    expect(mockHideWindow).not.toHaveBeenCalled();
    expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
      21,
      null,
    ]);

    await editPreviews(harness, "system", 22);
    expectActivePreviews("system", 22);
    await act(async () => harness.ctrl.closeSettings());
    expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual([
      "dark",
      null,
      "system",
      null,
    ]);
    expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
      21,
      null,
      22,
      null,
    ]);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });

  it("retains both active previews and the same sessions when saving fails", async () => {
    const harness = await mountController("settings-window");
    await editPreviews(harness, "dark", 21);
    vi.mocked(saveAppSettings).mockRejectedValueOnce(new Error("write rejected"));
    await act(async () => harness.ctrl.saveSettings());
    expect(harness.ctrl.settingsErrorMessage).toBe("write rejected");
    expect(harness.ctrl.isSavingSettings).toBe(false);
    expect(mockHideWindow).not.toHaveBeenCalled();
    expect(received.themes).toHaveLength(1);
    expect(received.editors).toHaveLength(1);
    expectActivePreviews("dark", 21);

    await editPreviews(harness, "system", 22);
    expectActivePreviews("system", 22);
    await act(async () => harness.ctrl.saveSettings());
    expect(received.themes.map(({ theme }) => theme?.mode ?? null)).toEqual([
      "dark",
      "system",
      null,
    ]);
    expect(received.editors.map(({ editor }) => editor?.wysiwygFontSize ?? null)).toEqual([
      21,
      22,
      null,
    ]);
    expect(new Set(received.themes.map(({ sessionId }) => sessionId)).size).toBe(1);
    expect(new Set(received.editors.map(({ sessionId }) => sessionId)).size).toBe(1);
    expect(received.onPreviewTheme).toHaveBeenLastCalledWith(null);
    expect(received.onPreviewEditor).toHaveBeenLastCalledWith(null);
    expect(mockHideWindow).toHaveBeenCalledOnce();
  });
});

describe("settings save lifetime", () => {
  it("keeps a font-only save after cancellation, reuse and a matching stale reply", async () => {
    const harness = await mountController("settings-window");
    const old = startCheck(harness);
    await act(async () => harness.ctrl.closeSettings());
    expect(savedPayloads).toHaveLength(0);
    await showAgain();
    act(() => harness.ctrl.setEditorSettingsDraft((draft) => ({ ...draft, wysiwygFontSize: 21 })));
    await act(async () => harness.ctrl.saveSettings());
    expect(pluginStatus).toHaveBeenCalledOnce();
    expect(savedPayloads).toHaveLength(1);
    await act(async () => {
      old.resolve(free);
      await old.done;
    });
    expect(savedPayloads).toHaveLength(1);
    expect(mockHideWindow).toHaveBeenCalledTimes(2);
    await showAgain();
    expect(harness.ctrl.editorSettingsDraft.wysiwygFontSize).toBe(21);
    expect(harness.ctrl.shortcutDrafts[graph]).toMatch(/Enter$/);
  });

  it.each(["native close", "reuse"])("drops late success after %s", async (event) => {
    const harness = await mountController("settings-window");
    const old = startCheck(harness);
    await act(async () => harness.ctrl.hideSettingsWindowAfterRollback());
    if (event === "reuse") await showAgain();
    await act(async () => {
      old.resolve(free);
      await old.done;
    });
    expect(savedPayloads).toHaveLength(0);
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(mockRevealWindow).toHaveBeenCalledTimes(event === "reuse" ? 2 : 1);
    expect(harness.ctrl.isSavingSettings).toBe(false);
  });

  it("drops a matching reply after unmount", async () => {
    const harness = await mountController("settings-window");
    const old = startCheck(harness);
    act(() => root.unmount());
    root = createRoot(container);
    old.resolve(free);
    await old.done;
    expect(savedPayloads).toHaveLength(0);
    expect(mockHideWindow).not.toHaveBeenCalled();
  });

  it.each(["free", "conflict", "failure", "timeout"])(
    "ignores stale %s and leaves a newer attempt pending until its own reply",
    async (response) => {
      const harness = await mountController("settings-window");
      const old = startCheck(harness);
      const current = startCheck(harness);
      await act(async () => {
        if (response === "failure" || response === "timeout") old.reject(new Error(response));
        else old.resolve(response === "free" ? free : conflict);
        await old.done;
      });
      expect(savedPayloads).toHaveLength(0);
      expect(mockHideWindow).not.toHaveBeenCalled();
      expect(harness.ctrl.settingsErrorMessage).toBeNull();
      expect(harness.ctrl.isSavingSettings).toBe(true);
      await act(async () => {
        current.resolve(free);
        await current.done;
      });
      expect(savedPayloads).toHaveLength(1);
      expect(savedPayloads[0].shortcuts).toContainEqual(
        expect.objectContaining({ id: graph, key: "Mod-Shift-Y" }),
      );
      expect(mockHideWindow).toHaveBeenCalledOnce();
      expect(harness.ctrl.isSavingSettings).toBe(false);
    },
  );

  it.each(["resolve", "reject"])(
    "does not close a reused window or report a stale persistence result (%s)",
    async (outcome) => {
      const harness = await mountController("settings-window");
      const write = deferred<AppSettings>();
      const started = vi.fn(() => write.promise);
      vi.mocked(saveAppSettings).mockImplementationOnce(started);
      let done!: Promise<void>;
      await act(async () => {
        done = harness.ctrl.saveSettings();
      });
      expect(started).toHaveBeenCalledOnce();
      await act(async () => harness.ctrl.closeSettings());
      await showAgain();
      const current = startCheck(harness);
      await act(async () => {
        if (outcome === "reject") write.reject(new Error("stale write"));
        else write.resolve(createDefaultSettings());
        await done;
      });
      expect(mockHideWindow).toHaveBeenCalledOnce();
      expect(harness.ctrl.settingsErrorMessage).toBeNull();
      expect(harness.ctrl.isSavingSettings).toBe(true);
      await act(async () => {
        current.resolve(conflict);
        await current.done;
      });
      expect(harness.ctrl.settingsErrorMessage).toContain("example.draw");
    },
  );

  it("ignores a late window-close fallback toast after reuse", async () => {
    const harness = await mountController("settings-window");
    const hide = deferred<boolean>();
    mockHideWindow.mockReturnValueOnce(hide.promise);
    let done!: Promise<void>;
    await act(async () => {
      done = harness.ctrl.saveSettings();
    });
    expect(mockHideWindow).toHaveBeenCalledOnce();
    await showAgain();
    await act(async () => {
      hide.resolve(false);
      await done;
    });
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("drops a cancelled check during a slow reopen and ignores superseded reads", async () => {
    const harness = await mountController("settings-window");
    const old = startCheck(harness);
    await act(async () => harness.ctrl.closeSettings());
    const read = deferred<AppSettings>();
    vi.mocked(loadAppSettings).mockReturnValueOnce(read.promise);
    await showAgain();
    await act(async () => {
      old.resolve(free);
      await old.done;
    });
    expect(savedPayloads).toHaveLength(0);
    expect(mockHideWindow).toHaveBeenCalledOnce();
    await showAgain();
    act(() => harness.ctrl.setAssetsDirectoryDraft("latest"));
    await act(async () => read.resolve(createDefaultSettings()));
    expect(harness.ctrl.assetsDirectoryDraft).toBe("latest");
  });

  it("keeps a newer validation error even when a cancelled check fails", async () => {
    const harness = await mountController("settings-window");
    const old = startCheck(harness);
    await act(async () => harness.ctrl.closeSettings());
    await showAgain();
    act(() => harness.ctrl.setAssetsDirectoryDraft("/outside"));
    await act(async () => harness.ctrl.saveSettings());
    const error = harness.ctrl.settingsErrorMessage;
    expect(error).not.toBeNull();
    await act(async () => {
      old.reject(new Error("unavailable"));
      await old.done;
    });
    expect(harness.ctrl.settingsErrorMessage).toBe(error);
    expect(savedPayloads).toHaveLength(0);
  });
});

describe("useSettingsController hot-reuse lifecycle", () => {
  it("checks a remote plugin owner before saving a changed shortcut, not unrelated preferences", async () => {
    const harness = await mountController("settings-window");
    const id = "editor.editGraphicalCodeBlock";
    pluginStatus.mockResolvedValue({
      occupiedKeys: [{ id: "author.draw.command", key: "Shift-Mod-y" }],
    });
    act(() => harness.ctrl.captureShortcutDraft(id, "Mod-Shift-Y"));
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toHaveLength(0);
    expect(harness.ctrl.settingsErrorMessage).toContain("author.draw.command");
    pluginStatus.mockRejectedValue(new Error("unavailable"));
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads).toHaveLength(0);
    act(() => {
      harness.ctrl.resetShortcutDraft(id);
      harness.ctrl.setAssetsDirectoryDraft("pictures");
    });
    await act(async () => harness.ctrl.saveSettings());
    expect(savedPayloads[0]?.assetsDirectory).toBe("pictures");
    expect(pluginStatus).toHaveBeenCalledTimes(2);
  });

  it("rolls back preview, hides window, syncs latest disk drafts on re-show, and hides on save", async () => {
    const harness = await mountController("settings-window");

    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(mockSyncNativeWindowTheme).toHaveBeenCalledWith("light");
    expect(document.documentElement.dataset.themeScheme).toBe("light");
    // 冷建首次 reveal 时主题 CSS 已经完全应用
    expect(revealedThemeSchemes).toEqual(["light"]);

    // 1. 修改草稿并触发校验错误（尚未保存）
    await act(async () => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
      harness.ctrl.setAssetsDirectoryDraft("/absolute/outside");
    });

    expect(harness.ctrl.themeDraft.mode).toBe("dark");
    expect(document.documentElement.dataset.themeScheme).toBe("dark");
    expect(mockSyncNativeWindowTheme).toHaveBeenLastCalledWith("dark");
    expect(received.themes.at(-1)?.theme?.mode).toBe("dark");

    await act(async () => {
      await harness.ctrl.saveSettings();
    });
    expect(harness.ctrl.settingsErrorMessage).not.toBeNull();
    expect(mockHideWindow).not.toHaveBeenCalled();

    // 2. 取消关闭：回滚预览、隐藏窗口，且不得在隐藏后重新广播预览
    const publishCountBeforeCancel = received.themes.length;
    await act(async () => {
      harness.ctrl.closeSettings();
      await Promise.resolve();
    });

    expect(savedPayloads).toHaveLength(0);
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(received.themes).toHaveLength(publishCountBeforeCancel + 1);
    expect(received.themes.at(-1)?.theme).toBeNull();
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

    const publishCountBeforeReshow = received.themes.length;
    await act(async () => {
      for (const listener of shownListeners) {
        listener();
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // 热复用不再由原生先行 show：读盘 → 重算草稿 → 应用主题 CSS → 再次 reveal，
    // 且 reveal 发生的那一刻文档主题已是新版（炭焙），不会先暴露一帧旧主题。
    expect(mockRevealWindow).toHaveBeenCalledTimes(2);
    expect(revealedThemeSchemes).toEqual(["light", "dark"]);
    expect(document.documentElement.dataset.themeScheme).toBe("dark");
    expect(received.themes).toHaveLength(publishCountBeforeReshow);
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
    expect(received.themes.at(-1)?.theme).toBeNull();
    expect(mockHideWindow).toHaveBeenCalledTimes(2);
  });

  it("rolls back native window close request by hiding after restoring preview", async () => {
    const harness = await mountController("settings-window");

    await act(async () => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
    });
    expect(received.themes.at(-1)?.theme?.mode).toBe("dark");

    await act(async () => {
      await harness.ctrl.hideSettingsWindowAfterRollback();
    });

    expect(received.themes.at(-1)?.theme).toBeNull();
    expect(mockHideWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.themeDraft.mode).toBe("light");
  });

  it("keeps the window reveal once per show request instead of on every theme edit", async () => {
    const harness = await mountController("settings-window");
    expect(mockRevealWindow).toHaveBeenCalledOnce();

    // 首次 reveal 之后的草稿编辑只重写主题 CSS，不应重复 show（否则每次调色都会抖一下窗口）。
    act(() => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
    });
    act(() => {
      harness.ctrl.setThemeDraft((prev) => ({ ...prev, mode: "system" }));
    });

    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.themeDraft.mode).toBe("system");

    // 重复通知保留活动草稿；实际隐藏并热复用后才重新 reveal。
    await showAgain();
    expect(mockRevealWindow).toHaveBeenCalledOnce();
    expect(harness.ctrl.themeDraft.mode).toBe("system");
    await act(async () => harness.ctrl.closeSettings());
    await act(async () => {
      for (const listener of shownListeners) {
        listener();
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockRevealWindow).toHaveBeenCalledTimes(2);
  });

  it("reports a reveal failure instead of silently staying hidden", async () => {
    mockRevealWindow.mockImplementationOnce(async () => {
      throw new Error("reveal denied");
    });

    const harness = await mountController("settings-window");
    await act(async () => {
      await Promise.resolve();
    });

    expect(harness.ctrl.settingsErrorMessage).not.toBeNull();
  });
});
