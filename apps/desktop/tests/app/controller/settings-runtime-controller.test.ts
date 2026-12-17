// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import type * as LocalAiRuntimeModule from "../../../src/app/ai/local-ai-runtime";
import type * as AppSettingsModule from "../../../src/app/settings/app-settings";
import type { LocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";

const mocks = vi.hoisted(() => ({
  readStatus: vi.fn(),
  checkUpdate: vi.fn(),
  download: vi.fn(),
  cancelDownload: vi.fn(),
  deleteRuntime: vi.fn(),
  listenProgress: vi.fn(),
  showToast: vi.fn(),
  progressHandler: null as ((status: LocalAiRuntimeStatus) => void) | null,
}));

const loadedSettings = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("../../../src/app/ai/local-ai-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof LocalAiRuntimeModule>();
  return {
    ...actual,
    readLocalAiRuntimeStatus: mocks.readStatus,
    checkLocalAiRuntimeUpdate: mocks.checkUpdate,
    downloadLocalAiRuntime: mocks.download,
    cancelLocalAiRuntimeDownload: mocks.cancelDownload,
    deleteLocalAiRuntime: mocks.deleteRuntime,
    listenToLocalAiRuntimeProgress: mocks.listenProgress,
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
  hideCurrentSettingsWindow: vi.fn(async () => true),
  revealCurrentSettingsWindow: vi.fn(async () => true),
  syncNativeWindowTheme: vi.fn(async () => undefined),
  listenToSettingsWindowShown: vi.fn(() => () => {}),
}));

vi.mock("../../../src/app/updates/update-bridge", () => ({ sendUpdateCommand: vi.fn() }));

vi.mock("../../../src/app/settings/app-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof AppSettingsModule>();
  return {
    ...actual,
    createAppThemePreviewSession: () => ({
      sessionId: "test-theme",
      publish: vi.fn(async () => {}),
    }),
    createAppEditorPreviewSession: () => ({
      sessionId: "test-editor",
      publish: vi.fn(async () => {}),
    }),
    loadAppSettings: vi.fn(async () => structuredClone(loadedSettings.current)),
    listenToAppSettingsChanged: vi.fn(() => () => {}),
    publishAppLanguagePreview: vi.fn(async () => undefined),
    saveAppSettings: vi.fn(async () => {}),
  };
});

vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: loadedSettings.current,
    hasLoadedSettings: true,
    updateStatus: { currentVersion: "0.29.2", state: "idle" },
    isSettingsOpen: true,
    openSettings: vi.fn(),
    closeSettings: vi.fn(),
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

const runtimeStatus = (patch: Partial<LocalAiRuntimeStatus>): LocalAiRuntimeStatus => ({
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
});

let root: Root;
let container: HTMLDivElement;
let latest!: ReturnType<typeof useSettingsController>;

function renderController() {
  function Probe() {
    latest = useSettingsController({ showToast: mocks.showToast });
    return null;
  }
  act(() => root.render(createElement(Probe)));
}

// 运行时控制器通过动态 import 按需加载：先等模块转换完成，再等待初始状态读取落地。
async function flushRuntimeController() {
  await act(async () => {
    await import("../../../src/app/ai/local-ai-runtime-controller");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (mocks.readStatus.mock.calls.length > 0 && latest.localAiRuntimeStatus) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

beforeEach(async () => {
  await changeLanguage("zh");
  loadedSettings.current = createDefaultSettings();
  mocks.readStatus.mockResolvedValue(runtimeStatus({}));
  mocks.checkUpdate.mockResolvedValue(
    runtimeStatus({ status: "update-available", hasUpdate: true }),
  );
  mocks.download.mockResolvedValue(
    runtimeStatus({ status: "installed", installedVersion: "llama-b9789-r1" }),
  );
  mocks.cancelDownload.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
  mocks.deleteRuntime.mockResolvedValue(runtimeStatus({ status: "not-installed" }));
  mocks.listenProgress.mockImplementation((handler: (status: LocalAiRuntimeStatus) => void) => {
    mocks.progressHandler = handler;
    return () => {};
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  mocks.progressHandler = null;
});

describe("settings controller local runtime actions", () => {
  it("loads status, applies progress events, check/update/cancel/delete results", async () => {
    renderController();
    await flushRuntimeController();
    expect(mocks.readStatus).toHaveBeenCalledTimes(1);
    expect(latest.localAiRuntimeStatus?.status).toBe("not-installed");
    expect(latest.isCheckingRuntimeUpdate).toBe(false);

    await act(async () => {
      mocks.progressHandler?.(
        runtimeStatus({
          status: "downloading",
          downloadedBytes: 512,
          archiveSizeBytes: 2048,
        }),
      );
    });
    expect(latest.localAiRuntimeStatus?.status).toBe("downloading");
    expect(latest.localAiRuntimeStatus?.downloadedBytes).toBe(512);

    await act(async () => {
      await latest.checkLocalRuntimeUpdate();
    });
    expect(mocks.checkUpdate).toHaveBeenCalledTimes(1);
    expect(latest.localAiRuntimeStatus?.status).toBe("update-available");

    await act(async () => {
      await latest.downloadLocalRuntime();
    });
    expect(mocks.download).toHaveBeenCalledTimes(1);
    expect(latest.localAiRuntimeStatus?.status).toBe("installed");
    expect(latest.localAiRuntimeStatus?.installedVersion).toBe("llama-b9789-r1");

    await act(async () => {
      await latest.cancelLocalRuntimeDownload();
    });
    expect(mocks.cancelDownload).toHaveBeenCalledTimes(1);
    expect(latest.localAiRuntimeStatus?.status).toBe("not-installed");

    await act(async () => {
      await latest.deleteLocalRuntime();
    });
    expect(mocks.deleteRuntime).toHaveBeenCalledTimes(1);
    expect(latest.localAiRuntimeStatus?.status).toBe("not-installed");
    expect(mocks.showToast).toHaveBeenCalledWith("本地推理运行时已删除，已释放磁盘空间。");
  });

  it("projects structured runtime error codes onto card status without string matching", async () => {
    renderController();
    await flushRuntimeController();
    mocks.checkUpdate.mockRejectedValueOnce({
      code: "local-ai-runtime-corrupt",
      message: "corrupted files",
    });
    await act(async () => {
      await latest.checkLocalRuntimeUpdate();
    });
    expect(latest.localAiRuntimeStatus?.status).toBe("error");
    expect(latest.localAiRuntimeStatus?.errorCode).toBe("local-ai-runtime-corrupt");

    mocks.download.mockRejectedValueOnce({
      code: "local-ai-runtime-incompatible",
      message: "contract mismatch",
    });
    await act(async () => {
      await latest.downloadLocalRuntime();
    });
    expect(latest.localAiRuntimeStatus?.status).toBe("incompatible");
    expect(latest.localAiRuntimeStatus?.errorCode).toBe("local-ai-runtime-incompatible");
  });

  it("ignores download-cancelled rejections so cancel status stays clean", async () => {
    renderController();
    await flushRuntimeController();
    await act(async () => {
      await latest.cancelLocalRuntimeDownload();
    });
    expect(latest.localAiRuntimeStatus?.status).toBe("not-installed");
    mocks.download.mockRejectedValueOnce({
      code: "local-ai-runtime-download-cancelled",
      message: "cancelled",
    });
    await act(async () => {
      await latest.downloadLocalRuntime();
    });
    expect(latest.localAiRuntimeStatus?.status).toBe("not-installed");
    expect(latest.localAiRuntimeStatus?.errorCode).toBeNull();
  });
});
