/**
 * @file activation-haptic.ts
 * @description
 * macOS 原生桌面「开启 AI 时提供触感反馈」的极窄公开 AppKit 通道门面。
 *
 * 安全与行为边界：
 * - 仅 macOS Tauri 独立设置窗（label = settings）可用；Web / uTools / 非 Mac 不调用原生；
 * - 不接受强度、循环或自定义 pattern 参数，原生命令只请求一次
 *   `NSHapticFeedbackManager` 的 `Generic` / `Now`；
 * - 仅可信指针点击、在本地和云端 AI 都关闭时开启其中任一项（0 → 1）且设置开启时触发；
 * - 与 Soft thump 共用动作 ID 去重；重复调用、键盘/脚本、同步/恢复等不会触发；
 * - 原生调用失败、窗口失焦或异步迟到一律静默丢弃，不重试、不补震。
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { isMacPlatform } from "../AppWindowChrome";
import { isSettingsWindowSurface, resolveDesktopWindowSurface } from "../../desktop/window-labels";

const MAX_RECENT_ACTION_IDS = 64;

export interface ActivationHapticSupportInput {
  readonly isTauri: boolean;
  readonly isMac: boolean;
  readonly isSettingsWindow: boolean;
}

/** Pure support decision (exported for platform visibility tests). */
export function resolveActivationHapticSupport(input: ActivationHapticSupportInput): boolean {
  return input.isTauri && input.isMac && input.isSettingsWindow;
}

/** macOS 原生受信设置窗口才展示并启用该能力。 */
export function isActivationHapticSupported(): boolean {
  if (!isTauri()) return false;
  if (!isMacPlatform()) return false;
  try {
    return isSettingsWindowSurface(resolveDesktopWindowSurface());
  } catch {
    return false;
  }
}

export interface ActivationHapticTriggerInput {
  /** 与同一次 Soft thump 共用的动作 ID；重复 ID 只触发一次。 */
  readonly actionId: string;
  /** 只有真实用户指针点击开关时由界面置 true；键盘、脚本与异步事件为 false。 */
  readonly trustedPointerClick: boolean;
}

export interface ActivationHapticControllerDeps {
  readonly isSupported?: () => boolean;
  readonly isWindowActive?: () => boolean;
  readonly invokeNative?: () => Promise<void> | void;
}

export interface ActivationHapticController {
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  trigger: (input: ActivationHapticTriggerInput) => boolean;
}

function defaultIsWindowActive(): boolean {
  if (typeof document === "undefined") return false;
  if (typeof document.hasFocus !== "function") return true;
  return document.hasFocus();
}

function defaultInvokeNative(): Promise<void> {
  return invoke<void>("trigger_ai_activation_haptic");
}

export function createActivationHapticController(
  deps: ActivationHapticControllerDeps = {},
): ActivationHapticController {
  const isSupported = deps.isSupported ?? isActivationHapticSupported;
  const isWindowActive = deps.isWindowActive ?? defaultIsWindowActive;
  const invokeNative = deps.invokeNative ?? defaultInvokeNative;

  let enabled = false;
  const recentActionIds = new Set<string>();

  const rememberActionId = (actionId: string): boolean => {
    if (recentActionIds.has(actionId)) return false;
    recentActionIds.add(actionId);
    if (recentActionIds.size > MAX_RECENT_ACTION_IDS) {
      const oldest = recentActionIds.values().next().value;
      if (typeof oldest === "string") recentActionIds.delete(oldest);
    }
    return true;
  };

  return {
    setEnabled(nextEnabled) {
      enabled = nextEnabled === true;
    },
    isEnabled() {
      return enabled;
    },
    trigger(input) {
      if (!enabled) return false;
      if (input.trustedPointerClick !== true) return false;
      if (typeof input.actionId !== "string" || input.actionId.length === 0) return false;
      try {
        if (!isSupported()) return false;
        if (!isWindowActive()) return false;
      } catch {
        return false;
      }
      if (!rememberActionId(input.actionId)) return false;
      try {
        const result = invokeNative();
        if (result && typeof result.then === "function") {
          void Promise.resolve(result).catch(() => {
            // 原生窗口失焦、权限或 IPC 失败：静默，不重试、不补震。
          });
        }
      } catch {
        return false;
      }
      return true;
    },
  };
}

const defaultController = createActivationHapticController();

export function setActivationHapticEnabled(enabled: boolean): void {
  defaultController.setEnabled(enabled);
}

export function isActivationHapticEnabled(): boolean {
  return defaultController.isEnabled();
}

export function triggerActivationHaptic(input: ActivationHapticTriggerInput): boolean {
  return defaultController.trigger(input);
}
