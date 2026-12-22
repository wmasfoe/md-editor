/**
 * @file LocalRuntimeCompactBar.tsx
 * @description 本地 AI 卡片段 1：本地推理运行时的紧凑状态条。
 *
 * - 保留 `id="local-ai-runtime-card"` 与 `data-local-ai-runtime-card` 兼容跨窗口跳转；
 * - 已就绪时收成单行 36px 安静状态行，点「管理」才展开版本详情与检查更新；
 * - 未安装 / 下载中 / 错误 / 不兼容时内联展示状态、4px 进度条与体积、来源及轻量操作；
 * - 删除运行时走确认框。
 */

import { useState } from "react";
import { createPortal } from "react-dom";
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
  settingsDangerTextButtonClassName,
  settingsPrimarySmallButtonClassName,
  settingsRowDescClassName,
  settingsTextButtonClassName,
} from "@md-editor/app-ui/settings";
import { registerLocalAiRuntimeTranslations } from "../../app/ai/local-ai-runtime-i18n";
import {
  localAiRuntimeErrorTranslationKey,
  type LocalAiRuntimeStatus,
  type LocalAiRuntimeStatusKind,
} from "../../app/ai/local-ai-runtime-state";
import { formatByteSize } from "./settingsUtils";
import { CollapsibleReveal } from "./CollapsibleReveal";

registerLocalAiRuntimeTranslations();

export interface LocalRuntimeCompactBarProps {
  readonly status: LocalAiRuntimeStatus | null;
  readonly busy?: boolean;
  readonly isCheckingUpdate?: boolean;
  readonly isAutoDownloading?: boolean;
  readonly hasDownloadedModel?: boolean;
  readonly onCheckUpdate?: () => void;
  readonly onDownload?: () => void;
  readonly onCancelDownload?: () => void;
  readonly onDelete?: () => void;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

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

function formatProgressPercent(downloaded: number, total: number): number {
  if (!Number.isFinite(downloaded) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
}

export function LocalRuntimeCompactBar({
  status,
  busy = false,
  isCheckingUpdate = false,
  isAutoDownloading = false,
  hasDownloadedModel = false,
  onCheckUpdate,
  onDownload,
  onCancelDownload,
  onDelete,
}: LocalRuntimeCompactBarProps) {
  const { t } = useTranslation();
  const translate = t as unknown as Translate;
  const [showManage, setShowManage] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const statusKind: LocalAiRuntimeStatusKind | "loading" = status?.status ?? "loading";
  const isInstalled = statusKind === "installed";
  const isUpdateAvailable = statusKind === "update-available";
  const runtimeReady = isInstalled || isUpdateAvailable;
  const isDownloading = statusKind === "downloading";
  const installedVersion = status?.installedVersion ?? null;
  const latestVersion = status?.latestVersion ?? null;
  const archiveSizeBytes = status?.archiveSizeBytes ?? 0;
  const installedSizeBytes = status?.installedSizeBytes ?? 0;
  const downloadedBytes = status?.downloadedBytes ?? 0;
  const progressPercent = formatProgressPercent(downloadedBytes, archiveSizeBytes);

  const errorKey = localAiRuntimeErrorTranslationKey(status?.errorCode);
  const errorText = errorKey
    ? translate(errorKey)
    : status?.errorMessage || translate("settings.ai.localRuntime.errorFallback");

  const deleteConfirmation: ConfirmationState | null = showDeleteConfirm
    ? {
        title: translate("settings.ai.localRuntime.confirmDeleteTitle"),
        description: translate("settings.ai.localRuntime.confirmDeleteBody", {
          version: installedVersion ?? "—",
          size: installedSizeBytes > 0 ? formatByteSize(installedSizeBytes) : "—",
        }),
        confirmLabel: translate("settings.ai.localRuntime.confirmDeleteAction"),
        destructive: true,
      }
    : null;

  const resolveDelete = (choice: ConfirmationChoice) => {
    setShowDeleteConfirm(false);
    if (choice === "confirm" && !busy) onDelete?.();
  };

  const deleteDialog = deleteConfirmation
    ? createPortal(
        <ConfirmActionDialog confirmation={deleteConfirmation} onResolve={resolveDelete} />,
        document.body,
      )
    : null;

  if (runtimeReady) {
    const versionLabel = (installedVersion ?? latestVersion ?? "").replace(/^[vV]/, "");
    return (
      <div
        id="local-ai-runtime-card"
        data-local-ai-runtime-card
        data-state="ready"
        className="px-3.5"
      >
        <div className="flex h-9 items-center gap-2">
          <ServerStackIcon
            className="size-4 shrink-0 text-[var(--theme-muted)]"
            aria-hidden="true"
          />
          <span
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="min-w-0 flex-1 truncate text-[12.5px] leading-none text-[var(--theme-text)]"
          >
            {translate("settings.ai.runtimeReadyInline", { version: versionLabel })}
          </span>
          {isUpdateAvailable ? (
            <button
              type="button"
              className={settingsPrimarySmallButtonClassName}
              onClick={onDownload}
              disabled={busy || isCheckingUpdate || !onDownload}
            >
              {translate("settings.ai.localRuntime.updateAction")}
            </button>
          ) : null}
          <button
            type="button"
            className={settingsTextButtonClassName}
            aria-expanded={showManage}
            onClick={() => setShowManage((current) => !current)}
          >
            {t("settings.ai.runtimeManage")}
          </button>
          <button
            type="button"
            className={settingsDangerTextButtonClassName}
            onClick={() => setShowDeleteConfirm(true)}
            disabled={busy || !onDelete}
          >
            {translate("settings.ai.localRuntime.deleteAction")}
          </button>
        </div>

        <CollapsibleReveal open={showManage}>
          <div className="grid gap-2 pb-2.5 pt-1 text-[11.5px] text-[var(--theme-muted)]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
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
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={settingsTextButtonClassName}
                onClick={onCheckUpdate}
                disabled={busy || isCheckingUpdate || !onCheckUpdate}
              >
                {isCheckingUpdate
                  ? translate("settings.ai.localRuntime.checkingUpdate")
                  : translate("settings.ai.localRuntime.checkUpdate")}
              </button>
            </div>
          </div>
        </CollapsibleReveal>
        {deleteDialog}
      </div>
    );
  }

  if (isDownloading) {
    return (
      <div
        id="local-ai-runtime-card"
        data-local-ai-runtime-card
        data-state="downloading"
        className="grid gap-1.5 px-3.5 py-2.5"
      >
        <div className="flex items-center gap-2">
          <ServerStackIcon
            className="size-4 shrink-0 text-[var(--theme-muted)]"
            aria-hidden="true"
          />
          <span
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1 truncate text-[12px] text-[var(--theme-text)]"
          >
            {isAutoDownloading
              ? t("settings.ai.runtimeAutoDownloading")
              : translate("settings.ai.localRuntime.downloadingProgress", {
                  progress: progressPercent,
                })}
          </span>
          <button
            type="button"
            className={settingsTextButtonClassName}
            onClick={onCancelDownload}
            disabled={busy || !onCancelDownload}
          >
            {translate("settings.ai.localRuntime.cancelDownload")}
          </button>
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
          className="h-1 w-full overflow-hidden rounded-full bg-[var(--theme-border)]"
        >
          <div
            className="h-full rounded-full bg-[var(--theme-primary)] transition-[width] duration-200 motion-reduce:transition-none"
            style={{ width: `${archiveSizeBytes > 0 ? progressPercent : 8}%` }}
          />
        </div>
        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--theme-muted)]">
          <span className="tabular-nums">
            {archiveSizeBytes > 0
              ? `${formatByteSize(downloadedBytes)} / ${formatByteSize(archiveSizeBytes)}`
              : formatByteSize(downloadedBytes)}
          </span>
          <span>download.jiaqi.im</span>
        </div>
      </div>
    );
  }

