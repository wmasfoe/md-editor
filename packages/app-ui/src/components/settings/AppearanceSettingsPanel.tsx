/**
 * @fileoverview 跨端统一外观与主题配置面板组件 (Appearance Settings Panel)
 *
 * 渐进披露规则：
 * - 浅色模式只显示亮色主题行；深色模式只显示暗色主题行；
 * - 跟随系统时同时显示亮色 / 暗色两行；
 * - 自定义 CSS 路径控件始终跟随所属主题行；切换模式只隐藏行、不改写草稿值，
 *   重新切回时原路径与自定义状态保持不变。
 */

import { useTranslation } from "@md-editor/i18n";
import {
  BUILT_IN_DARK_THEME_OPTIONS,
  BUILT_IN_LIGHT_THEME_OPTIONS,
  type BuiltInThemeId,
} from "../../themes/built-in-themes";
import {
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsSectionTitleClassName,
  settingsSegmentedOptionClassName,
  settingsSegmentedTrackClassName,
  settingsSmallButtonClassName,
} from "./settings-styles";

export interface CustomCssState {
  readonly lightPath: string | null;
  readonly darkPath: string | null;
  readonly isLightCustom?: boolean;
  readonly isDarkCustom?: boolean;
  readonly onChoose: (scheme: "light" | "dark") => void;
  readonly onClear: (scheme: "light" | "dark") => void;
}

export interface BuiltInThemesState {
  readonly lightTheme: string;
  readonly darkTheme: string;
  readonly onChangeLightTheme: (theme: string) => void;
  readonly onChangeDarkTheme: (theme: string) => void;
}

export interface AppearanceSettingsPanelProps {
  readonly mode: "system" | "light" | "dark";
  readonly onChangeMode: (mode: "system" | "light" | "dark") => void;
  /** 可选内置主题列表（Desktop / Web 传入） */
  readonly builtInThemes?: BuiltInThemesState;
  /** 可选自定义 CSS 皮肤（仅 Desktop 传入） */
  readonly customCss?: CustomCssState;
}

const MODE_OPTIONS = ["system", "light", "dark"] as const;

export function AppearanceSettingsPanel({
  mode,
  onChangeMode,
  builtInThemes,
  customCss,
}: AppearanceSettingsPanelProps) {
  const { t } = useTranslation();
  const showLight = mode !== "dark";
  const showDark = mode !== "light";

  const renderCustomCssRow = (scheme: "light" | "dark") => {
    const custom = scheme === "light" ? customCss?.isLightCustom : customCss?.isDarkCustom;
    const path = scheme === "light" ? customCss?.lightPath : customCss?.darkPath;
    if (!customCss || (!custom && path === null)) return null;
    return (
      <div className="flex items-center gap-2" data-appearance-custom-css={scheme}>
        <input
          type="text"
          readOnly
          className={`${settingsInputClassName} min-w-0 flex-1`}
          placeholder={t("settings.appearance.noCssSelected")}
          value={path ?? ""}
          title={path ?? t("settings.appearance.noCssSelected")}
        />
        <button
          type="button"
          className={settingsSmallButtonClassName}
          onClick={() => customCss.onChoose(scheme)}
        >
          {t("settings.appearance.chooseCssFile")}
        </button>
        {path ? (
          <button
            type="button"
            className={settingsSmallButtonClassName}
            onClick={() => customCss.onClear(scheme)}
          >
            {t("settings.appearance.clearCss")}
          </button>
        ) : null}
      </div>
    );
  };

  const renderThemeRow = (scheme: "light" | "dark") => {
    if (!builtInThemes) return null;
    const isLight = scheme === "light";
    const selectId = isLight ? "appearance-light-theme-select" : "appearance-dark-theme-select";
    const options = isLight ? BUILT_IN_LIGHT_THEME_OPTIONS : BUILT_IN_DARK_THEME_OPTIONS;
    const value = isLight
      ? customCss?.isLightCustom
        ? "custom"
        : builtInThemes.lightTheme
      : customCss?.isDarkCustom
        ? "custom"
        : builtInThemes.darkTheme;
    const onChange = isLight ? builtInThemes.onChangeLightTheme : builtInThemes.onChangeDarkTheme;
    return (
      <div className={settingsFieldRowClassName} data-appearance-theme-row={scheme}>
        <label htmlFor={selectId} className={settingsFieldLabelClassName}>
          {isLight ? t("settings.appearance.lightTheme") : t("settings.appearance.darkTheme")}
        </label>
        {/* 主题行是两行网格（下拉框 + 自定义 CSS 路径行）：display 由使用处决定，
            宽度只来自控件列令牌。 */}
        <div className={`grid gap-2 ${settingsFieldControlClassName}`}>
          <select
            id={selectId}
            className={settingsInputClassName}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          >
            {options.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {t(`settings.appearance.themes.${themeKey(opt.id as BuiltInThemeId)}`, {
                  defaultValue: opt.label,
                })}
              </option>
            ))}
            {customCss ? (
              <option value="custom">{t("settings.appearance.customCss")}</option>
            ) : null}
          </select>
          {renderCustomCssRow(scheme)}
        </div>
      </div>
    );
  };

  return (
    <div className={settingsGroupStackClassName}>
      {/* 模块 1：主题与材质 */}
      <section className={settingsModuleClassName} aria-labelledby="appearance-theme-title">
        <h2 id="appearance-theme-title" className={settingsSectionTitleClassName}>
          {t("settings.appearance.themeTitle")}
        </h2>
        <p className={settingsDescriptionClassName}>{t("settings.appearance.themeDesc")}</p>

        <div className={settingsCardClassName}>
          <div className={settingsFieldRowClassName}>
            <div className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("settings.appearance.applyMode")}
              </span>
            </div>
            <div
              role="radiogroup"
              aria-label={t("settings.appearance.applyMode")}
              className={settingsSegmentedTrackClassName}
            >
              {MODE_OPTIONS.map((option) => {
                const labelKey =
                  option === "system"
                    ? "settings.appearance.modeSystem"
                    : option === "light"
                      ? "settings.appearance.modeLight"
                      : "settings.appearance.modeDark";
                const active = mode === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={settingsSegmentedOptionClassName(active)}
                    onClick={() => onChangeMode(option)}
                  >
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {builtInThemes ? (
            <>
              {showLight ? renderThemeRow("light") : null}
              {showDark ? renderThemeRow("dark") : null}
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function themeKey(id: BuiltInThemeId): string {
  switch (id) {
    case "github-light":
      return "githubLight";
    case "gothic-light":
      return "gothicLight";
    case "night-dark":
      return "nightDark";
    case "paper-light":
      return "paperLight";
    case "charcoal-dark":
      return "charcoalDark";
    case "kami-light":
      return "kamiLight";
    case "kami-dark":
      return "kamiDark";
  }
}
