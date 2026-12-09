/**
 * @fileoverview 默认主题配置常量
 */

import type { AppThemeSettings } from "./types.ts";

export const APP_THEME_PREVIEW_CHANGED_EVENT = "md-editor-app-theme-preview-changed";

/**
 * 应用出厂默认主题设置
 *
 * `paper-light`（宣纸）与 `charcoal-dark`（炭焙）是 DESIGN.md §3.1 定版的出厂默认，
 * 彻底避免启动时的冷蓝灰后台观感。老用户的持久化选择由 `normalizeAppTheme` 保留。
 */
export const DEFAULT_THEME_SETTINGS: AppThemeSettings = {
  mode: "system",
  light: {
    source: "builtin",
    builtinTheme: "paper-light",
    customCssPath: null,
  },
  dark: {
    source: "builtin",
    builtinTheme: "charcoal-dark",
    customCssPath: null,
  },
};
