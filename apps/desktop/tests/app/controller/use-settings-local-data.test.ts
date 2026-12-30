// @vitest-environment jsdom
/**
 * @file use-settings-local-data.test.ts
 * @description 关闭态「清理本地 AI 数据」摘要与顺序清理流程测试。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  LITE_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  type AiLocalModelSettings,
} from "@md-editor/ai";
import { buildLocalAiDataSummary } from "../../../src/app/ai/local-ai-data-summary";
import { toLocalAiRuntimeStatus } from "../../../src/app/ai/local-ai-runtime-state";
import type { LocalAiModelCommandStatus } from "../../../src/app/ai/local-ai-model";

const calls = vi.hoisted(() => [] as string[]);

const deleteModel = vi.hoisted(() =>
  vi.fn(async (modelId: string) => ({
    modelId,
    displayName: modelId,
    description: "",
    tier: "standard",
    isRecommended: true,
    isAvailableTier: true,
    version: null,
    latestVersion: null,
    hasUpdate: false,
    status: "not-downloaded",
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
    path: null,
    enabled: false,
  })),
);
const loadStyleProfile = vi.hoisted(() =>
  vi.fn(async () => {
    calls.push("loadProfile");
    return {
      version: 1,
      workspaces: [],
      global: { rules: [], roundCount: 0 },
      custom: [],
      aiSegments: {},
    };
  }),
);
const clearStyleProfile = vi.hoisted(() =>
  vi.fn(async () => {
    calls.push("clearProfile");
  }),
);
const clearPendingEditFeedback = vi.hoisted(() =>
  vi.fn(() => {
    calls.push("clearFeedback");
  }),
);
const setProfile = vi.hoisted(() =>
  vi.fn((profile: unknown) => {
    calls.push(`setProfile:${profile === null ? "null" : "value"}`);
  }),
);

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: (command: string, payload: { kind: string }) => {
    if (payload.kind === "profile") {
      if (command === "load_style_learning_document") return loadStyleProfile();
      if (command === "clear_style_learning_document") return clearStyleProfile();
    }
    throw new Error(`Unexpected command: ${command}`);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(async () => {}), listen: vi.fn() }));
vi.mock("../../../src/app/ai/local-ai-model", () => ({
  deleteLocalAiModel: deleteModel,
}));
vi.mock("../../../src/app/ai/style-learning/edit-feedback-buffer", () => ({
  clearPendingEditFeedback,
}));
vi.mock("../../../src/app/ai/style-learning/style-learning-store", () => ({
  useStyleLearningStore: { getState: () => ({ setProfile }) },
}));

import { useSettingsLocalData } from "../../../src/app/controller/useSettingsLocalData";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const modelStatus = (
  modelId: string,
  status: "available" | "not-downloaded",
): LocalAiModelCommandStatus => ({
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
});

const disabledDraft: AiLocalModelSettings = {
  ...DEFAULT_AI_SETTINGS.localModel,
  enabled: false,
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  calls.length = 0;
  deleteModel.mockClear();
  clearStyleProfile.mockClear();
  clearPendingEditFeedback.mockClear();
  setProfile.mockClear();
  loadStyleProfile.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("buildLocalAiDataSummary", () => {
  it("computes installed runtime + downloaded model bytes and profile-only flags", () => {
    const summary = buildLocalAiDataSummary({
      runtimeStatus: toLocalAiRuntimeStatus({
        status: "installed",
        installedVersion: "r1",
        installedSizeBytes: 1000,
      }),
      modelStatuses: {
        [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
      },
      draftLocalModel: disabledDraft,
      hasProfile: true,
    });
    expect(summary).toMatchObject({
      hasData: true,
      hasKnownSize: true,
      sizeBytes: 3048,
      runtimeInstalled: true,
      downloadedModelIds: [STANDARD_LOCAL_MODEL_ID],
      hasProfile: true,
    });

    const profileOnly = buildLocalAiDataSummary({
      runtimeStatus: null,
      modelStatuses: {},
      draftLocalModel: disabledDraft,
      hasProfile: true,
    });
    expect(profileOnly).toMatchObject({
      hasData: true,
      hasKnownSize: false,
      sizeBytes: 0,
      hasProfile: true,
    });
  });
});

describe("useSettingsLocalData", () => {
  function makeStatuses() {
    return {
      runtime: toLocalAiRuntimeStatus({
        status: "installed",
        installedVersion: "r1",
        installedSizeBytes: 1000,
      }),
      models: {
        [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
      },
    };
  }

  it("refreshes disk state, clears runtime/models/feedback/profile in order, then persists", async () => {
    const { runtime, models } = makeStatuses();
    const deleteRuntimeSilent = vi.fn(async () => {
      calls.push("deleteRuntime");
    });
    deleteModel.mockImplementationOnce(async (modelId: string) => {
      calls.push("deleteModel");
      return {
        modelId,
        displayName: modelId,
        description: "",
        tier: "standard",
        isRecommended: false,
        isAvailableTier: true,
        version: null,
        latestVersion: null,
        hasUpdate: false,
        status: "not-downloaded",
        downloadedBytes: 0,
        totalBytes: 0,
        error: null,
        path: null,
        enabled: false,
      };
    });
    const refreshRuntimeStatus = vi.fn(async () => {
      calls.push("refreshRuntime");
      return runtime;
    });
    const refreshModelStatuses = vi.fn(async () => {
      calls.push("refreshModels");
      return models;
    });
    const persistLocalDataCleared = vi.fn(async () => {
      calls.push("persist");
    });
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: runtime,
        allModelStatuses: models,
        draftLocalModel: disabledDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.summary).toMatchObject({ hasData: true, sizeBytes: 3048 });

    await act(async () => {
      await latest.clearLocalData();
    });
    expect(calls).toEqual([
      "loadProfile",
      "refreshRuntime",
      "refreshModels",
      "deleteRuntime",
      "deleteModel",
      "clearFeedback",
      "clearProfile",
      "setProfile:null",
      "persist",
    ]);
    expect(persistLocalDataCleared).toHaveBeenCalledTimes(1);
    expect(applyLocalModelStatus).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: STANDARD_LOCAL_MODEL_ID, status: "not-downloaded" }),
    );
    expect(setProfile).toHaveBeenCalledWith(null);
    expect(latest.summary.hasProfile).toBe(false);
    expect(showToast).toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenCalledWith(null);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("actively loads missing runtime/model status before clearing instead of skipping deletion", async () => {
    const { runtime, models } = makeStatuses();
    const deleteRuntimeSilent = vi.fn(async () => undefined);
    const refreshRuntimeStatus = vi.fn(async () => runtime);
    const refreshModelStatuses = vi.fn(async () => models);
    const persistLocalDataCleared = vi.fn(async () => undefined);
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        // 打开设置后运行时/模型状态尚未加载完成。
        runtimeStatus: null,
        allModelStatuses: {},
        draftLocalModel: disabledDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await latest.clearLocalData();
    });
    expect(refreshRuntimeStatus).toHaveBeenCalledTimes(1);
    expect(refreshModelStatuses).toHaveBeenCalledTimes(1);
    expect(deleteRuntimeSilent).toHaveBeenCalledTimes(1);
    expect(deleteModel).toHaveBeenCalledWith(STANDARD_LOCAL_MODEL_ID);
    expect(persistLocalDataCleared).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenCalledWith(null);
  });

  it("reports failure, shows an error (no success toast) and refreshes real state when runtime deletion fails", async () => {
    const { runtime, models } = makeStatuses();
    const deleteRuntimeSilent = vi.fn(async () => {
      throw new Error("权限不足，无法删除运行时");
    });
    const refreshRuntimeStatus = vi.fn(async () => runtime);
    const refreshModelStatuses = vi.fn(async () => models);
    const persistLocalDataCleared = vi.fn(async () => undefined);
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: runtime,
        allModelStatuses: models,
        draftLocalModel: disabledDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await latest.clearLocalData();
    });
    expect(deleteRuntimeSilent).toHaveBeenCalledTimes(1);
    expect(applyLocalModelStatus).not.toHaveBeenCalled();
    expect(persistLocalDataCleared).not.toHaveBeenCalled();
    // 首次读取 + 失败后的真实状态回刷。
    expect(refreshRuntimeStatus).toHaveBeenCalledTimes(2);
    expect(refreshModelStatuses).toHaveBeenCalledTimes(2);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith("权限不足，无法删除运行时");
    expect(showToast).not.toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenLastCalledWith("权限不足，无法删除运行时");
  });

  it("reports model-delete failure, persists confirmed runtime deletion, and refreshes state instead of claiming success", async () => {
    const { runtime, models } = makeStatuses();
    const notInstalledRuntime = toLocalAiRuntimeStatus({ status: "not-installed" });
    deleteModel.mockRejectedValueOnce(new Error("模型文件占用中"));
    const deleteRuntimeSilent = vi.fn(async () => undefined);
    const refreshRuntimeStatus = vi
      .fn<() => Promise<typeof runtime>>()
      .mockResolvedValueOnce(runtime)
      .mockResolvedValueOnce(notInstalledRuntime);
    const refreshModelStatuses = vi.fn(async () => models);
    const persistLocalDataCleared = vi.fn(async () => undefined);
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: runtime,
        allModelStatuses: models,
        draftLocalModel: disabledDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await latest.clearLocalData();
    });
    expect(deleteModel).toHaveBeenCalledWith(STANDARD_LOCAL_MODEL_ID);
    expect(persistLocalDataCleared).toHaveBeenCalledTimes(1);
    expect(persistLocalDataCleared).toHaveBeenCalledWith({
      deletedRuntime: true,
      deletedModelIds: [],
      runtimeInstalledOnDisk: false,
      downloadedModelIdsOnDisk: [STANDARD_LOCAL_MODEL_ID],
    });
    expect(showToast).toHaveBeenCalledWith("模型文件占用中");
    expect(showToast).not.toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(refreshRuntimeStatus).toHaveBeenCalledTimes(2);
    expect(refreshModelStatuses).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith("模型文件占用中");
  });
  it("fails without deleting or persisting when the full model status refresh fails", async () => {
    const { runtime } = makeStatuses();
    const deleteRuntimeSilent = vi.fn(async () => undefined);
    const refreshRuntimeStatus = vi.fn(async () => runtime);
    const refreshModelStatuses = vi
      .fn<() => Promise<Record<string, LocalAiModelCommandStatus>>>()
      .mockRejectedValue(new Error("模型目录读取失败"));
    const persistLocalDataCleared = vi.fn(async () => undefined);
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: runtime,
        allModelStatuses: {},
        draftLocalModel: disabledDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await latest.clearLocalData();
    });

    expect(refreshRuntimeStatus).toHaveBeenCalledTimes(2);
    expect(refreshModelStatuses).toHaveBeenCalledTimes(2);
    expect(deleteRuntimeSilent).not.toHaveBeenCalled();
    expect(deleteModel).not.toHaveBeenCalled();
    expect(persistLocalDataCleared).not.toHaveBeenCalled();
    expect(applyLocalModelStatus).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("模型目录读取失败");
    expect(showToast).not.toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenLastCalledWith("模型目录读取失败");
  });

  it("tracks each confirmed model deletion and persists them before reporting a later failure", async () => {
    const { runtime } = makeStatuses();
    const notInstalledRuntime = toLocalAiRuntimeStatus({ status: "not-installed" });
    const modelsWithTwo = {
      [LITE_LOCAL_MODEL_ID]: modelStatus(LITE_LOCAL_MODEL_ID, "available"),
      [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
    };
    const modelsAfterPartial = {
      [LITE_LOCAL_MODEL_ID]: modelStatus(LITE_LOCAL_MODEL_ID, "not-downloaded"),
      [STANDARD_LOCAL_MODEL_ID]: modelStatus(STANDARD_LOCAL_MODEL_ID, "available"),
    };
    deleteModel.mockImplementation(async (modelId: string) => {
      if (modelId === LITE_LOCAL_MODEL_ID) {
        return modelStatus(LITE_LOCAL_MODEL_ID, "not-downloaded");
      }
      throw new Error("标准模型文件占用中");
    });
    const deleteRuntimeSilent = vi.fn(async () => undefined);
    const refreshRuntimeStatus = vi
      .fn<() => Promise<typeof runtime>>()
      .mockResolvedValueOnce(runtime)
      .mockResolvedValueOnce(notInstalledRuntime);
    const refreshModelStatuses = vi
      .fn<() => Promise<Record<string, LocalAiModelCommandStatus>>>()
      .mockResolvedValueOnce(modelsWithTwo)
      .mockResolvedValueOnce(modelsAfterPartial);
    const persistLocalDataCleared = vi.fn(async () => undefined);
    const applyLocalModelStatus = vi.fn();
    const showToast = vi.fn();
    const onError = vi.fn();
    const liteDraft: AiLocalModelSettings = {
      ...disabledDraft,
      modelId: LITE_LOCAL_MODEL_ID,
    };
    let latest!: ReturnType<typeof useSettingsLocalData>;

    function Probe() {
      latest = useSettingsLocalData({
        runtimeStatus: runtime,
        allModelStatuses: {},
        draftLocalModel: liteDraft,
        refreshRuntimeStatus,
        refreshModelStatuses,
        persistLocalDataCleared,
        deleteRuntimeSilent,
        applyLocalModelStatus,
        showToast,
        onError,
        translate: (key) => key,
      });
      return null;
    }

    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await latest.clearLocalData();
    });

    expect(deleteModel).toHaveBeenCalledWith(LITE_LOCAL_MODEL_ID);
    expect(deleteModel).toHaveBeenCalledWith(STANDARD_LOCAL_MODEL_ID);
    expect(persistLocalDataCleared).toHaveBeenCalledTimes(1);
    expect(persistLocalDataCleared).toHaveBeenCalledWith({
      deletedRuntime: true,
      deletedModelIds: [LITE_LOCAL_MODEL_ID],
      runtimeInstalledOnDisk: false,
      downloadedModelIdsOnDisk: [STANDARD_LOCAL_MODEL_ID],
    });
    expect(showToast).toHaveBeenCalledWith("标准模型文件占用中");
    expect(showToast).not.toHaveBeenCalledWith("settings.ai.clearLocalDataDone");
    expect(onError).toHaveBeenLastCalledWith("标准模型文件占用中");
  });
});
