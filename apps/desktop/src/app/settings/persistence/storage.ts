/**
 * @fileoverview 本地与系统存储层、配置数据迁移与跨窗口事件同步 (Settings Storage & Migration)
 */

import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { safeUnlisten } from "../../../desktop/safe-unlisten";
import { DEFAULT_AI_SETTINGS, normalizeAiSettings, type AiSettings } from "@md-editor/ai";
import { normalizeLanguageSetting, type LanguageSetting } from "@md-editor/i18n";
import {
  DEFAULT_ASSETS_DIRECTORY,
  DEFAULT_EDITOR_DISPLAY_SETTINGS,
  DEFAULT_PLUGIN_SETTINGS,
  normalizeEditorDisplaySettings,
  normalizePluginSettings,
  validateAssetsDirectory,
} from "../editor/index.ts";
import {
  DEFAULT_ERROR_REPORTING_SETTINGS,
  normalizeErrorReportingSettings,
} from "../error-reporting/index.ts";
import {
  applyCommandPin,
  normalizeCommandPaletteSettings,
  normalizePinnedCommandIds,
  type CommandPinChange,
} from "../command-palette/index.ts";
import { DEFAULT_DICTATION_SETTINGS, normalizeDictationSettings } from "../dictation/index.ts";
import { DEFAULT_MCP_BRIDGE_SETTINGS, normalizeMcpBridgeSettings } from "../mcp/index.ts";
import {
  DEFAULT_SHORTCUT_TEMPLATES,
  normalizeShortcutKey,
  shortcutIdentity,
} from "../shortcuts/index.ts";
import { DEFAULT_THEME_SETTINGS, normalizeAppTheme } from "../theme/index.ts";
import { DEFAULT_UPDATE_SETTINGS, normalizeUpdateSettings } from "../updates/index.ts";
import type { AppSettings } from "./types.ts";

export const LOCAL_STORAGE_KEY = "md-editor-settings";
export const APP_SETTINGS_CHANGED_EVENT = "md-editor-app-settings-changed";
export const APP_LANGUAGE_PREVIEW_CHANGED_EVENT = "md-editor-app-language-preview-changed";
export const DEFAULT_LANGUAGE: LanguageSetting = "system";

export interface PersistedSettings {
  readonly shortcuts: readonly {
    readonly id: string;
    readonly key: string;
  }[];
  readonly assetsDirectory?: string;
  readonly editor?: unknown;
  readonly theme?: unknown;
  readonly ai?: Partial<AiSettings>;
  readonly update?: unknown;
  readonly plugins?: unknown;
  readonly language?: unknown;
  readonly errorReporting?: unknown;
  readonly mcpBridge?: unknown;
  readonly dictation?: unknown;
  readonly commandPalette?: unknown;
}

/**
 * 构造出厂默认全局设置
 */
export function createDefaultSettings(): AppSettings {
  return {
    shortcuts: DEFAULT_SHORTCUT_TEMPLATES.map((shortcut) => ({
      ...shortcut,
      key: shortcut.defaultKey,
    })),
    assetsDirectory: DEFAULT_ASSETS_DIRECTORY,
    editor: DEFAULT_EDITOR_DISPLAY_SETTINGS,
    theme: DEFAULT_THEME_SETTINGS,
    ai: DEFAULT_AI_SETTINGS,
    update: DEFAULT_UPDATE_SETTINGS,
    plugins: DEFAULT_PLUGIN_SETTINGS,
    language: DEFAULT_LANGUAGE,
    errorReporting: DEFAULT_ERROR_REPORTING_SETTINGS,
    mcpBridge: DEFAULT_MCP_BRIDGE_SETTINGS,
    dictation: DEFAULT_DICTATION_SETTINGS,
    commandPalette: normalizeCommandPaletteSettings(undefined),
  };
}

/**
 * 从存储介质中异步读取最新配置
 * Tauri 运行在原生环境走 SQLite/JSON 配置文件；Web 模式降级为 localStorage
 */
