/**
 * @file settings-target-navigation.ts
 * @description
 * 跨窗口「打开设置并定位到某个卡片」的轻量导航。
 *
 * 两条通道缺一不可：
 * 1. **localStorage 待处理目标** —— 覆盖设置窗口**冷建**（先写目标、再开窗口，窗口起来时消费）
 *    与**热复用**（窗口已存在但隐藏，重新显示时消费）；
 * 2. **Tauri 事件广播** —— 覆盖设置窗口**已加载且可见**时的即时跳转，不需要用户重新打开。
 *
 * 非 Tauri（浏览器 / e2e）没有独立设置窗口，设置页以内嵌形式出现，此时只靠
 * localStorage + 同窗口的挂载消费即可。
 *
 * 本模块由错误浮条与设置页按需动态加载，不进入首屏启动包。
 */
import { isTauri } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { listenToSettingsWindowShown } from "../../desktop/settings-window";
import { safeUnlisten } from "../../desktop/safe-unlisten";

export const SETTINGS_TARGET_EVENT = "md-editor:settings-target";
const SETTINGS_TARGET_STORAGE_KEY = "md-editor:settings-target";

/** 所有可被外部跳转定位的设置目标。新增目标时同步扩展 `normalizeSettingsTarget`。 */
export type SettingsTarget = "ai-runtime" | "editor-dictation";

type SettingsSurface = "main" | "settings-window";

/** 每个目标对应的设置标签 id（`SettingsTabItem.id`）。 */
const TARGET_TAB: Readonly<Record<SettingsTarget, string>> = {
  "ai-runtime": "ai",
  "editor-dictation": "editor",
};

/** 每个目标对应的卡片元素 id（滚动定位锚点）。 */
const TARGET_ELEMENT_ID: Readonly<Record<SettingsTarget, string>> = {
  "ai-runtime": "local-ai-runtime-card",
  "editor-dictation": "editor-dictation-section",
};

function normalizeSettingsTarget(value: unknown): SettingsTarget | null {
  return value === "ai-runtime" || value === "editor-dictation" ? value : null;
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
    return normalizeSettingsTarget(value);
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

/**
 * 打开设置并定位到指定目标。
 *
 * `openSettings` 由调用方注入（主窗口的内嵌降级与原生设置窗口走同一条路径）。
 * 事件会发两次：一次立即，一次稍后，用来覆盖「窗口刚被创建、监听器还没注册」的竞态。
 */
export function openSettingsTarget(target: SettingsTarget, openSettings: () => void): void {
  requestSettingsTarget(target);
  openSettings();
  void notifySettingsTarget(target);
  globalThis.setTimeout?.(() => {
    void notifySettingsTarget(target);
  }, 200);
}

/**
 * 滚动到目标卡片。
 *
 * 卡片可能还在按需加载的 chunk 里（AI 运行时卡片、听写小节都是懒加载），
 * 因此用有限次数的 rAF 短轮询等待它挂载，而不是假设同一帧就存在。
 */
function scrollToTargetElement(target: SettingsTarget, attempt = 0): void {
  const element = document.getElementById(TARGET_ELEMENT_ID[target]);
  if (element && typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  if (attempt >= 20) return;
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => scrollToTargetElement(target, attempt + 1));
  } else {
    globalThis.setTimeout?.(() => scrollToTargetElement(target, attempt + 1), 50);
  }
}

export interface SettingsTargetSubscriptionOptions {
  readonly surface: SettingsSurface;
  /** 选中目标所属的标签页（传入 `SettingsTabItem.id`）。 */
  readonly onSelectTab: (tabId: string) => void;
}

/**
 * 订阅「打开设置并定位」目标：挂载时消费待处理目标，并监听设置窗口重新显示与跨窗口事件。
 * 返回清理函数。
 */
export function subscribeToSettingsTarget(options: SettingsTargetSubscriptionOptions): () => void {
  const apply = (target: SettingsTarget | null) => {
    if (target === null) return;
    options.onSelectTab(TARGET_TAB[target]);
    scrollToTargetElement(target);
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
      const target = normalizeSettingsTarget(event.payload?.target);
      if (target === null) return;
      consumeSettingsTarget();
      apply(target);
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
