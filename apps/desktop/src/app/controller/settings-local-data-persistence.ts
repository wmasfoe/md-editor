/**
 * @file settings-local-data-persistence.ts
 * @description 清理本地 AI 数据后的最小化持久化补丁：只更新 ai.localModel 清理字段与派生 ai.enabled。
 */

import { updateLocalAiEnabled, type AiSettings } from "@md-editor/ai";
import type { AppSettings } from "../settings/app-settings";

/** 基于磁盘已保存设置构造清理后的最小化 patch，不触碰其他设置字段。 */
export function buildLocalAiDataClearedSettings(persisted: AppSettings): AppSettings {
  const clearedLocalModel: AiSettings["localModel"] = {
    ...persisted.ai.localModel,
    enabled: false,
    status: "not-downloaded",
    version: null,
    latestVersion: null,
    hasUpdate: false,
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
  };
  return {
    ...persisted,
    ai: updateLocalAiEnabled({ ...persisted.ai, localModel: clearedLocalModel }, false),
  };
}

/** 读取磁盘最新设置 → 应用最小化清理 patch → 保存，并维护持久化基线。 */
export async function persistLocalAiDataClearedPatch({
  loadAppSettings,
  saveAppSettings,
  setBaseline,
}: {
  readonly loadAppSettings: () => Promise<AppSettings>;
  readonly saveAppSettings: (settings: AppSettings) => Promise<AppSettings>;
  readonly setBaseline: (settings: AppSettings) => void;
}): Promise<AppSettings> {
  const persisted = await loadAppSettings();
  const nextSettings = buildLocalAiDataClearedSettings(persisted);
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
