/**
 * @file AiCapabilitiesSection.tsx
 * @description 一级分组 2 · 写作能力：任一引擎开启时平滑披露，收纳 3 行功能开关。
 */

import { useTranslation } from "@md-editor/i18n";
import { updateAiFeature, type AiSettings } from "@md-editor/ai";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsFieldLabelClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
} from "@md-editor/app-ui/settings";
import { CollapsibleReveal } from "./CollapsibleReveal";

export interface AiCapabilitiesSectionProps {
  readonly aiSettingsDraft: AiSettings;
  readonly onChangeAiSettings: (value: AiSettings) => void;
}

export function AiCapabilitiesSection({
  aiSettingsDraft,
  onChangeAiSettings,
}: AiCapabilitiesSectionProps) {
  const { t } = useTranslation();
  const cloudEnabled = aiSettingsDraft.cloudEnabled;
  const localEnabled = aiSettingsDraft.localModel.enabled;
  const visible = cloudEnabled || localEnabled;
  const hybrid = cloudEnabled && localEnabled;
  const autoSuggestDescription = hybrid
    ? t("settings.ai.autoSuggestHybridDesc")
    : cloudEnabled
      ? t("settings.ai.autoSuggestCloudDesc")
      : t("settings.ai.autoSuggestLocalDesc");

  return (
    <CollapsibleReveal open={visible}>
      <div className="pt-4">
        <section aria-labelledby="ai-capabilities-title" className="grid gap-1">
          <h3 id="ai-capabilities-title" className={settingsSectionTitleClassName}>
            {t("settings.ai.capabilitiesTitle")}
          </h3>
          <div className={settingsCardClassName}>
            {hybrid ? (
              <div className="bg-[var(--theme-bg-muted)] px-3.5 py-2 text-[11.5px] leading-[1.45] text-[var(--theme-muted)]">
                {t("settings.ai.hybridModeNotice")}
              </div>
            ) : null}

            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                {t("settings.ai.featureEditing")}
              </span>
              <SettingsCheckboxSwitch
                checked={aiSettingsDraft.features.editing}
                testId="ai-feature-editing"
                onChange={(checked) =>
                  onChangeAiSettings(updateAiFeature(aiSettingsDraft, "editing", checked))
                }
              />
            </label>

            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                {t("settings.ai.featureContinuation")}
              </span>
              <SettingsCheckboxSwitch
                checked={aiSettingsDraft.features.continuation}
                testId="ai-feature-continuation"
                onChange={(checked) =>
                  onChangeAiSettings(updateAiFeature(aiSettingsDraft, "continuation", checked))
                }
              />
            </label>

            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className="min-w-0 flex-1">
                <span className={settingsFieldLabelClassName}>
                  {t("settings.ai.featureAutoSuggest")}
                </span>
                <span
                  id="ai-background-processing-description"
                  className={`block ${settingsRowDescClassName}`}
                >
                  {autoSuggestDescription}
                </span>
              </span>
              <SettingsCheckboxSwitch
                checked={aiSettingsDraft.features.backgroundProcessing}
                ariaDescribedBy="ai-background-processing-description"
                testId="ai-feature-auto-suggest"
                onChange={(checked) =>
                  onChangeAiSettings(
                    updateAiFeature(aiSettingsDraft, "backgroundProcessing", checked),
                  )
                }
              />
            </label>
          </div>
        </section>
      </div>
    </CollapsibleReveal>
  );
}
