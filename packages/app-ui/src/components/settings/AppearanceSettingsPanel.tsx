/**
 * @fileoverview 跨端统一外观与主题配置面板组件 (Appearance Settings Panel)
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
              <div className={settingsFieldRowClassName}>
                <label
                  htmlFor="appearance-light-theme-select"
                  className={settingsFieldLabelClassName}
                >
                  {t("settings.appearance.lightTheme")}
                </label>
                {/* 主题行是两行网格（下拉框 + 自定义 CSS 路径行），因此容器用 `grid`；
                    `settingsFieldControlClassName` 里的 `block` 与它同属 display 组，实测 Tailwind
                    生成的 CSS 中 `grid` 在后面、生效，宽度与堆叠规则仍只有一个来源。 */}
                <div className={`grid gap-2 ${settingsFieldControlClassName}`}>
                  <select
                    id="appearance-light-theme-select"
                    className={settingsInputClassName}
                    value={customCss?.isLightCustom ? "custom" : builtInThemes.lightTheme}
                    onChange={(event) => builtInThemes.onChangeLightTheme(event.target.value)}
                  >
                    {BUILT_IN_LIGHT_THEME_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {t(`settings.appearance.themes.${themeKey(opt.id)}`, {
                          defaultValue: opt.label,
                        })}
                      </option>
                    ))}
                    {customCss ? (
                      <option value="custom">{t("settings.appearance.customCss")}</option>
                    ) : null}
                  </select>

                  {customCss && (customCss.isLightCustom || customCss.lightPath !== null) ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        className={`${settingsInputClassName} min-w-0 flex-1`}
                        placeholder={t("settings.appearance.noCssSelected")}
                        value={customCss.lightPath ?? ""}
                        title={customCss.lightPath ?? t("settings.appearance.noCssSelected")}
                      />
                      <button
                        type="button"
                        className={settingsSmallButtonClassName}
                        onClick={() => customCss.onChoose("light")}
                      >
                        {t("settings.appearance.chooseCssFile")}
                      </button>
                      {customCss.lightPath ? (
                        <button
                          type="button"
                          className={settingsSmallButtonClassName}
                          onClick={() => customCss.onClear("light")}
                        >
                          {t("settings.appearance.clearCss")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className={settingsFieldRowClassName}>
                <label
                  htmlFor="appearance-dark-theme-select"
                  className={settingsFieldLabelClassName}
                >
                  {t("settings.appearance.darkTheme")}
                </label>
                {/* 同亮色主题行：display 以 `grid` 为准，宽度仍来自字段行控件列令牌。 */}
                <div className={`grid gap-2 ${settingsFieldControlClassName}`}>
                  <select
                    id="appearance-dark-theme-select"
                    className={settingsInputClassName}
                    value={customCss?.isDarkCustom ? "custom" : builtInThemes.darkTheme}
                    onChange={(event) => builtInThemes.onChangeDarkTheme(event.target.value)}
                  >
                    {BUILT_IN_DARK_THEME_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {t(`settings.appearance.themes.${themeKey(opt.id)}`, {
                          defaultValue: opt.label,
                        })}
                      </option>
                    ))}
                    {customCss ? (
                      <option value="custom">{t("settings.appearance.customCss")}</option>
                    ) : null}
                  </select>

                  {customCss && (customCss.isDarkCustom || customCss.darkPath !== null) ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        className={`${settingsInputClassName} min-w-0 flex-1`}
                        placeholder={t("settings.appearance.noCssSelected")}
                        value={customCss.darkPath ?? ""}
                        title={customCss.darkPath ?? t("settings.appearance.noCssSelected")}
                      />
                      <button
                        type="button"
                        className={settingsSmallButtonClassName}
                        onClick={() => customCss.onChoose("dark")}
                      >
                        {t("settings.appearance.chooseCssFile")}
                      </button>
                      {customCss.darkPath ? (
                        <button
                          type="button"
                          className={settingsSmallButtonClassName}
                          onClick={() => customCss.onClear("dark")}
                        >
                          {t("settings.appearance.clearCss")}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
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
