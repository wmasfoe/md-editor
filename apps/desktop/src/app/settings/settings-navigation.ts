/**
 * @file settings-navigation.ts
 * @description
 * 跨窗口打开设置页指定目标的轻量导航：写入 localStorage 待处理目标（覆盖设置窗口冷建/热复用）+
 * 广播 Tauri 事件（覆盖设置窗口已加载可见时的即时跳转）。
 */

import { isTauri } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";

export const SETTINGS_TARGET_EVENT = "md-editor:settings-target";
const SETTINGS_TARGET_STORAGE_KEY = "md-editor:settings-target";

export type SettingsTarget = "ai-runtime";

function normalizeTarget(value: unknown): SettingsTarget | null {
  return value === "ai-runtime" ? "ai-runtime" : null;
}

export function requestSettingsTarget(target: SettingsTarget): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_TARGET_STORAGE_KEY, target);
  } catch {
    // 存储不可用时仍可通过实时事件跳转（若设置窗口已加载）。
  }
}

export function consumeSettingsTarget(): SettingsTarget | null {
  try {
    const value = globalThis.localStorage?.getItem(SETTINGS_TARGET_STORAGE_KEY);
    globalThis.localStorage?.removeItem(SETTINGS_TARGET_STORAGE_KEY);
    return normalizeTarget(value);
  } catch {
    return null;
  }
}

export async function notifySettingsTarget(target: SettingsTarget): Promise<void> {
  if (!isTauri()) return;
  try {
    await emit(SETTINGS_TARGET_EVENT, { target });
  } catch {
    // 事件广播失败时保留 localStorage 待处理目标作为兜底。
  }
}

/** 从编辑器错误提示跳转到 AI 设置页的本地推理运行时卡片。 */
export function openAiRuntimeSettings(openSettings: () => void): void {
  requestSettingsTarget("ai-runtime");
  openSettings();
  void notifySettingsTarget("ai-runtime");
  globalThis.setTimeout?.(() => {
    void notifySettingsTarget("ai-runtime");
  }, 200);
}
