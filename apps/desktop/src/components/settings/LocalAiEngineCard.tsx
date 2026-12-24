/**
 * @file LocalAiEngineCard.tsx
 * @description 本地 AI 引擎卡片：独立开关 + 运行时段 / 模型单选格 / 写作偏好三段 + 关闭态数据清理条。
 */

import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "@md-editor/i18n";
import { STANDARD_LOCAL_MODEL_ID, updateLocalAiEnabled, type AiSettings } from "@md-editor/ai";
import { AiActivationBeamOverlay, type AiActivationBeamTrigger } from "@md-editor/app-ui/ai-beam";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsFieldLabelClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsRowDividerClassName,
} from "@md-editor/app-ui/settings";
import type { LocalAiModelCommandStatus, SystemSpecs } from "../../app/ai/local-ai-model";
import { isLocalAiRuntimeReady } from "../../app/ai/local-ai-runtime-ready";
import type { LocalAiRuntimeStatus } from "../../app/ai/local-ai-runtime-state";
import type { LocalAiDataSummary } from "../../app/ai/local-ai-data-summary";
import type { AiEngineToggleSource } from "../../app/ai/ai-settings-beam-types";
import { createTrustedPointerGestureTracker } from "../../app/haptic/pointer-gesture";
import { CollapsibleReveal } from "./CollapsibleReveal";
import { LocalDataCleanupBar } from "./LocalDataCleanupBar";
import { LocalModelGrid } from "./LocalModelGrid";
import { LocalRuntimeCompactBar } from "./LocalRuntimeCompactBar";

const StyleLearningSettings = lazy(() =>
  import("./style-learning/StyleLearningSettings").then((module) => ({
    default: module.StyleLearningSettings,
  })),
);

export interface LocalAiEngineCardProps {
  readonly aiSettingsDraft: AiSettings;
  readonly onChangeAiSettings: (value: AiSettings) => void;
  readonly onToggleEnabled?: (enabled: boolean, source: AiEngineToggleSource) => void;
  readonly beamTrigger?: AiActivationBeamTrigger | null;
  readonly beamCancelToken?: number;
  readonly beamTheme?: "light" | "dark";
  readonly onBeamComplete?: (triggerId: string) => void;
  readonly isLocalModelActionPending: boolean;
  readonly allModelStatuses?: Record<string, LocalAiModelCommandStatus>;
  readonly systemSpecs?: SystemSpecs | null;
  readonly isCheckingModelUpdates?: boolean;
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
  readonly localDataSummary: LocalAiDataSummary;
  readonly isClearingLocalData?: boolean;
  readonly onClearLocalData: () => Promise<void> | void;
}