  if (statusKind === "not-installed" || statusKind === "loading") {
    return (
      <div
        id="local-ai-runtime-card"
        data-local-ai-runtime-card
        data-state={statusKind}
        className="grid gap-1.5 px-3.5 py-2.5"
      >
        <div className="flex items-center gap-2">
          <ServerStackIcon
            className="size-4 shrink-0 text-[var(--theme-muted)]"
            aria-hidden="true"
          />
          <span
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1 truncate text-[12px] text-[var(--theme-text)]"
          >
            {translate(statusLabelKey(statusKind))}
          </span>
          {statusKind === "not-installed" ? (
            <button
              type="button"
              className={settingsPrimarySmallButtonClassName}
              onClick={onDownload}
              disabled={busy || !onDownload}
            >
              {translate("settings.ai.localRuntime.downloadAction")}
            </button>
          ) : null}
        </div>
        {statusKind === "not-installed" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--theme-muted)]">
            <span className={settingsRowDescClassName}>
              {translate("settings.ai.localRuntime.notInstalledHint")}
            </span>
            <span>download.jiaqi.im</span>
          </div>
        ) : null}
        {!runtimeReady && hasDownloadedModel ? (
          <p className="m-0 rounded-lg bg-[var(--theme-bg-muted)] px-2.5 py-1.5 text-[11px] leading-[1.5] text-[var(--theme-text)]">
            {translate("settings.ai.localRuntime.splitNotice")}
          </p>
        ) : null}
      </div>
    );
  }

  // error / incompatible
  return (
    <div
      id="local-ai-runtime-card"
      data-local-ai-runtime-card
      data-state={statusKind}
      className="grid gap-2 px-3.5 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ServerStackIcon
          className="size-4 shrink-0 text-[var(--theme-primary)]"
          aria-hidden="true"
        />
        <span role="status" className="text-[12px] font-medium text-[var(--theme-title)]">
          {translate(statusLabelKey(statusKind))}
        </span>
        <span className="text-[11px] text-[var(--theme-muted)]">download.jiaqi.im</span>
      </div>
      <p role="alert" className="m-0 text-[11.5px] leading-[1.45] text-[var(--theme-danger-text)]">
        {errorText}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {statusKind === "error" ? (
          <button
            type="button"
            className={settingsPrimarySmallButtonClassName}
            onClick={onDownload}
            disabled={busy || !onDownload}
          >
            {translate("settings.ai.localRuntime.retryAction")}
          </button>
        ) : null}
        {status?.installedVersion ? (
          <button
            type="button"
            className={settingsDangerTextButtonClassName}
            onClick={() => setShowDeleteConfirm(true)}
            disabled={busy || !onDelete}
          >
            {translate("settings.ai.localRuntime.deleteAction")}
          </button>
        ) : null}
      </div>
      {!runtimeReady && hasDownloadedModel ? (
        <p className="m-0 rounded-lg bg-[var(--theme-bg-muted)] px-2.5 py-1.5 text-[11px] leading-[1.5] text-[var(--theme-text)]">
          {translate("settings.ai.localRuntime.splitNotice")}
        </p>
      ) : null}
      {deleteDialog}
    </div>
  );
}
