import { Suspense, lazy, useMemo, useState } from "react";
import {
  CheckCircleIcon,
  CpuChipIcon,
  ExclamationCircleIcon,
  LockClosedIcon,
  ArrowDownTrayIcon,
  TagIcon,
  CircleStackIcon,
} from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  AI_URL_PRESETS,
  applyAiUrlPreset,
  updateAiEndpoint,
  type AiProtocolId,
  type AiSettings,
} from "@md-editor/ai";
import { desktopAiService } from "../../app/ai/desktop-ai-service";
import {
  BUILTIN_LOCAL_MODELS,
  formatSystemSpecsLabel,
  getRecommendedModelId,
  type LocalAiModelCommandStatus,
  type SystemSpecs,
} from "../../app/ai/local-ai-model";
import { isLocalAiRuntimeReady, type LocalAiRuntimeStatus } from "../../app/ai/local-ai-runtime";
// 本地推理运行时卡片按需加载，避免把安装对话框与状态 UI 压入首屏主包。
const LocalAiRuntimeCard = lazy(() =>
  import("./LocalAiRuntimeCard").then((module) => ({ default: module.LocalAiRuntimeCard })),
);
import {
  formatByteSize,
  isRemoteAiProvider,
  providerEndpointPlaceholder,
  providerModelPlaceholder,
  readAiProvider,
  updateAiFeature,
  updateAiProvider,
} from "./settingsUtils";
import {
  SettingsCheckboxSwitch,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldControlClassName,
  settingsFieldLabelClassName,
  settingsFieldRowClassName,
  settingsInputClassName,
  settingsModuleClassName,
  settingsPrimarySmallButtonClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";

interface AiSettingsPanelProps {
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
  readonly onCheckLocalRuntimeUpdate?: () => void;
  readonly onDownloadLocalRuntime?: () => void;
  readonly onCancelLocalRuntimeDownload?: () => void;
  readonly onDeleteLocalRuntime?: () => void;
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
  onCheckLocalRuntimeUpdate,
  onDownloadLocalRuntime,
  onCancelLocalRuntimeDownload,
  onDeleteLocalRuntime,
}: AiSettingsPanelProps) {
  const { t } = useTranslation();
  const hasDownloadedModel =
    aiSettingsDraft.localModel.status === "available" ||
    Object.values(allModelStatuses).some((status) => status.status === "available");
  return (
    <section className={settingsModuleClassName} aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title" className={settingsSectionTitleClassName}>
        {t("settings.ai.title")}
      </h2>
      <p className={settingsDescriptionClassName}>{t("settings.ai.desc")}</p>
      <div className="grid gap-4">
        <div className={settingsCardClassName}>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
              {t("settings.ai.featureEditing")}
            </span>
            <SettingsCheckboxSwitch
              checked={aiSettingsDraft.features.editing}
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
              onChange={(checked) =>
                onChangeAiSettings(updateAiFeature(aiSettingsDraft, "continuation", checked))
              }
            />
          </label>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("settings.ai.featureBackgroundProcessing")}
              </span>
              <span
                id="ai-background-processing-description"
                className={`block ${settingsRowDescClassName}`}
              >
                {t("settings.ai.backgroundProcessingDesc")}
              </span>
            </span>
            <SettingsCheckboxSwitch
              checked={aiSettingsDraft.features.backgroundProcessing}
              ariaDescribedBy="ai-background-processing-description"
              onChange={(checked) =>
                onChangeAiSettings(
                  updateAiFeature(aiSettingsDraft, "backgroundProcessing", checked),
                )
              }
            />
          </label>
          <label className={settingsFieldRowClassName}>
            <span className={settingsFieldLabelClassName}>{t("settings.ai.protocol")}</span>
            <span className={settingsFieldControlClassName}>
              <select
                className={settingsInputClassName}
                value={aiSettingsDraft.provider}
                onChange={(event) =>
                  onChangeAiSettings(
                    updateAiProvider(aiSettingsDraft, readAiProvider(event.target.value)),
                  )
                }
              >
                <option value="openai">{t("settings.ai.protocolOpenAi")}</option>
                <option value="anthropic">{t("settings.ai.protocolAnthropic")}</option>
                <option value="google">{t("settings.ai.protocolGoogle")}</option>
                <option value="local">{t("settings.ai.protocolLocal")}</option>
              </select>
            </span>
          </label>
        </div>

        {isRemoteAiProvider(aiSettingsDraft.provider) ? (
          <RemoteAiSettings
            aiSettingsDraft={aiSettingsDraft}
            onChangeAiSettings={onChangeAiSettings}
          />
        ) : (
          <LocalAiSettings
            aiSettingsDraft={aiSettingsDraft}
            isLocalModelActionPending={isLocalModelActionPending}
            allModelStatuses={allModelStatuses}
            systemSpecs={systemSpecs}
            isCheckingModelUpdates={isCheckingModelUpdates}
            localAiRuntimeStatus={localAiRuntimeStatus}
            onChangeAiSettings={onChangeAiSettings}
            onDownloadLocalModel={onDownloadLocalModel}
            onCancelLocalModelDownload={onCancelLocalModelDownload}
            onDeleteLocalModel={onDeleteLocalModel}
            onCheckModelUpdates={onCheckModelUpdates}
          />
        )}
        {/* 本地推理运行时按需组件安装卡片：只出现在 AI 设置页，不进入外部插件体系 */}
        <Suspense fallback={null}>
          <LocalAiRuntimeCard
            status={localAiRuntimeStatus}
            busy={isLocalRuntimeActionPending}
            isCheckingUpdate={isCheckingRuntimeUpdate}
            hasDownloadedModel={hasDownloadedModel}
            onCheckUpdate={onCheckLocalRuntimeUpdate}
            onDownload={onDownloadLocalRuntime}
            onCancelDownload={onCancelLocalRuntimeDownload}
            onDelete={onDeleteLocalRuntime}
          />
        </Suspense>
      </div>
    </section>
  );
}