export async function loadAppSettings(): Promise<AppSettings> {
  const saved = isTauri()
    ? await invoke<Partial<PersistedSettings>>("load_app_settings")
    : readLocalSettings();

  const normalized = normalizeSettings(saved);
  console.info("[Settings] loadAppSettings:", {
    isTauri: isTauri(),
    provider: normalized.ai.provider,
    openaiModel: normalized.ai.endpoints.openai.model,
    openaiKeyConfigured: Boolean(normalized.ai.endpoints.openai.apiKey),
    endpointKeys: Object.keys(normalized.ai.endpoints),
  });
  return normalized;
}

interface SettingsSaveOptions {
  /** Return false if the editing session was superseded while the write was pending. */
  readonly onWritten: (settings: AppSettings, menuError?: string) => boolean;
}

type SettingsWriteReceipt =
  | { readonly status: "saved"; readonly pinnedCommandIds: unknown }
  | {
      readonly status: "menuRefreshFailed";
      readonly message: string;
      readonly pinnedCommandIds: unknown;
    }
  | { readonly status: "writeFailed"; readonly message: string };

export class SettingsWriteUnconfirmedError extends Error {}

interface WrittenSettings {
  readonly settings: AppSettings;
  readonly menuError?: string;
}

// Retain the original rejection for existing callers while exposing the successful write.
const writesBeforeBroadcastRejection = new WeakMap<object, WrittenSettings>();

export function getWrittenSettings(error: unknown): WrittenSettings | undefined {
  return typeof error === "object" && error !== null
    ? writesBeforeBroadcastRejection.get(error)
    : undefined;
}

/** 保存全局设置至本地并同步更新原生应用菜单与广播通知。 */
export async function saveAppSettings(
  settings: AppSettings,
  options?: SettingsSaveOptions,
): Promise<AppSettings> {
  let normalized = normalizeSettings(settings);

  console.info("[Settings] saveAppSettings:", {
    isTauri: isTauri(),
    provider: normalized.ai.provider,
    openaiModel: normalized.ai.endpoints.openai.model,
    openaiKeyConfigured: Boolean(normalized.ai.endpoints.openai.apiKey),
    endpointKeys: Object.keys(normalized.ai.endpoints),
  });

  let menuError: string | undefined;
  if (isTauri()) {
    let result: SettingsWriteReceipt | null | undefined;
    try {
      result = await invoke("save_app_settings_and_update_menu", {
        settings: toPersistedSettings(normalized),
      });
    } catch (cause) {
      throw new SettingsWriteUnconfirmedError(
        "无法确认设置是否已保存。请重新打开设置以读取磁盘状态。",
        { cause },
      );
    }
    if (result?.status === "writeFailed") throw new Error(result.message);
    if (result?.status === "menuRefreshFailed") menuError = result.message;
    if (result && result.status !== "saved" && result.status !== "menuRefreshFailed") {
      throw new SettingsWriteUnconfirmedError(
        "无法确认设置是否已保存。请重新打开设置以读取磁盘状态。",
      );
    }
    if (result && Array.isArray(result.pinnedCommandIds)) {
      normalized = {
        ...normalized,
        commandPalette: { pinnedCommandIds: normalizePinnedCommandIds(result.pinnedCommandIds) },
      };
    }
  } else {
    normalized = await writeLocalSettings((latest) => {
      const commandPalette = normalizeCommandPaletteSettings(latest.commandPalette);
      const saved = { ...normalized, commandPalette };
      return {
        next: {
          ...latest,
          ...toPersistedSettings(saved),
          commandPalette: latest.commandPalette,
        },
        result: saved,
      };
    });
  }

  if (!options && menuError) throw new Error(menuError);
  if (options && !options.onWritten(normalized, menuError)) return normalized;
  try {
    await publishAppSettingsChanged(normalized);
  } catch (error) {
    if (typeof error === "object" && error !== null) {
      writesBeforeBroadcastRejection.set(error, { settings: normalized, menuError });
    }
    throw error;
  }
  return normalized;
}

