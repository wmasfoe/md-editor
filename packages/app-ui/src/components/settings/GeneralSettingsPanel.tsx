import type { ReactNode } from "react";
import { useTranslation } from "@md-editor/i18n";
import { SettingsCheckboxSwitch } from "./SettingsSwitch";
import {
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsGroupStackClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "./settings-styles";

export type LanguageSetting = "system" | "zh" | "zh-Hant" | "en" | "ja";

export interface GeneralSettingsPanelProps {
  readonly language?: {
    readonly value: LanguageSetting;
    readonly onChange: (lang: LanguageSetting) => void;
  };
  readonly errorReporting?: {
    readonly enabled: boolean;
    readonly onChange: (enabled: boolean) => void;
  };
  readonly about?: {
    readonly appName?: string;
    readonly description?: string;
    readonly actionLabel?: string;
    readonly onOpen?: () => void;
  };
  readonly extraSections?: ReactNode;
}

/**
 * 通用系统与偏好设置面板（语言、遥测、关于信息与扩展插槽）
 */
export function GeneralSettingsPanel({
  language,
  errorReporting,
  about,
  extraSections,
}: GeneralSettingsPanelProps) {
  const { t } = useTranslation();

  return (
    <div className={settingsGroupStackClassName}>
      {language && (
        <section className={settingsModuleClassName} aria-labelledby="language-settings-title">
          <h2 id="language-settings-title" className={settingsSectionTitleClassName}>
            {t("settings.general.languageTitle")}
          </h2>
          <p className={settingsDescriptionClassName}>{t("settings.general.languageDesc")}</p>
          <div className={settingsCardClassName}>
            <label className={settingsFieldRowClassName}>
              <span className={settingsFieldLabelClassName}>
                {t("settings.general.languageField")}
              </span>
              <span className={settingsFieldControlClassName}>
                <select
                  className={settingsInputClassName}
                  value={language.value}
                  onChange={(event) => language.onChange(event.target.value as LanguageSetting)}
                >
                  <option value="system">{t("settings.general.languageSystem")}</option>
                  <option value="zh">{t("settings.general.languageZh")}</option>
                  <option value="zh-Hant">{t("settings.general.languageZhHant")}</option>
                  <option value="en">{t("settings.general.languageEn")}</option>
                  <option value="ja">{t("settings.general.languageJa")}</option>
                </select>
              </span>
            </label>
          </div>
        </section>
      )}

      {errorReporting && (
        <section className={settingsModuleClassName} aria-labelledby="error-reporting-title">
          <h2 id="error-reporting-title" className={settingsSectionTitleClassName}>
            {t("settings.general.errorReportingTitle")}
          </h2>
          <div className={settingsCardClassName}>
            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.general.errorReportingEnable")}
                </span>
                <span className={`block ${settingsRowDescClassName}`}>
                  {t("settings.general.errorReportingDesc")}
                </span>
              </span>
              <SettingsCheckboxSwitch
                checked={errorReporting.enabled}
                onChange={errorReporting.onChange}
              />
            </label>
          </div>
        </section>
      )}

      {about && (
        <section className={settingsModuleClassName} aria-labelledby="about-settings-title">
          <h2 id="about-settings-title" className={settingsSectionTitleClassName}>
            {about.appName ? t("about.windowTitle", { app: about.appName }) : t("settings.title")}
          </h2>
          <div className={settingsCardClassName}>
            <div className={settingsRowClassName}>
              <div className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.general.aboutVersion")}
                </span>
                <p className={settingsRowDescClassName}>
                  {about.description ?? t("settings.general.aboutDesc")}
                </p>
              </div>
              {about.onOpen && (
                <button
                  type="button"
                  className={settingsSmallButtonClassName}
                  onClick={about.onOpen}
                >
                  {about.actionLabel ?? t("settings.general.aboutOpen")}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {extraSections}
    </div>
  );
}