function RemoteAiSettings({
  aiSettingsDraft,
  onChangeAiSettings,
}: Pick<AiSettingsPanelProps, "aiSettingsDraft" | "onChangeAiSettings">) {
  const { t } = useTranslation();
  const [testState, setTestState] = useState<{
    status: "idle" | "testing" | "success" | "error";
    message: string;
  }>({ status: "idle", message: "" });

  const activeProtocol: AiProtocolId =
    aiSettingsDraft.provider === "local" ? "openai" : aiSettingsDraft.provider;
  const currentEndpoint = aiSettingsDraft.endpoints[activeProtocol];

  const handleTestConnection = async () => {
    setTestState({ status: "testing", message: t("settings.ai.testingConnection") });
    try {
      const result = await desktopAiService.testConnection(aiSettingsDraft);
      if (result.ok) {
        setTestState({
          status: "success",
          message: `连接成功 (延迟: ${result.latencyMs ?? 0}ms)`,
        });
      } else {
        setTestState({
          status: "error",
          message: result.message || "连接失败",
        });
      }
    } catch (error) {
      setTestState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return (
    <div className={settingsCardClassName}>
      {/* 快速预设药丸按钮 */}
      <div className={settingsFieldRowClassName}>
        <span className={settingsFieldLabelClassName}>{t("settings.ai.presets")}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {AI_URL_PRESETS.map((preset) => {
            const isPresetActive =
              aiSettingsDraft.provider === preset.protocol &&
              currentEndpoint.baseUrl === preset.baseUrl;
            return (
              <button
                key={preset.id}
                type="button"
                className={`rounded-full border-0 px-2.5 py-1 text-[11.5px] font-medium transition-[background-color,color,transform] duration-150 active:scale-[0.97] ${
                  isPresetActive
                    ? "bg-[var(--theme-primary-fill)] text-white"
                    : "bg-[var(--theme-control-hover)] text-[var(--theme-title)] hover:bg-[var(--theme-control-active)]"
                }`}
                onClick={() => {
                  onChangeAiSettings(applyAiUrlPreset(aiSettingsDraft, preset.id));
                  setTestState({ status: "idle", message: "" });
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Endpoint (Base URL) */}
      <label className={settingsFieldRowClassName}>
        <span className="min-w-0 flex-1">
          <span className={settingsFieldLabelClassName}>{t("settings.ai.baseUrl")}</span>
          <span className={`block ${settingsRowDescClassName}`}>
            {t("settings.ai.customBaseUrlHint")}
          </span>
        </span>
        <span className={settingsFieldControlClassName}>
          <input
            className={settingsInputClassName}
            value={currentEndpoint.baseUrl}
            onChange={(event) => {
              onChangeAiSettings(
                updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                  baseUrl: event.target.value,
                }),
              );
              setTestState({ status: "idle", message: "" });
            }}
            placeholder={providerEndpointPlaceholder(aiSettingsDraft.provider)}
            spellCheck={false}
          />
        </span>
      </label>

      {/* Model */}
      <label className={settingsFieldRowClassName}>
        <span className={settingsFieldLabelClassName}>{t("settings.ai.model")}</span>
        <span className={settingsFieldControlClassName}>
          <input
            className={settingsInputClassName}
            value={currentEndpoint.model}
            onChange={(event) => {
              onChangeAiSettings(
                updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                  model: event.target.value,
                }),
              );
              setTestState({ status: "idle", message: "" });
            }}
            placeholder={providerModelPlaceholder(aiSettingsDraft.provider)}
            spellCheck={false}
          />
        </span>
      </label>

      {/* API Key */}
      <label className={settingsFieldRowClassName}>
        <span className={settingsFieldLabelClassName}>{t("settings.ai.apiKey")}</span>
        <span className={settingsFieldControlClassName}>
          <input
            type="password"
            className={settingsInputClassName}
            value={currentEndpoint.apiKey}
            onChange={(event) => {
              onChangeAiSettings(
                updateAiEndpoint(aiSettingsDraft, activeProtocol, {
                  apiKey: event.target.value,
                }),
              );
              setTestState({ status: "idle", message: "" });
            }}
            placeholder="sk-..."
            spellCheck={false}
          />
        </span>
      </label>

      {/* 测试连接按钮与反馈 */}
      <div className={settingsRowClassName}>
        <div className="min-w-0 flex-1">
          {testState.status === "success" ? (
            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--theme-tip)]">
              <CheckCircleIcon className="size-4 shrink-0" aria-hidden="true" />
              {testState.message}
            </span>
          ) : testState.status === "error" ? (
            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--theme-danger-text)]">
              <ExclamationCircleIcon className="size-4 shrink-0" aria-hidden="true" />
              {testState.message}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className={settingsSmallButtonClassName}
          onClick={handleTestConnection}
          disabled={testState.status === "testing"}
        >
          {testState.status === "testing"
            ? t("settings.ai.testingConnection")
            : t("settings.ai.testConnection")}
        </button>
      </div>
    </div>
  );
}

interface LocalAiSettingsProps extends Pick<
  AiSettingsPanelProps,
  | "aiSettingsDraft"
  | "isLocalModelActionPending"
  | "allModelStatuses"
  | "systemSpecs"
  | "isCheckingModelUpdates"
  | "onChangeAiSettings"
  | "onDownloadLocalModel"
  | "onCancelLocalModelDownload"
  | "onDeleteLocalModel"
  | "onCheckModelUpdates"
  | "localAiRuntimeStatus"
> {}

function LocalAiSettings({
  aiSettingsDraft,
  isLocalModelActionPending,
  allModelStatuses = {},
  systemSpecs = null,
  isCheckingModelUpdates = false,
  localAiRuntimeStatus = null,
  onChangeAiSettings,
  onDownloadLocalModel,
  onCancelLocalModelDownload,
  onDeleteLocalModel,
  onCheckModelUpdates,
}: LocalAiSettingsProps) {
  const { t } = useTranslation();
  const runtimeReady = isLocalAiRuntimeReady(localAiRuntimeStatus);
  const hasDownloadedModel =
    aiSettingsDraft.localModel.status === "available" ||
    Object.values(allModelStatuses).some((status) => status.status === "available");
  const recommendedId = getRecommendedModelId(systemSpecs);
  // 动态模型目录：以后端 catalog（远程 manifest）返回的档位为准，
  // 内置目录只用于兜底排序与缺失元数据，不再作为渲染的唯一来源。
  const catalogCards = useMemo(() => buildModelCatalogCards(allModelStatuses), [allModelStatuses]);
  const modelCards =
    catalogCards.length > 0 ? catalogCards : builtinFallbackCards(allModelStatuses);
  const recommendedTierName =
    modelCards.find((card) => card.id === recommendedId)?.displayName ?? "Standard (1.5B)";

  return (
    <div className="grid gap-4">
      {/* 硬件概览与智能推荐卡片 */}
      <div
        className={`${settingsCardClassName} flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <CpuChipIcon className="size-4 shrink-0 text-[var(--theme-muted)]" aria-hidden="true" />
          <div className="min-w-0">
            <span className="text-[12px] font-medium text-[var(--theme-title)]">
              {formatSystemSpecsLabel(systemSpecs)}
            </span>
            <p className="m-0 text-[11px] text-[var(--theme-muted)]">
              {t("settings.ai.hardwareSpecs")}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center rounded-full bg-[var(--theme-primary-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--theme-primary)]">
            {t("settings.ai.recommendedTier", { tier: recommendedTierName })}
          </span>
          {onCheckModelUpdates ? (
            <button
              type="button"
              className={settingsSmallButtonClassName}
              onClick={onCheckModelUpdates}
              disabled={isCheckingModelUpdates || isLocalModelActionPending}
            >
              {isCheckingModelUpdates
                ? t("settings.ai.checkingUpdates")
                : t("settings.ai.checkUpdates")}
            </button>
          ) : null}
        </div>
      </div>

      {localAiRuntimeStatus && !runtimeReady && hasDownloadedModel ? (
        <div
          className={`${settingsCardClassName} flex flex-wrap items-center justify-between gap-3 px-3.5 py-3`}
          role="status"
          data-local-ai-runtime-notice
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <ExclamationCircleIcon
              className="mt-0.5 size-4 shrink-0 text-[var(--theme-primary)]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="m-0 text-[12px] leading-[1.5] text-[var(--theme-text)]">
                {t("settings.ai.localRuntime.splitNotice")}
              </p>
            </div>
          </div>
          <button
            type="button"
            className={settingsSmallButtonClassName}
            onClick={scrollToRuntimeCard}
          >
            {t("settings.ai.localRuntime.scrollToRuntimeAction")}
          </button>
        </div>
      ) : null}

      {/* 动态模型档位选择卡片网格（来源：后端 Model Catalog，内置目录仅兜底） */}
      <div className="grid grid-cols-3 gap-3 max-[980px]:grid-cols-2 max-[640px]:grid-cols-1">
        {modelCards.map((descriptor) => {
          const status = allModelStatuses[descriptor.id] || {
            modelId: descriptor.id,
            displayName: descriptor.displayName,
            description: descriptor.description,
            tier: descriptor.tier,
            isRecommended: descriptor.isRecommended,
            version: null,
            latestVersion: null,
            hasUpdate: false,
            status: "not-downloaded",
            downloadedBytes: 0,
            totalBytes: descriptor.downloadSizeBytes,
            error: null,
            isAvailableTier: descriptor.isAvailable,
            path: null,
            enabled: aiSettingsDraft.localModel.enabled,
          };

          const isSelected = aiSettingsDraft.localModel.modelId === descriptor.id;
          const isRecommended = descriptor.isRecommended || descriptor.id === recommendedId;
          const isBusy =
            isLocalModelActionPending ||
            status.status === "downloading" ||
            status.status === "verifying";
          const isDownloading = status.status === "downloading";
          const isVerifying = status.status === "verifying";
          const isAvailable = status.status === "available";
          const hasUpdate = status.hasUpdate;
          const isEnabled = isAvailable && isSelected && aiSettingsDraft.localModel.enabled;

          const progressPercent =
            status.totalBytes > 0
              ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
              : 0;

          return (
            <div
              key={descriptor.id}
              onClick={() => {
                if (!descriptor.isAvailable || !isAvailable) return;
                onChangeAiSettings({
                  ...aiSettingsDraft,
                  localModel: {
                    ...aiSettingsDraft.localModel,
                    enabled: true,
                    modelId: descriptor.id,
                    version: status.version,
                    latestVersion: status.latestVersion,
                    hasUpdate: status.hasUpdate,
                    status: status.status,
                    downloadedBytes: status.downloadedBytes,
                    totalBytes: status.totalBytes,
                    error: status.error,
                  },
                });
              }}
              className={`relative flex flex-col justify-between rounded-xl p-3.5 transition-[background-color,box-shadow] ${
                !descriptor.isAvailable
                  ? "border border-dashed border-[var(--theme-hairline)] bg-[var(--theme-card-bg)]/50 opacity-70"
                  : isEnabled
                    ? "bg-[var(--theme-card-bg)] shadow-[0_0_0_1.5px_var(--theme-primary),0_2px_8px_rgba(0,0,0,0.04)]"
                    : "cursor-pointer bg-[var(--theme-card-bg)] shadow-[0_0_0_0.5px_var(--theme-hairline),0_1px_3px_rgba(0,0,0,0.03)] hover:bg-[var(--theme-surface)]"
              }`}
            >
              <div>
                {/* 头部：名称 + 徽标 + 开关 */}
                <div className="mb-2 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[13px] font-medium text-[var(--theme-title)] truncate">
                      {descriptor.displayName}
                    </span>
                    {isRecommended ? (
                      <span className="shrink-0 rounded bg-[var(--theme-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--theme-primary)]">
                        {t("settings.ai.recommendedBadge")}
                      </span>
                    ) : null}
                    {!descriptor.isAvailable ? (
                      <span className="shrink-0 rounded bg-[var(--theme-chrome)] px-1.5 py-0.5 text-[10px] text-[var(--theme-muted)]">
                        {t("settings.ai.comingSoon")}
                      </span>
                    ) : null}
                    {hasUpdate ? (
                      <span className="shrink-0 rounded bg-[var(--theme-primary-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--theme-primary)]">
                        {status.latestVersion
                          ? t("settings.ai.newVersion", {
                              version: formatModelVersionTag(status.latestVersion) ?? "",
                            })
                          : t("settings.ai.hasUpdate")}
                      </span>
                    ) : null}
                  </div>

                  {isAvailable ? (
                    <label
                      className="relative inline-flex cursor-pointer items-center gap-1.5 shrink-0"
                      title={isEnabled ? t("settings.ai.enabled") : t("settings.ai.disabled")}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span
                        className={`text-[11px] font-medium transition-colors ${
                          isEnabled ? "text-[var(--theme-primary)]" : "text-[var(--theme-muted)]"
                        }`}
                      >
                        {isEnabled ? t("settings.ai.enabled") : t("settings.ai.disabled")}
                      </span>
                      <input
                        type="checkbox"
                        className="peer sr-only"
                        checked={isEnabled}
                        disabled={isBusy}
                        onChange={(e) => {
                          e.stopPropagation();
                          if (e.target.checked) {
                            onChangeAiSettings({
                              ...aiSettingsDraft,
                              localModel: {
                                ...aiSettingsDraft.localModel,
                                enabled: true,
                                modelId: descriptor.id,
                                version: status.version,
                                latestVersion: status.latestVersion,
                                hasUpdate: status.hasUpdate,
                                status: status.status,
                                downloadedBytes: status.downloadedBytes,
                                totalBytes: status.totalBytes,
                                error: status.error,
                              },
                            });
                          } else {
                            onChangeAiSettings({
                              ...aiSettingsDraft,
                              localModel: {
                                ...aiSettingsDraft.localModel,
                                enabled: false,
                              },
                            });
                          }
                        }}
                      />
                      <div className="relative h-4 w-7 rounded-full bg-[var(--theme-border)] transition-colors duration-200 peer-checked:bg-[var(--theme-primary)] peer-focus:outline-none after:absolute after:left-[2px] after:top-[2px] after:size-3 after:rounded-full after:bg-white after:shadow-sm after:transition-transform after:content-[''] peer-checked:after:translate-x-3 peer-disabled:opacity-50" />
                    </label>
                  ) : null}
                </div>

                {/* 描述 */}
                <p className="mb-2 text-[11px] leading-relaxed text-[var(--theme-muted)] min-h-[32px]">
                  {descriptor.description}
                </p>

                {/* 元数据标签 */}
                <div className="mb-3 flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] text-[var(--theme-muted)]">
                  {descriptor.downloadSizeBytes > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <ArrowDownTrayIcon className="size-4 shrink-0" aria-hidden="true" />
                      {formatByteSize(descriptor.downloadSizeBytes)}
                    </span>
                  ) : null}
                  {descriptor.recommendedMemoryGb > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <CircleStackIcon className="size-4 shrink-0" aria-hidden="true" />
                      {t("settings.ai.memoryRequirement", { gb: descriptor.recommendedMemoryGb })}
                    </span>
                  ) : null}
                  {status.version ? (
                    <span className="inline-flex items-center gap-1">
                      <TagIcon className="size-4 shrink-0" aria-hidden="true" />
                      {formatModelVersionTag(status.version)}
                    </span>
                  ) : null}
                </div>
              </div>

              {/* 底部：状态与操作按钮 */}
              <div className="mt-2 border-t border-[var(--theme-border)]/60 pt-2.5">
                {isDownloading ? (
                  <div className="grid gap-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-[var(--theme-primary)]">
                        {status.version || hasUpdate
                          ? t("settings.ai.updatingModel")
                          : t("settings.ai.modelDownloading", { progress: progressPercent })}
                      </span>
                      <span className="text-[10px] text-[var(--theme-muted)]">
                        {progressPercent}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--theme-border)]">
                      <div
                        className="h-full bg-[var(--theme-primary)] transition-[width] duration-200 motion-reduce:transition-none"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[var(--theme-muted)]">
                      <span>
                        {formatByteSize(status.downloadedBytes)} /{" "}
                        {formatByteSize(status.totalBytes)}
                      </span>
                      <button
                        type="button"
                        className="text-[11px] text-red-500 hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          onCancelLocalModelDownload(descriptor.id);
                        }}
                      >
                        {status.version || hasUpdate
                          ? t("settings.ai.cancelUpdate")
                          : t("settings.ai.cancelDownload")}
                      </button>
                    </div>
                  </div>
                ) : isVerifying ? (
                  <div className="flex items-center justify-center py-1 text-[11px] text-[var(--theme-muted)]">
                    <span>
                      {status.version || hasUpdate
                        ? t("settings.ai.verifyingUpdate")
                        : t("settings.ai.verifying")}
                    </span>
                  </div>
                ) : !descriptor.isAvailable ? (
                  <button
                    type="button"
                    disabled
                    className="w-full rounded-lg border border-[var(--theme-border)] py-1 text-center text-xs text-[var(--theme-muted)] opacity-60"
                  >
                    {t("settings.ai.comingSoon")}
                  </button>
                ) : isAvailable ? (
                  <div className="flex items-center justify-between gap-1.5">
                    {hasUpdate ? (
                      <button
                        type="button"
                        className={`${settingsPrimarySmallButtonClassName} flex-1`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownloadLocalModel(descriptor.id);
                        }}
                        disabled={isBusy}
                      >
                        {t("settings.ai.updateModel")}
                      </button>
                    ) : (
                      <div className="flex items-center gap-1 text-[11px]">
                        {isEnabled ? (
                          <span className="font-medium text-[var(--theme-primary)]">
                            {t("settings.ai.modelActive")}
                          </span>
                        ) : (
                          <span className="text-[var(--theme-muted)]">
                            {t("settings.ai.modelReady")}
                          </span>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      className="ml-auto h-8 rounded-lg border-0 bg-[var(--theme-control-hover)] px-2.5 text-xs text-[var(--theme-muted)] transition-colors hover:bg-[var(--theme-danger-bg)] hover:text-[var(--theme-danger-text)] disabled:opacity-55"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteLocalModel(descriptor.id);
                      }}
                      disabled={isBusy}
                    >
                      {t("common.delete")}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={`${settingsSmallButtonClassName} w-full`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDownloadLocalModel(descriptor.id);
                    }}
                    disabled={isBusy}
                  >
                    {status.status === "failed"
                      ? t("settings.ai.retryDownload")
                      : t("settings.ai.downloadModel")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="m-0 inline-flex items-center gap-1 text-[11px] text-[var(--theme-muted)]">
        <LockClosedIcon className="size-4 shrink-0" aria-hidden="true" />
        {t("settings.ai.privacyNotice")}
      </p>
    </div>
  );
}

function scrollToRuntimeCard() {
  const card = document.getElementById("local-ai-runtime-card");
  if (card && typeof card.scrollIntoView === "function") {
    card.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function formatModelVersionTag(version: string | null | undefined): string | null {
  if (!version) return null;
  const clean = version.trim();
  if (!clean) return null;
  return clean.startsWith("v") || clean.startsWith("V") ? clean : `v${clean}`;
}

// ---------------------------------------------------------------------------
// 动态模型目录渲染辅助
// ---------------------------------------------------------------------------

interface LocalModelCatalogCard {
  readonly id: string;
  readonly tier: "lite" | "standard" | "pro";
  readonly displayName: string;
  readonly description: string;
  readonly isAvailable: boolean;
  readonly isRecommended: boolean;
  readonly downloadSizeBytes: number;
  readonly recommendedMemoryGb: number;
}

const TIER_ORDER: Record<string, number> = { lite: 0, standard: 1, pro: 2 };

/** 以后端（远程 manifest）返回的状态为主构建动态卡片；后端元数据缺失时用内置目录补齐展示字段。 */
function buildModelCatalogCards(
  allModelStatuses: Record<string, LocalAiModelCommandStatus>,
): LocalModelCatalogCard[] {
  return Object.values(allModelStatuses)
    .filter((status) => status && status.modelId)
    .map((status) => {
      const builtin = BUILTIN_LOCAL_MODELS.find((model) => model.id === status.modelId);
      const rawDescription = status.description?.trim();
      const isCorruptedDesc =
        !rawDescription ||
        rawDescription.includes("任务专用 LoRA") ||
        rawDescription.includes("LoRA Adapter");
      return {
        id: status.modelId,
        tier: status.tier,
        displayName: status.displayName || builtin?.displayName || status.modelId,
        description: isCorruptedDesc
          ? builtin?.description || status.displayName || ""
          : rawDescription,
        isAvailable: status.isAvailableTier !== false,
        isRecommended: status.isRecommended,
        downloadSizeBytes: status.totalBytes || builtin?.downloadSizeBytes || 0,
        recommendedMemoryGb: builtin?.recommendedMemoryGb ?? 0,
      };
    })
    .toSorted((a, b) => (TIER_ORDER[a.tier] ?? 99) - (TIER_ORDER[b.tier] ?? 99));
}

/** 后端 catalog 尚未返回时，用内置目录渲染兜底（离线/加载中）。 */
function builtinFallbackCards(
  allModelStatuses: Record<string, LocalAiModelCommandStatus>,
): LocalModelCatalogCard[] {
  return BUILTIN_LOCAL_MODELS.map((model) => {
    const status = allModelStatuses[model.id];
    const rawDescription = status?.description?.trim();
    const isCorruptedDesc =
      !rawDescription ||
      rawDescription.includes("任务专用 LoRA") ||
      rawDescription.includes("LoRA Adapter");
    return {
      id: model.id,
      tier: model.tier,
      displayName: status?.displayName || model.displayName,
      description: isCorruptedDesc ? model.description : rawDescription,
      isAvailable: model.isAvailable && status?.isAvailableTier !== false,
      isRecommended: status?.isRecommended ?? false,
      downloadSizeBytes: status?.totalBytes || model.downloadSizeBytes,
      recommendedMemoryGb: model.recommendedMemoryGb,
    };
  });
}