export function LocalAiEngineCard({
  aiSettingsDraft,
  onChangeAiSettings,
  onToggleEnabled,
  beamTrigger = null,
  beamCancelToken = 0,
  beamTheme = "light",
  onBeamComplete,
  isLocalModelActionPending,
  allModelStatuses = {},
  systemSpecs = null,
  isCheckingModelUpdates = false,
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
  localDataSummary,
  isClearingLocalData = false,
  onClearLocalData,
}: LocalAiEngineCardProps) {
  const { t } = useTranslation();
  const cardRef = useRef<HTMLElement | null>(null);
  const switchRef = useRef<HTMLSpanElement | null>(null);
  const pointerGestureRef = useRef(createTrustedPointerGestureTracker());
  useEffect(() => {
    const cancelGesture = () => pointerGestureRef.current.cancel();
    window.addEventListener("blur", cancelGesture);
    return () => window.removeEventListener("blur", cancelGesture);
  }, []);
  const localEnabled = aiSettingsDraft.localModel.enabled;

  const runtimeReady = localAiRuntimeStatus
    ? isLocalAiRuntimeReady(localAiRuntimeStatus)
    : undefined;
  const hasDownloadedModel = useMemo(() => {
    if (aiSettingsDraft.localModel.status === "available") return true;
    return Object.values(allModelStatuses).some((status) => status.status === "available");
  }, [aiSettingsDraft.localModel.status, allModelStatuses]);
  const standardModelReady =
    allModelStatuses[STANDARD_LOCAL_MODEL_ID]?.status === "available" ||
    (aiSettingsDraft.localModel.modelId === STANDARD_LOCAL_MODEL_ID &&
      aiSettingsDraft.localModel.status === "available");

  const showFirstInstallHint = !localEnabled && localAiRuntimeStatus?.status === "not-installed";
  const showLocalDataBar = !localEnabled && localDataSummary.hasData;

  const handleToggle = (checked: boolean) => {
    // 0→1 成功路径才消费可信指针手势；关闭路径只清理残留，不携带 trusted 标记。
    const trustedPointerClick = checked && pointerGestureRef.current.consume();
    if (!checked) pointerGestureRef.current.cancel();
    if (onToggleEnabled) {
      onToggleEnabled(checked, {
        switchElement: switchRef.current,
        cardElement: cardRef.current,
        trustedPointerClick,
      });
      return;
    }
    onChangeAiSettings(updateLocalAiEnabled(aiSettingsDraft, checked));
  };

  return (
    <section
      ref={cardRef}
      data-ai-engine-card="local"
      className={`${settingsCardClassName} relative`}
      aria-labelledby="local-ai-engine-title"
    >
      <label
        className={`${settingsRowClassName} cursor-pointer`}
        onPointerDown={(event) => {
          const nativeEvent = event.nativeEvent;
          pointerGestureRef.current.recordPointerDown(
            nativeEvent.isTrusted,
            nativeEvent.button,
            nativeEvent.isPrimary,
          );
        }}
        onClickCapture={(event) => {
          pointerGestureRef.current.recordClick(
            event.nativeEvent.isTrusted,
            event.nativeEvent.detail,
          );
        }}
        onKeyDownCapture={() => pointerGestureRef.current.cancel()}
        onPointerCancel={() => pointerGestureRef.current.cancel()}
        onPointerLeave={() => pointerGestureRef.current.cancel()}
        onBlur={() => pointerGestureRef.current.recordBlur()}
      >
        <span className="min-w-0 flex-1">
          <span id="local-ai-engine-title" className={settingsFieldLabelClassName}>
            {t("settings.ai.localTitle")}
          </span>
          <span className={`block ${settingsRowDescClassName}`}>{t("settings.ai.localDesc")}</span>
          {showFirstInstallHint ? (
            <span
              className={`block ${settingsRowDescClassName}`}
              data-testid="local-ai-first-install-hint"
            >
              {t("settings.ai.localFirstInstallHint")}
            </span>
          ) : null}
        </span>
        <span ref={switchRef} className="inline-flex shrink-0 items-center">
          <SettingsCheckboxSwitch
            checked={localEnabled}
            onChange={handleToggle}
            testId="ai-local-toggle"
          />
        </span>
      </label>

      <CollapsibleReveal open={localEnabled} className={settingsRowDividerClassName}>
        <div className="grid">
          <LocalRuntimeCompactBar
            status={localAiRuntimeStatus}
            busy={isLocalRuntimeActionPending}
            isCheckingUpdate={isCheckingRuntimeUpdate}
            isAutoDownloading={isRuntimeAutoDownloading}
            hasDownloadedModel={hasDownloadedModel}
            onCheckUpdate={onCheckLocalRuntimeUpdate}
            onDownload={onDownloadLocalRuntime}
            onCancelDownload={onCancelLocalRuntimeDownload}
            onDelete={onDeleteLocalRuntime}
          />

          <div className={settingsRowDividerClassName}>
            <LocalModelGrid
              aiSettingsDraft={aiSettingsDraft}
              allModelStatuses={allModelStatuses}
              systemSpecs={systemSpecs}
              isLocalModelActionPending={isLocalModelActionPending}
              isCheckingModelUpdates={isCheckingModelUpdates}
              onChangeAiSettings={onChangeAiSettings}
              onDownloadLocalModel={onDownloadLocalModel}
              onCancelLocalModelDownload={onCancelLocalModelDownload}
              onDeleteLocalModel={onDeleteLocalModel}
              onCheckModelUpdates={onCheckModelUpdates}
            />
          </div>

          <div className={settingsRowDividerClassName}>
            {localEnabled ? (
              <Suspense fallback={null}>
                <StyleLearningSettings
                  aiSettingsDraft={aiSettingsDraft}
                  onChangeAiSettings={onChangeAiSettings}
                  standardModelReady={standardModelReady}
                  runtimeReady={runtimeReady}
                  onDownloadStandardModel={(modelId) => onDownloadLocalModel(modelId)}
                />
              </Suspense>
            ) : null}
          </div>
        </div>
      </CollapsibleReveal>

      <LocalDataCleanupBar
        open={showLocalDataBar}
        summary={localDataSummary}
        isClearing={isClearingLocalData}
        onClear={onClearLocalData}
      />

      <AiActivationBeamOverlay
        trigger={beamTrigger}
        cancelToken={beamCancelToken}
        theme={beamTheme}
        onComplete={onBeamComplete}
      />
    </section>
  );
}