/** Only the main editor writes pins. Avoid a settings broadcast that could reset an open draft. */
export async function commandPalettePins(change?: CommandPinChange): Promise<readonly string[]> {
  if (isTauri()) return invoke("command_palette_pins", { change });
  if (!change) {
    return normalizeCommandPaletteSettings(readLocalSettingsForWrite().commandPalette)
      .pinnedCommandIds;
  }
  return writeLocalSettings((latest) => {
    const palette = latest.commandPalette;
    const { pinnedCommandIds } = normalizeCommandPaletteSettings(palette);
    const result = applyCommandPin(pinnedCommandIds, change);
    return {
      next: {
        ...latest,
        commandPalette: {
          ...(isSettingsObject(palette) ? palette : {}),
          pinnedCommandIds: result,
        },
      },
      result,
    };
  });
}

/**
 * 监听跨窗口配置变更广播事件
 */
export function listenToAppSettingsChanged(
  handler: (settings: AppSettings) => void,
): (() => void) | undefined {
  if (isTauri()) {
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;

    void listen<Partial<AppSettings | PersistedSettings>>(APP_SETTINGS_CHANGED_EVENT, (event) => {
      handler(normalizeSettings(event.payload));
    })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((err: unknown) => {
        console.debug("[tauri] listen to app settings changed failed:", err);
      });

    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }

  const listener = (event: Event) => {
    handler(normalizeSettings((event as CustomEvent<AppSettings>).detail));
  };
  window.addEventListener(APP_SETTINGS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, listener);
}

/**
 * 发布界面语言跨窗口实时预览事件
 */
export async function publishAppLanguagePreview(
  language: AppSettings["language"] | null,
): Promise<void> {
  if (isTauri()) {
    await emit(APP_LANGUAGE_PREVIEW_CHANGED_EVENT, { language });
    return;
  }

  window.dispatchEvent(
    new CustomEvent(APP_LANGUAGE_PREVIEW_CHANGED_EVENT, { detail: { language } }),
  );
}

/**
 * 监听界面语言跨窗口实时预览事件
 */
export function listenToAppLanguagePreviewChanged(
  handler: (language: AppSettings["language"] | null) => void,
): (() => void) | undefined {
  if (isTauri()) {
    let unlisten: (() => void | Promise<void>) | undefined;
    let disposed = false;

    void listen<{ language?: unknown }>(APP_LANGUAGE_PREVIEW_CHANGED_EVENT, (event) => {
      const payloadLang = event.payload?.language;
      handler(payloadLang === null ? null : normalizeLanguageSetting(payloadLang));
    })
      .then((dispose) => {
        if (disposed) {
          safeUnlisten(dispose);
          return;
        }
        unlisten = dispose;
      })
      .catch((err: unknown) => {
        console.debug("[tauri] listen to app language preview failed:", err);
      });

    return () => {
      disposed = true;
      const fn = unlisten;
      unlisten = undefined;
      safeUnlisten(fn);
    };
  }

  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ language?: unknown }>).detail;
    const detailLang = detail?.language;
    handler(detailLang === null ? null : normalizeLanguageSetting(detailLang));
  };
  window.addEventListener(APP_LANGUAGE_PREVIEW_CHANGED_EVENT, listener);
  return () => window.removeEventListener(APP_LANGUAGE_PREVIEW_CHANGED_EVENT, listener);
}

export { normalizeLanguageSetting };

