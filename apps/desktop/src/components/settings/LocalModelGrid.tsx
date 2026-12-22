/**
 * @file LocalModelGrid.tsx
 * @description 本地 AI 卡片段 2：硬件规格区头 + 3 档单选轻量模型格（无独立小开关）。
 */

import { LockClosedIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import type { AiSettings } from "@md-editor/ai";
import { settingsTextButtonClassName } from "@md-editor/app-ui/settings";
import {
  formatSystemSpecsLabel,
  getRecommendedModelId,
  type LocalAiModelCommandStatus,
  type SystemSpecs,
} from "../../app/ai/local-ai-model";
import { formatByteSize } from "./settingsUtils";
import {
  buildModelCatalogCards,
  builtinFallbackCards,
  formatModelVersionTag,
  type LocalModelCatalogCard,
} from "./local-model-catalog";

export interface LocalModelGridProps {
  readonly aiSettingsDraft: AiSettings;
  readonly allModelStatuses: Record<string, LocalAiModelCommandStatus>;
  readonly systemSpecs: SystemSpecs | null;
  readonly isLocalModelActionPending: boolean;
  readonly isCheckingModelUpdates: boolean;
  readonly onChangeAiSettings: (value: AiSettings) => void;
  readonly onDownloadLocalModel: (modelId?: string) => void;
  readonly onCancelLocalModelDownload: (modelId?: string) => void;
  readonly onDeleteLocalModel: (modelId?: string) => void;
  readonly onCheckModelUpdates?: () => void;
}

function fallbackStatus(
  card: LocalModelCatalogCard,
  aiSettingsDraft: AiSettings,
): LocalAiModelCommandStatus {
  return {
    modelId: card.id,
    displayName: card.displayName,
    description: card.description,
    tier: card.tier,
    isRecommended: card.isRecommended,
    version: null,
    latestVersion: null,
    hasUpdate: false,
    status: "not-downloaded",
    downloadedBytes: 0,
    totalBytes: card.downloadSizeBytes,
    error: null,
    isAvailableTier: card.isAvailable,
    path: null,
    enabled: aiSettingsDraft.localModel.enabled,
  };
}

export function LocalModelGrid({
  aiSettingsDraft,
  allModelStatuses,
  systemSpecs,
  isLocalModelActionPending,
  isCheckingModelUpdates,
  onChangeAiSettings,
  onDownloadLocalModel,
  onCancelLocalModelDownload,
  onDeleteLocalModel,
  onCheckModelUpdates,
}: LocalModelGridProps) {
  const { t } = useTranslation();
  const recommendedId = getRecommendedModelId(systemSpecs);
  const catalogCards = buildModelCatalogCards(allModelStatuses);
  const modelCards =
    catalogCards.length > 0 ? catalogCards : builtinFallbackCards(allModelStatuses);

  return (
    <div className="grid gap-2.5 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[12px] font-medium leading-[1.4] text-[var(--theme-muted)]">
          {t("settings.ai.modelSelectHeader")} · {formatSystemSpecsLabel(systemSpecs)}
        </span>
        {onCheckModelUpdates ? (
          <button
            type="button"
            className={settingsTextButtonClassName}
            onClick={onCheckModelUpdates}
            disabled={isCheckingModelUpdates || isLocalModelActionPending}
          >
            {isCheckingModelUpdates
              ? t("settings.ai.checkingUpdates")
              : t("settings.ai.checkUpdates")}
          </button>
        ) : null}
      </div>

      <div
        className="grid grid-cols-3 gap-2 max-[600px]:grid-cols-1"
        role="radiogroup"
        aria-label={t("settings.ai.modelSelectHeader")}
      >
        {modelCards.map((descriptor) => {
          const status =
            allModelStatuses[descriptor.id] ?? fallbackStatus(descriptor, aiSettingsDraft);
          const isSelected = aiSettingsDraft.localModel.modelId === descriptor.id;
          const isRecommended = descriptor.isRecommended || descriptor.id === recommendedId;
          const isDownloading = status.status === "downloading";
          const isVerifying = status.status === "verifying";
          const isAvailable = status.status === "available";
          const isActive = isSelected && isAvailable && aiSettingsDraft.localModel.enabled;
          const isBusy = isLocalModelActionPending || isDownloading || isVerifying;
          const hasUpdate = Boolean(status.hasUpdate);
          const progressPercent =
            status.totalBytes > 0
              ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
              : 0;
          const versionTag = formatModelVersionTag(status.version ?? status.latestVersion) ?? "—";
          const selectable = descriptor.isAvailable && isAvailable && !isBusy;

          const selectModel = () => {
            if (!selectable) return;
            onChangeAiSettings({
              ...aiSettingsDraft,
              localModel: {
                ...aiSettingsDraft.localModel,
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
          };

          return (
            <div
              key={descriptor.id}
              role="radio"
              aria-checked={isActive}
              aria-disabled={!selectable}
              tabIndex={selectable ? 0 : undefined}
              data-model-card={descriptor.id}
              data-model-state={isDownloading ? "downloading" : status.status}
              onClick={selectModel}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                selectModel();
              }}
              className={`flex min-w-0 flex-col gap-2 rounded-lg p-3 transition-[background-color,box-shadow] duration-150 ${
                isActive
                  ? "bg-[var(--theme-primary-soft)] shadow-[0_0_0_1.5px_var(--theme-primary)]"
                  : "bg-[var(--theme-surface)] shadow-[0_0_0_0.5px_var(--theme-hairline)]"
              } ${
                !descriptor.isAvailable
                  ? "opacity-65"
                  : selectable
                    ? "cursor-pointer hover:bg-[var(--theme-card-bg)]"
                    : ""
              } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)]`}
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-medium leading-[1.4] text-[var(--theme-title)]">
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
                  <p className="m-0 mt-1 line-clamp-2 text-[11px] leading-[1.45] text-[var(--theme-muted)]">
                    {descriptor.description}
                  </p>
                </div>
                <span
                  aria-hidden="true"
                  className={`mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full border ${
                    isActive
                      ? "border-[var(--theme-primary)] bg-[var(--theme-primary)]"
                      : "border-[var(--theme-border-strong)] bg-transparent"
                  }`}
                >
                  {isActive ? <span className="size-1.5 rounded-full bg-white" /> : null}
                </span>
              </div>

              {isDownloading ? (
                <div className="mt-auto grid gap-1.5 border-t border-[var(--theme-hairline-soft)] pt-2">
                  <div className="flex items-center justify-between gap-1 whitespace-nowrap text-[11px]">
                    <span className="min-w-0 truncate font-medium text-[var(--theme-primary)]">
                      {status.version || hasUpdate
                        ? t("settings.ai.updatingModel")
                        : t("settings.ai.modelDownloading", { progress: progressPercent })}
                    </span>
                    <button
                      type="button"
                      className={settingsTextButtonClassName}
                      onClick={(event) => {
                        event.stopPropagation();
                        onCancelLocalModelDownload(descriptor.id);
                      }}
                    >
                      {status.version || hasUpdate
                        ? t("settings.ai.cancelUpdate")
                        : t("settings.ai.cancelDownload")}
                    </button>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--theme-border)]">
                    <div
                      className="h-full bg-[var(--theme-primary)] transition-[width] duration-200 motion-reduce:transition-none"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              ) : isVerifying ? (
                <div className="mt-auto whitespace-nowrap border-t border-[var(--theme-hairline-soft)] pt-2 text-[11px] text-[var(--theme-muted)]">
                  {status.version || hasUpdate
                    ? t("settings.ai.verifyingUpdate")
                    : t("settings.ai.verifying")}
                </div>
              ) : !descriptor.isAvailable ? (
                <div className="mt-auto whitespace-nowrap border-t border-[var(--theme-hairline-soft)] pt-2 text-[11px] text-[var(--theme-muted)]">
                  {t("settings.ai.comingSoon")}
                </div>
              ) : isAvailable ? (
                <div className="mt-auto flex items-center justify-between gap-1.5 whitespace-nowrap border-t border-[var(--theme-hairline-soft)] pt-2 text-[11px]">
                  <span
                    className={`min-w-0 truncate whitespace-nowrap ${
                      isActive
                        ? "font-medium text-[var(--theme-primary)]"
                        : "text-[var(--theme-muted)]"
                    }`}
                  >
                    {versionTag} ·{" "}
                    {isActive ? t("settings.ai.modelInUse") : t("settings.ai.modelSwitch")}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                    {hasUpdate ? (
                      <button
                        type="button"
                        className={settingsTextButtonClassName}
                        onClick={(event) => {
                          event.stopPropagation();
                          onDownloadLocalModel(descriptor.id);
                        }}
                        disabled={isBusy}
                      >
                        {t("settings.ai.updateModel")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={`${settingsTextButtonClassName} text-[var(--theme-danger-text)] hover:bg-[var(--theme-danger-bg)]`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDeleteLocalModel(descriptor.id);
                      }}
                      disabled={isBusy}
                    >
                      {t("common.delete")}
                    </button>
                  </span>
                </div>
              ) : (
                <div className="mt-auto flex items-center justify-between gap-1.5 whitespace-nowrap border-t border-[var(--theme-hairline-soft)] pt-2 text-[11px]">
                  <span className="tabular-nums text-[var(--theme-muted)]">
                    {formatByteSize(descriptor.downloadSizeBytes)}
                  </span>
                  <button
                    type="button"
                    className={settingsTextButtonClassName}
                    onClick={(event) => {
                      event.stopPropagation();
                      onDownloadLocalModel(descriptor.id);
                    }}
                    disabled={isBusy}
                  >
                    {status.status === "failed"
                      ? t("settings.ai.retryDownload")
                      : t("settings.ai.downloadModel")}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <p className="m-0 flex items-center gap-1 text-[11px] leading-[1.45] text-[var(--theme-muted)]">
        <LockClosedIcon className="size-3.5 shrink-0" aria-hidden="true" />
        {t("settings.ai.localPrivacyNotice")}
      </p>
    </div>
  );
}
