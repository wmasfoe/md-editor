/**
 * @file AiSettingsPanel.tsx
 * @description AI 设置页编排：AI 引擎双卡（云端 / 本地）+ 写作能力渐进式披露。
 *
 * 从上到下的固定一级分组：
 * 1. AI 引擎 — 两张独立卡片紧贴排列；
 * 2. 写作能力 — 任一引擎开启时平滑披露；
 * 3. 本地 MCP 连接 — 由 SettingsDialog 在面板下方作为独立分组沉底渲染。
 */

import type { ComponentProps } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { AiSettings } from "@md-editor/ai";
import type { AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";
import {
  settingsDescriptionClassName,
  settingsModuleClassName,
  settingsSectionTitleClassName,
} from "@md-editor/app-ui/settings";
import type { LocalAiModelCommandStatus, SystemSpecs } from "../../app/ai/local-ai-model";
import type { LocalAiRuntimeStatus } from "../../app/ai/local-ai-runtime-state";
import {
  EMPTY_LOCAL_AI_DATA_SUMMARY,
  type LocalAiDataSummary,
} from "../../app/ai/local-ai-data-summary";
import type { AiEngineToggleSource } from "../../app/ai/ai-settings-beam-types";
import { AiCapabilitiesSection } from "./AiCapabilitiesSection";
import { CloudAiEngineCard } from "./CloudAiEngineCard";
import { LocalAiEngineCard } from "./LocalAiEngineCard";
import { McpBridgeSettings } from "./McpBridgeSettings";

export function AiSettingsTab({
  mcp,
  ...ai
}: AiSettingsPanelProps & { readonly mcp: ComponentProps<typeof McpBridgeSettings> }) {
  return (
    <>
      <AiSettingsPanel {...ai} />
      {/* 本地 MCP 与 AI 提供商、密钥和本地模型开关无关。 */}
      <McpBridgeSettings {...mcp} />
    </>
  );
}

export interface AiSettingsPanelProps {
  readonly aiSettingsDraft: AiSettings;
  readonly isLocalModelActionPending: boolean;
  readonly allModelStatuses?: Record<string, LocalAiModelCommandStatus>;
  readonly systemSpecs?: SystemSpecs | null;
  readonly isCheckingModelUpdates?: boolean;
  readonly onChangeAiSettings: (value: AiSettings) => void;
  readonly onDownloadLocalModel: (modelId?: string) => void;
  readonly onCancelLocalModelDownload: (modelId?: string) => void;
  readonly onDeleteLocalModel: (modelId?: string) => void;
  readonly onCheckModelUpdates?: () => void;
  readonly localAiRuntimeStatus?: LocalAiRuntimeStatus | null;
  readonly isLocalRuntimeActionPending?: boolean;
  readonly isCheckingRuntimeUpdate?: boolean;
  readonly isRuntimeAutoDownloading?: boolean;
  readonly onCheckLocalRuntimeUpdate?: () => void;
  readonly onDownloadLocalRuntime?: () => void;
  readonly onCancelLocalRuntimeDownload?: () => void;
  readonly onDeleteLocalRuntime?: () => void;
  readonly onToggleCloudAi?: (enabled: boolean, source: AiEngineToggleSource) => void;
  readonly onToggleLocalAi?: (enabled: boolean, source: AiEngineToggleSource) => void;
  readonly beamTheme?: "light" | "dark";
  readonly cloudBeamTrigger?: AiActivationBeamTrigger | null;
  readonly localBeamTrigger?: AiActivationBeamTrigger | null;
  readonly beamCancelToken?: number;
  readonly onCloudBeamComplete?: (triggerId: string) => void;
  readonly onLocalBeamComplete?: (triggerId: string) => void;
  readonly localDataSummary?: LocalAiDataSummary;
  readonly isClearingLocalData?: boolean;
  readonly onClearLocalData?: () => Promise<void> | void;
}

export function AiSettingsPanel({
  aiSettingsDraft,
  isLocalModelActionPending,
  allModelStatuses = {},
  systemSpecs = null,
  isCheckingModelUpdates = false,
  onChangeAiSettings,
  onDownloadLocalModel,
  onCancelLocalModelDownload,
  onDeleteLocalModel,
  onCheckModelUpdates,
  localAiRuntimeStatus = null,
  isLocalRuntimeActionPending = false,
  isCheckingRuntimeUpdate = false,
  isRuntimeAutoDownloading = false,
  onCheckLocalRuntimeUpdate,
  onDownloadLocalRuntime,
  onCancelLocalRuntimeDownload,
  onDeleteLocalRuntime,
  onToggleCloudAi,
  onToggleLocalAi,
  beamTheme = "light",
  cloudBeamTrigger = null,
  localBeamTrigger = null,
  beamCancelToken = 0,
  onCloudBeamComplete,
  onLocalBeamComplete,
  localDataSummary = EMPTY_LOCAL_AI_DATA_SUMMARY,
  isClearingLocalData = false,
  onClearLocalData,
}: AiSettingsPanelProps) {
  const { t } = useTranslation();

  return (
    <section className={settingsModuleClassName} aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title" className={settingsSectionTitleClassName}>
        {t("settings.ai.title")}
      </h2>
      <p className={settingsDescriptionClassName}>{t("settings.ai.desc")}</p>

      <div className="grid">
        <section aria-labelledby="ai-engines-title" className="grid gap-1">
          <h3 id="ai-engines-title" className={settingsSectionTitleClassName}>
            {t("settings.ai.enginesTitle")}
          </h3>
          <p className={settingsDescriptionClassName}>{t("settings.ai.enginesDesc")}</p>
          <div className="grid gap-3">
            <CloudAiEngineCard
              aiSettingsDraft={aiSettingsDraft}
              onChangeAiSettings={onChangeAiSettings}
              onToggleEnabled={onToggleCloudAi}
              beamTrigger={cloudBeamTrigger}
              beamCancelToken={beamCancelToken}
              beamTheme={beamTheme}
              onBeamComplete={onCloudBeamComplete}
            />
            <LocalAiEngineCard
              aiSettingsDraft={aiSettingsDraft}
              onChangeAiSettings={onChangeAiSettings}
              onToggleEnabled={onToggleLocalAi}
              beamTrigger={localBeamTrigger}
              beamCancelToken={beamCancelToken}
              beamTheme={beamTheme}
              onBeamComplete={onLocalBeamComplete}
              isLocalModelActionPending={isLocalModelActionPending}
              allModelStatuses={allModelStatuses}
              systemSpecs={systemSpecs}
              isCheckingModelUpdates={isCheckingModelUpdates}
              onDownloadLocalModel={onDownloadLocalModel}
              onCancelLocalModelDownload={onCancelLocalModelDownload}
              onDeleteLocalModel={onDeleteLocalModel}
              onCheckModelUpdates={onCheckModelUpdates}
              localAiRuntimeStatus={localAiRuntimeStatus}
              isLocalRuntimeActionPending={isLocalRuntimeActionPending}
              isCheckingRuntimeUpdate={isCheckingRuntimeUpdate}
              isRuntimeAutoDownloading={isRuntimeAutoDownloading}
              onCheckLocalRuntimeUpdate={onCheckLocalRuntimeUpdate}
              onDownloadLocalRuntime={onDownloadLocalRuntime}
              onCancelLocalRuntimeDownload={onCancelLocalRuntimeDownload}
              onDeleteLocalRuntime={onDeleteLocalRuntime}
              localDataSummary={localDataSummary}
              isClearingLocalData={isClearingLocalData}
              onClearLocalData={onClearLocalData ?? (() => undefined)}
            />
          </div>
        </section>

        <AiCapabilitiesSection
          aiSettingsDraft={aiSettingsDraft}
          onChangeAiSettings={onChangeAiSettings}
        />
      </div>
    </section>
  );
}
