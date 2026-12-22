/**
 * @file settings-local-data-persistence.test.ts
 * @description 清理本地 AI 数据的最小化持久化补丁：全量清理与中途失败时按磁盘真实状态保留/清除选中模型。
 */
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  STANDARD_LOCAL_MODEL_ID,
  updateLocalAiEnabled,
  type AiLocalModelSettings,
} from "@md-editor/ai";
import type { AppSettings } from "../../../src/app/settings/app-settings";
import {
  buildLocalAiDataClearedSettings,
  persistLocalAiDataClearedPatch,
} from "../../../src/app/controller/settings-local-data-persistence";

function availableLocalModel(overrides: Partial<AiLocalModelSettings> = {}): AiLocalModelSettings {
  return {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: true,
    modelId: STANDARD_LOCAL_MODEL_ID,
    status: "available",
    version: "v1.0.0",
    downloadedBytes: 2048,
    totalBytes: 2048,
    ...overrides,
  };
}

function settingsWith(localModel: AiLocalModelSettings, cloudEnabled = false): AppSettings {
  return {
    ai: updateLocalAiEnabled(
      {
        ...DEFAULT_AI_SETTINGS,
        cloudEnabled,
        localModel,
      },
      localModel.enabled,
    ),
  } as unknown as AppSettings;
}

describe("buildLocalAiDataClearedSettings", () => {
  it("clears the persisted local model on a completed cleanup", () => {
    const persisted = settingsWith(availableLocalModel(), true);
    const next = buildLocalAiDataClearedSettings(persisted);
    expect(next.ai.localModel).toMatchObject({
      enabled: false,
      status: "not-downloaded",
      version: null,
      latestVersion: null,
      hasUpdate: false,
      downloadedBytes: 0,
      totalBytes: 0,
      error: null,
    });
    expect(next.ai.enabled).toBe(true); // 云端仍开启时派生 enabled 跟随云端。
    expect(next.ai.cloudEnabled).toBe(true);
  });

  it("disables local AI but keeps the selected model when only the runtime was deleted", () => {
    const persisted = settingsWith(availableLocalModel(), false);
    const next = buildLocalAiDataClearedSettings(persisted, {
      deletedRuntime: true,
      deletedModelIds: [],
      runtimeInstalledOnDisk: false,
      downloadedModelIdsOnDisk: [STANDARD_LOCAL_MODEL_ID],
    });
    expect(next.ai.localModel.enabled).toBe(false);
    expect(next.ai.localModel.status).toBe("available");
    expect(next.ai.localModel.version).toBe("v1.0.0");
    expect(next.ai.enabled).toBe(false);
  });

  it("clears the selected model only when confirmed deleted on disk", () => {
    const persisted = settingsWith(availableLocalModel(), false);
    const next = buildLocalAiDataClearedSettings(persisted, {
      deletedRuntime: true,
      deletedModelIds: [STANDARD_LOCAL_MODEL_ID],
      runtimeInstalledOnDisk: false,
      downloadedModelIdsOnDisk: [],
    });
    expect(next.ai.localModel).toMatchObject({
      enabled: false,
      status: "not-downloaded",
      version: null,
      downloadedBytes: 0,
      totalBytes: 0,
    });
    expect(next.ai.enabled).toBe(false);
  });

  it("returns the persisted settings untouched when deleted items are unrelated to the selected model", () => {
    const persisted = settingsWith(availableLocalModel(), false);
    const next = buildLocalAiDataClearedSettings(persisted, {
      deletedRuntime: false,
      deletedModelIds: ["md-editor-writer-lite"],
      runtimeInstalledOnDisk: true,
      downloadedModelIdsOnDisk: [STANDARD_LOCAL_MODEL_ID],
    });
    expect(next).toBe(persisted);
  });
});

describe("persistLocalAiDataClearedPatch", () => {
  it("skips writing when partial cleanup produced no settings change", async () => {
    const persisted = settingsWith(availableLocalModel({ enabled: false }), true);
    const saveAppSettings = vi.fn(async (next: AppSettings) => next);
    const setBaseline = vi.fn();
    const result = await persistLocalAiDataClearedPatch({
      loadAppSettings: async () => persisted,
      saveAppSettings,
      setBaseline,
      progress: {
        deletedRuntime: true,
        deletedModelIds: [],
        runtimeInstalledOnDisk: false,
        downloadedModelIdsOnDisk: [STANDARD_LOCAL_MODEL_ID],
      },
    });
    expect(saveAppSettings).not.toHaveBeenCalled();
    expect(setBaseline).not.toHaveBeenCalled();
    expect(result.ai.localModel.enabled).toBe(false);
  });
});
