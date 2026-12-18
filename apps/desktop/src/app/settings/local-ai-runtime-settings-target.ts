/**
 * @file local-ai-runtime-settings-target.ts
 * @description
 * 跨窗口打开设置页指定目标的轻量导航（仅本地推理运行时相关）：
 * 写入 localStorage 待处理目标（覆盖设置窗口冷建/热复用）+ 广播 Tauri 事件（覆盖已加载窗口即时跳转）。
 * 由错误提示与设置页按需动态加载，不进入首屏启动包。
 */
import { isTauri } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { listenToSettingsWindowShown } from "../../desktop/settings-window";
import { safeUnlisten } from "../../desktop/safe-unlisten";

export const SETTINGS_TARGET_EVENT = "md-editor:settings-target";
const SETTINGS_TARGET_STORAGE_KEY = "md-editor:settings-target";

export type SettingsTarget = "ai-runtime";
type SettingsSurface = "main" | "settings-window";

function normalizeTarget(value: unknown): SettingsTarget | null {
  return value === "ai-runtime" ? "ai-runtime" : null;
}

function requestSettingsTarget(target: SettingsTarget): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_TARGET_STORAGE_KEY, target);
  } catch {
    // 存储不可用时仍可通过实时事件跳转（若设置窗口已加载）。
  }
}

function consumeSettingsTarget(): SettingsTarget | null {
  try {
    const value = globalThis.localStorage?.getItem(SETTINGS_TARGET_STORAGE_KEY);
    globalThis.localStorage?.removeItem(SETTINGS_TARGET_STORAGE_KEY);
    return normalizeTarget(value);
  } catch {
    return null;
  }
}

async function notifySettingsTarget(target: SettingsTarget): Promise<void> {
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

function scrollToRuntimeCard(attempt = 0): void {
  const card = document.getElementById("local-ai-runtime-card");
  if (card && typeof card.scrollIntoView === "function") {
    card.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  // AI 标签与运行时卡片均为按需加载：短轮询等待卡片挂载后再滚动定位。
  if (attempt >= 20) return;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => scrollToRuntimeCard(attempt + 1));
  } else {
    globalThis.setTimeout?.(() => scrollToRuntimeCard(attempt + 1), 50);
  }
}

/**
 * 订阅「打开 AI 设置运行时卡片」目标：挂载时消费待处理目标，并监听设置窗口重新显示与跨窗口事件。
 * 返回清理函数。
 */
export function subscribeToLocalAiRuntimeSettingsTarget(options: {
  readonly surface: SettingsSurface;
  readonly onSelectAiTab: () => void;
}): () => void {
  const apply = (target: SettingsTarget | null) => {
    if (target !== "ai-runtime") return;
    options.onSelectAiTab();
    scrollToRuntimeCard();
  };

  apply(consumeSettingsTarget());
  const stopShown =
    options.surface === "settings-window"
      ? listenToSettingsWindowShown(() => apply(consumeSettingsTarget()))
      : undefined;

  let disposed = false;
  let unlisten: (() => void | Promise<void>) | undefined;
  if (isTauri()) {
    void listen<{ target?: string }>(SETTINGS_TARGET_EVENT, (event) => {
      if (event.payload?.target === "ai-runtime") {
        consumeSettingsTarget();
        apply("ai-runtime");
      }
    })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((error: unknown) => {
        console.debug("[tauri] listen to settings target failed:", error);
      });
  }

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
    stopShown?.();
  };
}
