/**
 * @file settings-local-data-persistence.ts
 * @description 清理本地 AI 数据后的最小化持久化补丁：只更新 ai.localModel 清理字段与派生 ai.enabled。
 */

import { updateLocalAiEnabled, type AiSettings } from "@md-editor/ai";
import type { AppSettings } from "../settings/app-settings";
import type { LocalAiDataCleanupProgress } from "./useSettingsLocalData";

function buildClearedLocalModel(localModel: AiSettings["localModel"]): AiSettings["localModel"] {
  return {
    ...localModel,
    enabled: false,
    status: "not-downloaded",
    version: null,
    latestVersion: null,
    hasUpdate: false,
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
  };
}

/** 基于磁盘已保存设置构造清理后的最小化 patch，不触碰其他设置字段。 */
export function buildLocalAiDataClearedSettings(
  persisted: AppSettings,
  progress?: LocalAiDataCleanupProgress,
): AppSettings {
  if (!progress) {
    return {
      ...persisted,
      ai: updateLocalAiEnabled(
        { ...persisted.ai, localModel: buildClearedLocalModel(persisted.ai.localModel) },
        false,
      ),
    };
  }

  const selectedModelId = persisted.ai.localModel.modelId;
  const deletedModelIds = new Set(progress.deletedModelIds);
  const selectedDeletedByTracking = deletedModelIds.has(selectedModelId);
  const selectedAvailableOnDisk = progress.downloadedModelIdsOnDisk
    ? progress.downloadedModelIdsOnDisk.includes(selectedModelId)
    : undefined;
  const selectedModelDeleted = selectedDeletedByTracking || selectedAvailableOnDisk === false;
  if (selectedModelDeleted) {
    return {
      ...persisted,
      ai: updateLocalAiEnabled(
        { ...persisted.ai, localModel: buildClearedLocalModel(persisted.ai.localModel) },
        false,
      ),
    };
  }

  // 运行时已删除/确认未安装：即使当前选中的模型文件仍在，也必须关闭本地 AI 开关，
  // 避免不保存关闭后持久化设置仍保持 enabled=true。
  const runtimeGone = progress.deletedRuntime || progress.runtimeInstalledOnDisk === false;
  if (runtimeGone) {
    if (!persisted.ai.localModel.enabled && persisted.ai.enabled === persisted.ai.cloudEnabled) {
      return persisted;
    }
    return {
      ...persisted,
      ai: updateLocalAiEnabled(persisted.ai, false),
    };
  }

  return persisted;
}

/** 读取磁盘最新设置 → 应用最小化清理 patch → 保存，并维护持久化基线。 */
export async function persistLocalAiDataClearedPatch({
  loadAppSettings,
  saveAppSettings,
  setBaseline,
  progress,
}: {
  readonly loadAppSettings: () => Promise<AppSettings>;
  readonly saveAppSettings: (settings: AppSettings) => Promise<AppSettings>;
  readonly setBaseline: (settings: AppSettings) => void;
  readonly progress?: LocalAiDataCleanupProgress;
}): Promise<AppSettings> {
  const persisted = await loadAppSettings();
  const nextSettings = buildLocalAiDataClearedSettings(persisted, progress);
  if (nextSettings === persisted) return persisted;
  setBaseline(nextSettings);
  try {
    const saved = await saveAppSettings(nextSettings);
    setBaseline(saved);
    return saved;
  } catch (error) {
    // 保存失败时恢复原持久化基线，避免后续广播跳过正常同步。
    setBaseline(persisted);
    throw error;
  }
}