export function normalizeSettings(
  input: Partial<PersistedSettings | AppSettings> | null | undefined,
): AppSettings {
  const shortcutOverrides = new Map<string, string>();
  for (const shortcut of input?.shortcuts ?? []) {
    if (typeof shortcut.key !== "string") {
      continue;
    }
    if (shortcut.key.trim() === "") {
      // 空串是显式解绑（UI/持久化语义），不能回退为默认快捷键。
      shortcutOverrides.set(shortcut.id, "");
      continue;
    }
    const normalized = normalizeShortcutKey(shortcut.key);
    if (normalized !== null) {
      shortcutOverrides.set(shortcut.id, normalized);
    }
  }
  // Upgrade missing defaults only. Explicit overrides (including unbinds) always
  // survive a second normalization, persistence round trip or cross-window broadcast.
  const claimed = new Set(
    DEFAULT_SHORTCUT_TEMPLATES.flatMap(({ id }) => {
      const key = shortcutOverrides.get(id);
      return key ? [shortcutIdentity(key)] : [];
    }),
  );
  const assetsDirectory =
    validateAssetsDirectory(input?.assetsDirectory ?? "") ?? DEFAULT_ASSETS_DIRECTORY;

  return {
    shortcuts: DEFAULT_SHORTCUT_TEMPLATES.map((shortcut) => ({
      ...shortcut,
      key:
        shortcutOverrides.get(shortcut.id) ??
        (claimed.has(shortcutIdentity(shortcut.defaultKey)) ? "" : shortcut.defaultKey),
    })),
    assetsDirectory,
    editor: normalizeEditorDisplaySettings(input?.editor),
    theme: normalizeAppTheme(input?.theme),
    ai: normalizeAiSettings(input?.ai),
    update: normalizeUpdateSettings(input?.update),
    plugins: normalizePluginSettings(input?.plugins),
    language: normalizeLanguageSetting(input?.language),
    errorReporting: normalizeErrorReportingSettings(input?.errorReporting),
    mcpBridge: normalizeMcpBridgeSettings(input?.mcpBridge),
    dictation: normalizeDictationSettings(input?.dictation),
    commandPalette: normalizeCommandPaletteSettings(input?.commandPalette),
  };
}

export function toPersistedSettings(settings: AppSettings): PersistedSettings {
  return {
    shortcuts: settings.shortcuts.map((shortcut) => ({
      id: shortcut.id,
      key: shortcut.key,
    })),
    assetsDirectory: settings.assetsDirectory,
    editor: settings.editor,
    theme: settings.theme,
    ai: {
      ...settings.ai,
      openAiCompatible: settings.ai.endpoints.openai,
    },
    update: settings.update,
    plugins: settings.plugins,
    language: settings.language,
    errorReporting: settings.errorReporting,
    mcpBridge: settings.mcpBridge,
    dictation: settings.dictation,
    commandPalette: settings.commandPalette,
  };
}

function readLocalSettings(): Partial<PersistedSettings> {
  try {
    return readLocalSettingsForWrite();
  } catch {
    return {};
  }
}

function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLocalSettingsForWrite(): Partial<PersistedSettings> {
  const saved: unknown = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) ?? "{}");
  if (!isSettingsObject(saved)) throw new Error("Existing settings must be an object");
  return saved;
}

async function writeLocalSettings<T>(
  update: (latest: Partial<PersistedSettings>) => { next: Partial<PersistedSettings>; result: T },
): Promise<T> {
  const write = () => {
    const { next, result } = update(readLocalSettingsForWrite());
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(next));
    return result;
  };
  // A single synchronous write also covers the browser fallback without Web Locks (and unit tests).
  const locks = window.navigator?.locks;
  return locks ? locks.request(LOCAL_STORAGE_KEY, write) : write();
}

export async function publishAppSettingsChanged(settings: AppSettings): Promise<void> {
  if (isTauri()) {
    await emit(APP_SETTINGS_CHANGED_EVENT, settings);
    return;
  }

  window.dispatchEvent(new CustomEvent(APP_SETTINGS_CHANGED_EVENT, { detail: settings }));
}

export async function refreshAppSettingsMenu(): Promise<void> {
  if (isTauri()) await invoke("reapply_app_menu");
}
