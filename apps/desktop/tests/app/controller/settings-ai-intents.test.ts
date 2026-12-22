// @vitest-environment jsdom
/**
 * @file settings-ai-intents.test.ts
 * @description 设置控制器：本地运行时按需自动下载、jobId 归属/取消联动、保存时后台目的地切换确认。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GOOGLE_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  STANDARD_LOCAL_MODEL_ID,
} from "@md-editor/ai";
import type * as LocalAiRuntimeModule from "../../../src/app/ai/local-ai-runtime";
import type * as LocalAiModelModule from "../../../src/app/ai/local-ai-model";
import type * as AppSettingsModule from "../../../src/app/settings/app-settings";
import type { LocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";
import type { LocalAiModelCommandStatus } from "../../../src/app/ai/local-ai-model";
import type { AppSettings } from "../../../src/app/settings/app-settings";

const runtimeMocks = vi.hoisted(() => ({
  readStatus: vi.fn(),
  checkUpdate: vi.fn(),
  download: vi.fn(),
  cancelDownload: vi.fn(),
  deleteRuntime: vi.fn(),
  listenProgress: vi.fn(() => () => {}),
  showToast: vi.fn(),
}));

const modelMocks = vi.hoisted(() => ({
  deleteModel: vi.fn(),
  readAll: vi.fn(),
}));
const styleMocks = vi.hoisted(() => ({
  loadStyleProfile: vi.fn(),
  clearStyleProfile: vi.fn(),
  clearPendingEditFeedback: vi.fn(),
  setProfile: vi.fn(),
}));

const savedPayloads = vi.hoisted(() => [] as AppSettings[]);
const loadedRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const settingsChangedListenerRef = vi.hoisted(() => ({
  current: null as ((next: AppSettings) => void) | null,
}));
const mockHideWindow = vi.hoisted(() => vi.fn(async () => true));
const mockRevealWindow = vi.hoisted(() => vi.fn(async () => true));
const mockCloseEmbedded = vi.hoisted(() => vi.fn());
const operationSoundPreviewMock = vi.hoisted(() => vi.fn());
const activationHapticPreviewMock = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn() }));

vi.mock("../../../src/app/ai/local-ai-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof LocalAiRuntimeModule>();
  return {
    ...actual,
    readLocalAiRuntimeStatus: runtimeMocks.readStatus,
    checkLocalAiRuntimeUpdate: runtimeMocks.checkUpdate,
    downloadLocalAiRuntime: runtimeMocks.download,
    cancelLocalAiRuntimeDownload: runtimeMocks.cancelDownload,
    deleteLocalAiRuntime: runtimeMocks.deleteRuntime,
    listenToLocalAiRuntimeProgress: runtimeMocks.listenProgress,
  };
});

vi.mock("../../../src/app/ai/local-ai-model", async (importOriginal) => {
  const actual = await importOriginal<typeof LocalAiModelModule>();
  return {
    ...actual,
    cancelLocalAiModelDownload: vi.fn(),
    checkLocalAiModelsRemoteUpdate: vi.fn(async () => []),
    deleteLocalAiModel: modelMocks.deleteModel,
    downloadLocalAiModel: vi.fn(),
    listenToLocalAiModelProgress: vi.fn(() => () => {}),
    readAllLocalAiModelsStatus: modelMocks.readAll,
    readSystemSpecs: vi.fn(async () => null),
  };
});

vi.mock("../../../src/app/ai/style-learning/style-learning-host", () => ({
  loadStyleProfile: styleMocks.loadStyleProfile,
  clearStyleProfile: styleMocks.clearStyleProfile,
}));
vi.mock("../../../src/app/ai/style-learning/edit-feedback-buffer", () => ({
  clearPendingEditFeedback: styleMocks.clearPendingEditFeedback,
}));
vi.mock("../../../src/app/ai/style-learning/style-learning-store", () => ({
  useStyleLearningStore: { getState: () => ({ setProfile: styleMocks.setProfile }) },
}));

vi.mock("../../../src/desktop/settings-window", () => ({
  hideCurrentSettingsWindow: mockHideWindow,
  revealCurrentSettingsWindow: mockRevealWindow,
  syncNativeWindowTheme: vi.fn(async () => undefined),
  listenToSettingsWindowShown: vi.fn(() => () => {}),
}));

vi.mock("../../../src/app/updates/update-bridge", () => ({ sendUpdateCommand: vi.fn() }));

vi.mock("../../../src/app/settings/operation-sound-preview", () => ({
  publishOperationSoundPreview: operationSoundPreviewMock,
}));

vi.mock("../../../src/app/settings/activation-haptic-preview", () => ({
  publishActivationHapticPreview: activationHapticPreviewMock,
}));

vi.mock("../../../src/app/settings/app-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    createAppThemePreviewSession: () => ({ sessionId: "t", publish: vi.fn(async () => {}) }),
    createAppEditorPreviewSession: () => ({ sessionId: "e", publish: vi.fn(async () => {}) }),
    loadAppSettings: vi.fn(async () => structuredClone(loadedRef.current!)),
    listenToAppSettingsChanged: vi.fn((handler: (next: AppSettings) => void) => {
      settingsChangedListenerRef.current = handler;
      return () => {
        settingsChangedListenerRef.current = null;
      };
    }),
    publishAppLanguagePreview: vi.fn(async () => undefined),
    saveAppSettings: vi.fn(async (next: AppSettings) => {
      savedPayloads.push(next);
      loadedRef.current = structuredClone(next);
      settingsChangedListenerRef.current?.(structuredClone(next));
      return next;
    }),
  };
});

vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: loadedRef.current!,
    hasLoadedSettings: true,
    updateStatus: { currentVersion: "0.30.0", state: "idle" },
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
let latest!: ReturnType<typeof useSettingsController>;

function runtimeStatus(patch: Partial<LocalAiRuntimeStatus>): LocalAiRuntimeStatus {
  return {
    platform: "macos-aarch64",
    status: "not-installed",
    installedVersion: null,
    latestVersion: "llama-b9789-r1",
    hasUpdate: false,
    archiveSizeBytes: 2048,
    downloadedBytes: 0,
    installedSizeBytes: 0,
    cliContractVersion: 1,
    errorCode: null,
    errorMessage: null,
    ...patch,
  };
}

function modelStatus(
  modelId: string,
  status: "available" | "not-downloaded",
): LocalAiModelCommandStatus {
  return {
    modelId,
    displayName: modelId,
    description: "",
    tier: "standard",
    isRecommended: false,
    isAvailableTier: true,
    version: status === "available" ? "v1.0.0" : null,
    latestVersion: null,
    hasUpdate: false,
    status,
    downloadedBytes: status === "available" ? 2048 : 0,
    totalBytes: status === "available" ? 2048 : 0,
    error: null,
    path: status === "available" ? `/tmp/${modelId}.gguf` : null,
    enabled: false,
  };
}

function baseSettings(): AppSettings {
  const defaults = createDefaultSettings();
  return {
    ...defaults,
    ai: {
      ...DEFAULT_AI_SETTINGS,
      provider: "openai",
      endpoints: {
        openai: {
          baseUrl: DEFAULT_OPENAI_BASE_URL,
          model: "gpt-4.1-mini",
          apiKey: "sk-test",
        },
        anthropic: {
          baseUrl: DEFAULT_ANTHROPIC_BASE_URL,
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant",
        },
        google: {
          baseUrl: DEFAULT_GOOGLE_BASE_URL,
          model: "gemini-2.5-flash",
          apiKey: "AIza",
        },
      },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "not-downloaded",
      },
      features: { ...DEFAULT_AI_SETTINGS.features, backgroundProcessing: false },
    },
  };
}

function renderController(surface: "main" | "settings-window" = "settings-window") {
  function Probe() {
    latest = useSettingsController({ showToast: runtimeMocks.showToast, surface });
    return null;
  }
  act(() => root.render(createElement(Probe)));
}

async function waitForRuntimeRead() {
  await act(async () => {
    await import("../../../src/app/ai/local-ai-runtime-controller");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (runtimeMocks.readStatus.mock.calls.length > 0) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error("runtime read did not start");
}

async function flushMicrotasks(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

beforeEach(async () => {
  await changeLanguage("zh");
  runtimeMocks.readStatus.mockReset();
  runtimeMocks.checkUpdate.mockReset();
  runtimeMocks.download.mockReset();
  runtimeMocks.cancelDownload.mockReset();
  runtimeMocks.deleteRuntime.mockReset();
  runtimeMocks.showToast.mockClear();
  savedPayloads.length = 0;
  mockHideWindow.mockClear();
  mockRevealWindow.mockClear();
  mockCloseEmbedded.mockClear();
  operationSoundPreviewMock.mockClear();
  activationHapticPreviewMock.mockClear();

  runtimeMocks.readStatus.mockResolvedValue(runtimeStatus({}));
  runtimeMocks.download.mockResolvedValue(
    runtimeStatus({ status: "installed", installedVersion: "llama-b9789-r1" }),
  );
  runtimeMocks.cancelDownload.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
  runtimeMocks.checkUpdate.mockResolvedValue(runtimeStatus({}));
  runtimeMocks.deleteRuntime.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
  modelMocks.deleteModel.mockReset();
  modelMocks.deleteModel.mockImplementation(async (modelId: string) =>
    modelStatus(modelId, "not-downloaded"),
  );
  modelMocks.readAll.mockReset();
  modelMocks.readAll.mockResolvedValue([]);
  styleMocks.loadStyleProfile.mockReset();
  styleMocks.loadStyleProfile.mockResolvedValue(null);
  styleMocks.clearStyleProfile.mockReset();
  styleMocks.clearStyleProfile.mockResolvedValue(undefined);
  styleMocks.clearPendingEditFeedback.mockReset();
  styleMocks.setProfile.mockReset();

  loadedRef.current = baseSettings();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flushRuntimeReady() {
  await waitForRuntimeRead();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (latest.localAiRuntimeStatus) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error("runtime status did not resolve");
}

async function waitForModelStatus(modelId = STANDARD_LOCAL_MODEL_ID) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (latest.allModelStatuses[modelId]) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  throw new Error("model status did not resolve");
}

describe("settings local runtime auto-download intent", () => {
  it("never auto-downloads while loading settings that already have local AI enabled", async () => {
    loadedRef.current = {
      ...baseSettings(),
      ai: {
        ...baseSettings().ai,
        localModel: {
          ...baseSettings().ai.localModel,
          enabled: true,
          status: "not-downloaded",
        },
      },
    };
    renderController();
    await flushRuntimeReady();
    await flushMicrotasks();
    expect(runtimeMocks.download).not.toHaveBeenCalled();
    expect(latest.draftRuntimeJobId).toBeNull();
  });

  it("creates a unique job and auto-downloads when local AI is toggled on", async () => {
    runtimeMocks.download.mockReturnValue(new Promise(() => {}));
    renderController();
    await flushRuntimeReady();
    expect(runtimeMocks.download).not.toHaveBeenCalled();

    act(() => latest.setLocalAiEnabled(true));
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));
    expect(latest.draftRuntimeJobId).toBeTruthy();
    expect(latest.isRuntimeAutoDownloading).toBe(true);
  });

  it("waits for the first runtime status read before starting auto-download", async () => {
    let resolveRead!: (status: LocalAiRuntimeStatus) => void;
    runtimeMocks.readStatus.mockReturnValueOnce(
      new Promise<LocalAiRuntimeStatus>((resolve) => {
        resolveRead = resolve;
      }),
    );
    renderController();
    await waitForRuntimeRead();
    expect(latest.localAiRuntimeStatus).toBeNull();

    act(() => latest.setLocalAiEnabled(true));
    await flushMicrotasks();
    expect(runtimeMocks.download).not.toHaveBeenCalled();
    expect(latest.draftRuntimeJobId).toBeTruthy();

    await act(async () => {
      resolveRead(runtimeStatus({ status: "not-installed" }));
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));
  });

  it("does not auto-download if local AI is turned off before status arrives", async () => {
    let resolveRead!: (status: LocalAiRuntimeStatus) => void;
    runtimeMocks.readStatus.mockReturnValueOnce(
      new Promise<LocalAiRuntimeStatus>((resolve) => {
        resolveRead = resolve;
      }),
    );
    renderController();
    await waitForRuntimeRead();
    act(() => latest.setLocalAiEnabled(true));
    act(() => latest.setLocalAiEnabled(false));
    await act(async () => {
      resolveRead(runtimeStatus({ status: "not-installed" }));
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(runtimeMocks.download).not.toHaveBeenCalled();
    expect(latest.draftRuntimeJobId).toBeNull();
  });

  it("records manual inline cancellation for the session and suppresses auto retrigger", async () => {
    runtimeMocks.download.mockReturnValue(new Promise(() => {}));
    renderController();
    await flushRuntimeReady();
    act(() => latest.setLocalAiEnabled(true));
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));

    await act(async () => {
      await latest.cancelLocalRuntimeDownload();
    });
    expect(runtimeMocks.cancelDownload).toHaveBeenCalledTimes(1);
    expect(latest.draftRuntimeJobId).toBeNull();

    act(() => latest.setLocalAiEnabled(false));
    act(() => latest.setLocalAiEnabled(true));
    await flushMicrotasks();
    expect(runtimeMocks.download).toHaveBeenCalledTimes(1);
    expect(latest.draftRuntimeJobId).toBeTruthy();
  });

  it("cancels a draft-owned download when local AI is turned off mid-download", async () => {
    runtimeMocks.download.mockReturnValue(new Promise(() => {}));
    renderController();
    await flushRuntimeReady();
    act(() => latest.setLocalAiEnabled(true));
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));
    await flushMicrotasks();
    expect(latest.localAiRuntimeStatus?.status).toBe("downloading");

    act(() => latest.setLocalAiEnabled(false));
    await vi.waitFor(() => expect(runtimeMocks.cancelDownload).toHaveBeenCalledTimes(1));
    expect(latest.draftRuntimeJobId).toBeNull();
  });

  it("cancels a draft-owned download when closing/cancelling the settings surface", async () => {
    runtimeMocks.download.mockReturnValue(new Promise(() => {}));
    renderController();
    await flushRuntimeReady();
    act(() => latest.setLocalAiEnabled(true));
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    await act(async () => {
      await latest.hideSettingsWindowAfterRollback();
    });
    expect(runtimeMocks.cancelDownload).toHaveBeenCalledTimes(1);
    expect(latest.draftRuntimeJobId).toBeNull();
  });

  it("releases draft ownership on save so an in-flight download continues", async () => {
    runtimeMocks.download.mockReturnValue(new Promise(() => {}));
    renderController();
    await flushRuntimeReady();
    act(() => latest.setLocalAiEnabled(true));
    await vi.waitFor(() => expect(runtimeMocks.download).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    await act(async () => {
      await latest.saveSettings();
    });
    expect(runtimeMocks.cancelDownload).not.toHaveBeenCalled();
    expect(latest.draftRuntimeJobId).toBeNull();
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.ai.localModel.enabled).toBe(true);
  });
});

describe("background destination change confirmation on save", () => {
  function localOnlySettings(backgroundProcessing: boolean): AppSettings {
    const base = baseSettings();
    return {
      ...base,
      ai: {
        ...base.ai,
        cloudEnabled: false,
        features: { ...base.ai.features, backgroundProcessing },
        localModel: {
          ...base.ai.localModel,
          enabled: true,
          status: "available",
          version: "v1.0.0",
        },
      },
    };
  }

  it("asks before saving when cloud first takes over background work and pause option disables it", async () => {
    loadedRef.current = localOnlySettings(true);
    renderController("main");
    await flushRuntimeReady();

    act(() => {
      latest.setAiSettingsDraft({ ...latest.aiSettingsDraft, cloudEnabled: true, enabled: true });
    });
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = latest.saveSettings();
      await Promise.resolve();
    });
    expect(latest.pendingConfirmation?.title).toBe("确认切换后台请求至云端？");
    expect(latest.pendingConfirmation?.description).toContain("https://api.openai.com");
    expect(savedPayloads).toHaveLength(0);

    await act(async () => {
      latest.resolvePendingConfirmation("secondary");
      await savePromise;
    });
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.ai.cloudEnabled).toBe(true);
    expect(savedPayloads[0]?.ai.features.backgroundProcessing).toBe(false);
  });

  it("saves with background processing enabled when the user allows cloud takeover", async () => {
    loadedRef.current = localOnlySettings(true);
    renderController("main");
    await flushRuntimeReady();
    act(() => {
      latest.setAiSettingsDraft({ ...latest.aiSettingsDraft, cloudEnabled: true, enabled: true });
    });
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = latest.saveSettings();
      await Promise.resolve();
    });
    await act(async () => {
      latest.resolvePendingConfirmation("confirm");
      await savePromise;
    });
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.ai.features.backgroundProcessing).toBe(true);
  });

  it("stops saving when the user cancels the destination change dialog", async () => {
    loadedRef.current = localOnlySettings(true);
    renderController("main");
    await flushRuntimeReady();
    act(() => {
      latest.setAiSettingsDraft({ ...latest.aiSettingsDraft, cloudEnabled: true, enabled: true });
    });
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = latest.saveSettings();
      await Promise.resolve();
    });
    await act(async () => {
      latest.resolvePendingConfirmation("cancel");
      await savePromise;
    });
    expect(savedPayloads).toHaveLength(0);
    expect(latest.isSavingSettings).toBe(false);
  });

  it("does not prompt when background processing was not previously authorized", async () => {
    loadedRef.current = localOnlySettings(false);
    renderController("main");
    await flushRuntimeReady();
    act(() => {
      latest.setAiSettingsDraft({ ...latest.aiSettingsDraft, cloudEnabled: true, enabled: true });
    });
    await act(async () => {
      await latest.saveSettings();
    });
    expect(latest.pendingConfirmation).toBeNull();
    expect(savedPayloads).toHaveLength(1);
  });

  async function openPendingSave(surface: "main" | "settings-window" = "main") {
    loadedRef.current = localOnlySettings(true);
    renderController(surface);
    await flushRuntimeReady();
    act(() => {
      latest.setAiSettingsDraft({ ...latest.aiSettingsDraft, cloudEnabled: true, enabled: true });
    });
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = latest.saveSettings();
      await Promise.resolve();
    });
    expect(latest.pendingConfirmation?.title).toBe("确认切换后台请求至云端？");
    return { savePromise };
  }

  it("cancels a pending save confirmation before hiding the settings window", async () => {
    const { savePromise } = await openPendingSave("settings-window");
    await act(async () => {
      await latest.hideSettingsWindowAfterRollback();
    });
    await act(async () => {
      await savePromise;
    });
    expect(latest.pendingConfirmation).toBeNull();
    expect(latest.isSavingSettings).toBe(false);
    expect(savedPayloads).toHaveLength(0);
  });

  it("cancels a pending save confirmation when closeSettings is called in the embedded surface", async () => {
    const { savePromise } = await openPendingSave("main");
    await act(async () => {
      latest.closeSettings();
      await Promise.resolve();
    });
    await act(async () => {
      await savePromise;
    });
    expect(latest.pendingConfirmation).toBeNull();
    expect(latest.isSavingSettings).toBe(false);
    expect(mockCloseEmbedded).toHaveBeenCalledTimes(1);
    expect(savedPayloads).toHaveLength(0);
  });

  it("cancels a pending save confirmation on component unmount so the stale save promise never writes", async () => {
    const { savePromise } = await openPendingSave("main");
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      await savePromise;
    });
    expect(savedPayloads).toHaveLength(0);
  });
});

describe("local AI data cleanup persistence and hydration", () => {
  it("persists a minimal local-model patch on cleanup and keeps it after cancel without saving other drafts", async () => {
    const initial = baseSettings();
    const savedLocal = {
      ...initial.ai.localModel,
      enabled: true,
      status: "available" as const,
      version: "v1.0.0",
      downloadedBytes: 2048,
      totalBytes: 2048,
    };
    loadedRef.current = {
      ...initial,
      ai: { ...initial.ai, localModel: savedLocal },
    };
    runtimeMocks.readStatus.mockResolvedValue(
      runtimeStatus({ status: "installed", installedVersion: "r1", installedSizeBytes: 1000 }),
    );
    modelMocks.readAll.mockResolvedValue([modelStatus(STANDARD_LOCAL_MODEL_ID, "available")]);

    renderController("main");
    await flushRuntimeReady();
    await waitForModelStatus();

    // 用户修改了未保存的主题草稿：清理落盘时绝不能把它一起写进去。
    act(() => {
      latest.setThemeDraft((prev) => ({ ...prev, mode: "dark" }));
      latest.setLocalAiEnabled(false);
    });
    expect(latest.localDataSummary.hasData).toBe(true);

    await act(async () => {
      await latest.clearLocalData();
    });
    expect(savedPayloads).toHaveLength(1);
    const patch = savedPayloads[0]!;
    expect(patch.theme).toEqual(initial.theme);
    expect(patch.editor).toEqual(initial.editor);
    expect(patch.assetsDirectory).toBe(initial.assetsDirectory);
    expect(patch.ai.localModel).toMatchObject({
      enabled: false,
      status: "not-downloaded",
      version: null,
      downloadedBytes: 0,
      totalBytes: 0,
      hasUpdate: false,
    });
    expect(patch.ai.enabled).toBe(patch.ai.cloudEnabled);
    // 清理触发的持久化广播不得把其他未保存草稿（主题）重置为基线。
    expect(latest.themeDraft.mode).toBe("dark");

    // 不保存直接取消/关闭：回滚使用已持久化的清理后基线，而不是旧草稿。
    await act(async () => {
      latest.closeSettings();
      await Promise.resolve();
    });
    expect(savedPayloads).toHaveLength(1);
    expect(latest.aiSettingsDraft.localModel.enabled).toBe(false);
    expect(latest.aiSettingsDraft.localModel.status).toBe("not-downloaded");
    expect(latest.themeDraft.mode).toBe(initial.theme.mode);

    // 重开设置窗口（重新挂载）后草稿与磁盘状态保持一致。
    runtimeMocks.readStatus.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
    modelMocks.readAll.mockResolvedValue([modelStatus(STANDARD_LOCAL_MODEL_ID, "not-downloaded")]);
    styleMocks.loadStyleProfile.mockResolvedValue(null);
    act(() => root.unmount());
    root = createRoot(container);
    renderController("main");
    await flushRuntimeReady();
    await waitForModelStatus();
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.aiSettingsDraft.localModel.enabled).toBe(false);
    expect(latest.aiSettingsDraft.localModel.status).toBe("not-downloaded");
    expect(latest.allModelStatuses[STANDARD_LOCAL_MODEL_ID]?.status).toBe("not-downloaded");
    expect(latest.localDataSummary.hasData).toBe(false);
  });

  it("reports cleanup failure, refreshes real state and persists nothing when runtime deletion fails", async () => {
    const initial = baseSettings();
    loadedRef.current = {
      ...initial,
      ai: {
        ...initial.ai,
        localModel: {
          ...initial.ai.localModel,
          enabled: true,
          status: "available",
          version: "v1.0.0",
        },
      },
    };
    runtimeMocks.readStatus.mockResolvedValue(
      runtimeStatus({ status: "installed", installedVersion: "r1", installedSizeBytes: 1000 }),
    );
    runtimeMocks.deleteRuntime.mockRejectedValueOnce(
      Object.assign(new Error("删除运行时失败"), { code: "local-ai-runtime-corrupt" }),
    );
    modelMocks.readAll.mockResolvedValue([modelStatus(STANDARD_LOCAL_MODEL_ID, "available")]);

    renderController("main");
    await flushRuntimeReady();
    await waitForModelStatus();
    act(() => {
      latest.setLocalAiEnabled(false);
    });
    await act(async () => {
      await latest.clearLocalData();
    });

    expect(savedPayloads).toHaveLength(0);
    expect(runtimeMocks.showToast).toHaveBeenCalledWith("删除运行时失败");
    expect(runtimeMocks.showToast).not.toHaveBeenCalledWith("已清理本地 AI 数据");
    expect(modelMocks.deleteModel).not.toHaveBeenCalled();
    // 首次清理前读取 + 失败后真实状态回刷。
    expect(runtimeMocks.readStatus.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(modelMocks.readAll.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(latest.settingsErrorMessage).toBe("删除运行时失败");
  });

  it("reconciles a stale available draft with the disk model status read back on open", async () => {
    const initial = baseSettings();
    loadedRef.current = {
      ...initial,
      ai: {
        ...initial.ai,
        localModel: {
          ...initial.ai.localModel,
          enabled: true,
          status: "available",
          version: "v1.0.0",
        },
      },
    };
    modelMocks.readAll.mockResolvedValue([modelStatus(STANDARD_LOCAL_MODEL_ID, "not-downloaded")]);
    renderController("main");
    await flushRuntimeReady();
    await waitForModelStatus();
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.allModelStatuses[STANDARD_LOCAL_MODEL_ID]?.status).toBe("not-downloaded");
    expect(latest.aiSettingsDraft.localModel.status).toBe("not-downloaded");
    expect(latest.aiSettingsDraft.localModel.enabled).toBe(true);
  });
});

describe("settings operation sound draft and cross-window preview", () => {
  it("publishes live preview on toggle and saves the draft value independently", async () => {
    renderController("settings-window");
    await flushRuntimeReady();
    expect(latest.operationSoundDraft).toBe(false);

    act(() => latest.setOperationSoundDraft(true));
    expect(latest.operationSoundDraft).toBe(true);
    expect(operationSoundPreviewMock).toHaveBeenLastCalledWith(true);

    await act(async () => {
      await latest.saveSettings();
    });
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.operationSoundEnabled).toBe(true);
    // AI 配置仍保持独立（未随音效开关一起开启）。
    expect(savedPayloads[0]?.ai.cloudEnabled).toBe(false);
    expect(savedPayloads[0]?.ai.localModel.enabled).toBe(false);
  });

  it("restores the persisted value across windows when settings are canceled", async () => {
    renderController("settings-window");
    await flushRuntimeReady();
    expect(latest.operationSoundDraft).toBe(false);

    act(() => latest.setOperationSoundDraft(true));
    expect(operationSoundPreviewMock).toHaveBeenLastCalledWith(true);
    operationSoundPreviewMock.mockClear();
    activationHapticPreviewMock.mockClear();

    act(() => latest.closeSettings());
    await flushMicrotasks();
    expect(operationSoundPreviewMock).toHaveBeenLastCalledWith(false);
    expect(savedPayloads).toHaveLength(0);
  });
});

describe("settings activation haptic draft and cross-window preview", () => {
  it("publishes live preview on toggle and saves the independent haptic value", async () => {
    renderController("settings-window");
    await flushRuntimeReady();
    expect(latest.activationHapticDraft).toBe(false);

    act(() => latest.setActivationHapticDraft(true));
    expect(latest.activationHapticDraft).toBe(true);
    expect(activationHapticPreviewMock).toHaveBeenLastCalledWith(true);

    await act(async () => {
      await latest.saveSettings();
    });
    expect(savedPayloads).toHaveLength(1);
    expect(savedPayloads[0]?.activationHapticEnabled).toBe(true);
    expect(savedPayloads[0]?.operationSoundEnabled).toBe(false);
    expect(savedPayloads[0]?.dictation.hapticFeedback).toBe(true);
  });

  it("restores the persisted value across windows when settings are canceled", async () => {
    renderController("settings-window");
    await flushRuntimeReady();
    act(() => latest.setActivationHapticDraft(true));
    expect(activationHapticPreviewMock).toHaveBeenLastCalledWith(true);
    activationHapticPreviewMock.mockClear();

    act(() => latest.closeSettings());
    await flushMicrotasks();
    expect(activationHapticPreviewMock).toHaveBeenLastCalledWith(false);
    expect(savedPayloads).toHaveLength(0);
  });
});
