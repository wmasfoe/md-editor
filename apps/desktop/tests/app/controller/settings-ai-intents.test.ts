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
import type * as AppSettingsModule from "../../../src/app/settings/app-settings";
import type { LocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";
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

const savedPayloads = vi.hoisted(() => [] as AppSettings[]);
const loadedRef = vi.hoisted(() => ({ current: null as AppSettings | null }));
const mockHideWindow = vi.hoisted(() => vi.fn(async () => true));
const mockRevealWindow = vi.hoisted(() => vi.fn(async () => true));
const mockCloseEmbedded = vi.hoisted(() => vi.fn());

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
  syncNativeWindowTheme: vi.fn(async () => undefined),
  listenToSettingsWindowShown: vi.fn(() => () => {}),
}));

vi.mock("../../../src/app/updates/update-bridge", () => ({ sendUpdateCommand: vi.fn() }));

vi.mock("../../../src/app/settings/app-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    createAppThemePreviewSession: () => ({ sessionId: "t", publish: vi.fn(async () => {}) }),
    createAppEditorPreviewSession: () => ({ sessionId: "e", publish: vi.fn(async () => {}) }),
    loadAppSettings: vi.fn(async () => structuredClone(loadedRef.current!)),
    listenToAppSettingsChanged: vi.fn(() => () => {}),
    publishAppLanguagePreview: vi.fn(async () => undefined),
    saveAppSettings: vi.fn(async (next: AppSettings) => {
      savedPayloads.push(next);
      loadedRef.current = structuredClone(next);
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

  runtimeMocks.readStatus.mockResolvedValue(runtimeStatus({}));
  runtimeMocks.download.mockResolvedValue(
    runtimeStatus({ status: "installed", installedVersion: "llama-b9789-r1" }),
  );
  runtimeMocks.cancelDownload.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
  runtimeMocks.checkUpdate.mockResolvedValue(runtimeStatus({}));
  runtimeMocks.deleteRuntime.mockResolvedValue(runtimeStatus({ status: "not-installed" }));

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
});
