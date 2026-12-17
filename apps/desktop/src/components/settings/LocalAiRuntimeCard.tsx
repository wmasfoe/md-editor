import { useState } from "react";
import {
  ArrowDownTrayIcon,
  CircleStackIcon,
  ServerStackIcon,
  TagIcon,
} from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import {
  ConfirmActionDialog,
  type ConfirmationChoice,
  type ConfirmationState,
} from "@md-editor/app-ui";
import {
  settingsCardClassName,
  settingsDangerTextButtonClassName,
  settingsErrorNoticeClassName,
  settingsPrimarySmallButtonClassName,
  settingsRowDescClassName,
  settingsRowDividerClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";
import { formatByteSize } from "./settingsUtils";
import { registerLocalAiRuntimeTranslations } from "../../app/ai/local-ai-runtime-i18n";
import {
  localAiRuntimeErrorTranslationKey,
  type LocalAiRuntimeStatus,
  type LocalAiRuntimeStatusKind,
} from "../../app/ai/local-ai-runtime-state";

registerLocalAiRuntimeTranslations();

export interface LocalAiRuntimeCardProps {
  readonly status: LocalAiRuntimeStatus | null;
  readonly busy?: boolean;
  readonly isCheckingUpdate?: boolean;
  /** 是否已有下载完成的本地模型（用于老用户拆分迁移说明） */
  readonly hasDownloadedModel?: boolean;
  readonly onCheckUpdate?: () => void;
  readonly onDownload?: () => void;
  readonly onCancelDownload?: () => void;
  readonly onDelete?: () => void;
}

type ConfirmAction = "install" | "update" | "delete";

function statusLabelKey(status: LocalAiRuntimeStatusKind | "loading"): string {
  switch (status) {
    case "loading":
      return "settings.ai.localRuntime.loading";
    case "not-installed":
      return "settings.ai.localRuntime.statusNotInstalled";
    case "downloading":
      return "settings.ai.localRuntime.statusDownloading";
    case "installed":
      return "settings.ai.localRuntime.statusInstalled";
    case "update-available":
      return "settings.ai.localRuntime.statusUpdateAvailable";
    case "incompatible":
      return "settings.ai.localRuntime.statusIncompatible";
    case "error":
      return "settings.ai.localRuntime.statusError";
  }
}

/**
 * AI 设置页的「本地推理运行时」安装卡片。
 * 仅在用户确认后触发下载；不在前端自动下载，不把运行时放进外部插件体系。
 */
export function LocalAiRuntimeCard({
  status,
  busy = false,
  isCheckingUpdate = false,
  hasDownloadedModel = false,
  onCheckUpdate,
  onDownload,
  onCancelDownload,
  onDelete,
}: LocalAiRuntimeCardProps) {
  registerLocalAiRuntimeTranslations();
  const { t } = useTranslation();
  const translate = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const [pendingAction, setPendingAction] = useState<ConfirmAction | null>(null);

  const statusKind: LocalAiRuntimeStatusKind | "loading" = status?.status ?? "loading";
  const isDownloading = statusKind === "downloading";
  const isInstalled = statusKind === "installed";
  const isUpdateAvailable = statusKind === "update-available";
  const runtimeReady = isInstalled || isUpdateAvailable;
  const hasInstalledVersion = Boolean(status?.installedVersion);
  const installedVersion = status?.installedVersion ?? null;
  const latestVersion = status?.latestVersion ?? null;
  const archiveSizeBytes = status?.archiveSizeBytes ?? 0;
  const installedSizeBytes = status?.installedSizeBytes ?? 0;
  const downloadedBytes = status?.downloadedBytes ?? 0;
  const progressPercent =
    archiveSizeBytes > 0
      ? Math.min(100, Math.max(0, Math.round((downloadedBytes / archiveSizeBytes) * 100)))
      : 0;

  const errorKey = localAiRuntimeErrorTranslationKey(status?.errorCode);
  const errorText = errorKey
    ? translate(errorKey)
    : status?.errorMessage || translate("settings.ai.localRuntime.errorFallback");

  const confirmSizeSuffix = archiveSizeBytes > 0 ? ` · ${formatByteSize(archiveSizeBytes)}` : "";
  const confirmDownloadDescription = `${translate("settings.ai.localRuntime.confirmBody", {
    version: latestVersion ?? "",
    size: confirmSizeSuffix,
  })}\n\ndownload.jiaqi.im`;
  const confirmation: ConfirmationState | null =
    pendingAction === null
      ? null
      : pendingAction === "delete"
        ? {
            title: translate("settings.ai.localRuntime.confirmDeleteTitle"),
            description: translate("settings.ai.localRuntime.confirmDeleteBody", {
              version: installedVersion ?? "—",
              size: installedSizeBytes > 0 ? formatByteSize(installedSizeBytes) : "—",
            }),
            confirmLabel: translate("settings.ai.localRuntime.confirmDeleteAction"),
            destructive: true,
          }
        : pendingAction === "update"
          ? {
              title: translate("settings.ai.localRuntime.confirmUpdateTitle"),
              description: confirmDownloadDescription,
              confirmLabel: translate("settings.ai.localRuntime.confirmUpdateAction"),
            }
          : {
              title: translate("settings.ai.localRuntime.confirmTitle"),
              description: confirmDownloadDescription,
              confirmLabel: translate("settings.ai.localRuntime.confirmAction"),
            };

  const openConfirm = (action: ConfirmAction) => {
    if (busy) return;
    setPendingAction(action);
  };

  const resolveConfirmation = (choice: ConfirmationChoice) => {
    const action = pendingAction;
    setPendingAction(null);
    if (choice !== "confirm" || action === null || busy) return;
    if (action === "delete") {
      onDelete?.();
      return;
    }
    onDownload?.();
  };

  return (
    <>
      <section
        id="local-ai-runtime-card"
        data-local-ai-runtime-card
        className={settingsCardClassName}
        aria-labelledby="local-ai-runtime-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <ServerStackIcon
              className="mt-0.5 size-4 shrink-0 text-[var(--theme-muted)]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  id="local-ai-runtime-title"
                  className="m-0 text-[13px] font-medium leading-[1.35] text-[var(--theme-title)]"
                >
                  {translate("settings.ai.localRuntime.title")}
                </h3>
                <span
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="inline-flex shrink-0 items-center rounded-full bg-[var(--theme-control-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--theme-title)]"
                >
                  {translate(statusLabelKey(statusKind))}
                </span>
              </div>
              <p className={`mt-1 ${settingsRowDescClassName}`}>
                {translate("settings.ai.localRuntime.desc")}
              </p>
            </div>
          </div>
          <button
            type="button"
            className={settingsSmallButtonClassName}
            onClick={onCheckUpdate}
            disabled={busy || isDownloading || isCheckingUpdate || !onCheckUpdate}
          >
            {isCheckingUpdate
              ? translate("settings.ai.localRuntime.checkingUpdate")
              : translate("settings.ai.localRuntime.checkUpdate")}
          </button>
        </div>

        <div className={`${settingsRowDividerClassName} px-3.5 py-3`}>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-[var(--theme-muted)]">
            {status?.platform && status.platform !== "unknown" ? (
              <span className="inline-flex items-center gap-1">
                <ServerStackIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {translate("settings.ai.localRuntime.platformLabel")}: {status.platform}
              </span>
            ) : null}
            {latestVersion || installedVersion ? (
              <span className="inline-flex items-center gap-1">
                <TagIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {isUpdateAvailable && installedVersion && latestVersion
                  ? translate("settings.ai.localRuntime.upgradePath", {
                      installed: installedVersion,
                      latest: latestVersion,
                    })
                  : translate("settings.ai.localRuntime.installedVersion", {
                      version: (installedVersion ?? latestVersion)?.replace(/^[vV]/, "") ?? "",
                    })}
              </span>
            ) : null}
            {archiveSizeBytes > 0 ? (
              <span className="inline-flex items-center gap-1">
                <ArrowDownTrayIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {translate("settings.ai.localRuntime.downloadSizeLabel")}:{" "}
                {formatByteSize(archiveSizeBytes)}
              </span>
            ) : null}
            {installedSizeBytes > 0 ? (
              <span className="inline-flex items-center gap-1">
                <CircleStackIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {translate("settings.ai.localRuntime.installedSizeLabel")}:{" "}
                {formatByteSize(installedSizeBytes)}
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1">download.jiaqi.im</span>
          </div>

          {statusKind === "loading" ? (
            <p className={`m-0 ${settingsRowDescClassName}`}>
              {translate("settings.ai.localRuntime.loading")}
            </p>
          ) : null}

          {statusKind === "error" || statusKind === "incompatible" ? (
            <p role="alert" className={`m-0 mb-3 ${settingsErrorNoticeClassName}`}>
              {errorText}
            </p>
          ) : null}

          {!runtimeReady && hasDownloadedModel && statusKind !== "downloading" ? (
            <p className="m-0 mb-3 rounded-lg bg-[var(--theme-bg-muted)] px-3 py-2 text-xs leading-normal text-[var(--theme-text)]">
              {translate("settings.ai.localRuntime.splitNotice")}
            </p>
          ) : null}

          {isDownloading ? (
            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-medium text-[var(--theme-primary)]">
                  {archiveSizeBytes > 0
                    ? translate("settings.ai.localRuntime.downloadingProgress", {
                        progress: progressPercent,
                      })
                    : translate("settings.ai.localRuntime.downloadingUnknown")}
                </span>
                <span className="text-[11px] tabular-nums text-[var(--theme-muted)]">
                  {archiveSizeBytes > 0
                    ? `${formatByteSize(downloadedBytes)} / ${formatByteSize(archiveSizeBytes)}`
                    : formatByteSize(downloadedBytes)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={translate("settings.ai.localRuntime.statusDownloading")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent}
                aria-valuetext={
                  archiveSizeBytes > 0
                    ? `${progressPercent}%`
                    : translate("settings.ai.localRuntime.downloadingUnknown")
                }
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--theme-border)]"
              >
                <div
                  className="h-full bg-[var(--theme-primary)]"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  className={settingsSmallButtonClassName}
                  onClick={onCancelDownload}
                  disabled={busy || !onCancelDownload}
                >
                  {translate("settings.ai.localRuntime.cancelDownload")}
                </button>
              </div>
            </div>
          ) : null}

          {statusKind === "not-installed" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                {translate("settings.ai.localRuntime.notInstalledHint")}
              </p>
              <button
                type="button"
                className={settingsPrimarySmallButtonClassName}
                onClick={() => openConfirm("install")}
                disabled={busy || isCheckingUpdate || !onDownload}
              >
                {translate("settings.ai.localRuntime.downloadAction")}
              </button>
            </div>
          ) : null}

          {isInstalled ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                {translate("settings.ai.localRuntime.installedVersion", {
                  version: installedVersion ?? "—",
                })}
              </p>
              <button
                type="button"
                className={settingsDangerTextButtonClassName}
                onClick={() => openConfirm("delete")}
                disabled={busy || !onDelete}
              >
                {translate("settings.ai.localRuntime.deleteAction")}
              </button>
            </div>
          ) : null}

          {isUpdateAvailable ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                {translate("settings.ai.localRuntime.updateAction")}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={settingsPrimarySmallButtonClassName}
                  onClick={() => openConfirm("update")}
                  disabled={busy || isCheckingUpdate || !onDownload}
                >
                  {translate("settings.ai.localRuntime.updateAction")}
                </button>
                <button
                  type="button"
                  className={settingsDangerTextButtonClassName}
                  onClick={() => openConfirm("delete")}
                  disabled={busy || !onDelete}
                >
                  {translate("settings.ai.localRuntime.deleteAction")}
                </button>
              </div>
            </div>
          ) : null}

          {statusKind === "incompatible" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={`m-0 min-w-0 flex-1 ${settingsRowDescClassName}`}>
                {translate("settings.ai.localRuntime.errorIncompatible")}
              </p>
              {hasInstalledVersion ? (
                <button
                  type="button"
                  className={settingsDangerTextButtonClassName}
                  onClick={() => openConfirm("delete")}
                  disabled={busy || !onDelete}
                >
                  {translate("settings.ai.localRuntime.deleteAction")}
                </button>
              ) : null}
            </div>
          ) : null}

          {statusKind === "error" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className={settingsSmallButtonClassName}
                  onClick={onCheckUpdate}
                  disabled={busy || isCheckingUpdate || !onCheckUpdate}
                >
                  {translate("settings.ai.localRuntime.retryAction")}
                </button>
                {hasInstalledVersion ? (
                  <button
                    type="button"
                    className={settingsDangerTextButtonClassName}
                    onClick={() => openConfirm("delete")}
                    disabled={busy || !onDelete}
                  >
                    {translate("settings.ai.localRuntime.deleteAction")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <ConfirmActionDialog confirmation={confirmation} onResolve={resolveConfirmation} />
    </>
  );
}
