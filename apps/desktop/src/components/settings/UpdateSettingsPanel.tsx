import { t } from "@md-editor/i18n";
import type { ChangelogEntry } from "@md-editor/changelog";
import type { AppUpdateSettings, UpdateStatus } from "../../app/settings/app-settings";
import { readReleaseNotesEntry } from "../../app/updates/release-notes";
import { updateDownloadProgress, updateStatusMessage } from "./settingsUtils";
import { UpdateReleaseNotes } from "../updates/UpdateReleaseNotes";
import {
  SettingsCheckboxSwitch,
  SettingsDisclosure,
  settingsCardClassName,
  settingsDescriptionClassName,
  settingsFieldLabelClassName,
  settingsGroupStackClassName,
  settingsModuleClassName,
  settingsPrimarySmallButtonClassName,
  settingsRowDividerClassName,
  settingsRowClassName,
  settingsRowDescClassName,
  settingsSectionTitleClassName,
  settingsSmallButtonClassName,
} from "@md-editor/app-ui/settings";

/**
 * @fileoverview 设置 →「更新」Tab
 *
 * 只呈现「当前版本 → 最新版本 + 状态 + 进度 + 本次更新日志 + 操作 + 自动更新开关」。
 * 版本历史不在范围内（与官网 changelog 保持单一事实源，不在此处复制）。
 */

interface UpdateSettingsPanelProps {
  readonly updateStatus: UpdateStatus;
  /** 该版本是否已被跳过：跳过后不再提供同一个动作，避免重复写簿记 */
  readonly isSkippedVersion: boolean;
  readonly updateSettingsDraft: AppUpdateSettings;
  readonly isCheckingForUpdates: boolean;
  readonly lastCheckedAt: string | null;
  readonly onChangeUpdateSettings: (value: AppUpdateSettings) => void;
  readonly onCheckForUpdates: () => void;
  /** 「下载更新」或「安装并重启」，由状态决定 */
  readonly onInstallUpdate: () => void;
  readonly onSkipVersion: () => void;
  readonly onOpenChangelog: () => void;
  readonly onOpenEnglishChangelog: () => void;
}

/** 状态徽标：把状态机压成用户能一眼读完的 4 种色调。 */
type StatusTone = "neutral" | "accent" | "progress" | "danger";

function resolveStatusTone(status: UpdateStatus["state"]): StatusTone {
  switch (status) {
    case "available":
    case "downloaded":
    case "installed":
      return "accent";
    case "checking":
    case "downloading":
    case "installing":
      return "progress";
    case "error":
      return "danger";
    default:
      return "neutral";
  }
}

const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  neutral: "bg-[var(--theme-control-hover)] text-[var(--theme-muted)]",
  accent: "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
  progress: "bg-[var(--theme-control-hover)] text-[var(--theme-title)]",
  danger: "bg-[var(--theme-danger-bg)] text-[var(--theme-danger-text)]",
};

export function UpdateSettingsPanel({
  updateStatus,
  isSkippedVersion,
  updateSettingsDraft,
  isCheckingForUpdates,
  lastCheckedAt,
  onChangeUpdateSettings,
  onCheckForUpdates,
  onInstallUpdate,
  onSkipVersion,
  onOpenChangelog,
  onOpenEnglishChangelog,
}: UpdateSettingsPanelProps) {
  const isBusy =
    isCheckingForUpdates ||
    updateStatus.state === "downloading" ||
    updateStatus.state === "installing";
  // 「已安装」指替换完成但尚未重启：沿用同一个按钮，点击即走确认并重启。
  const canInstall =
    updateStatus.state === "available" ||
    updateStatus.state === "downloaded" ||
    updateStatus.state === "installed";
  const canSkip = updateStatus.state === "available" && !isSkippedVersion;
  const notesEntry: ChangelogEntry | null = readReleaseNotesEntry(updateStatus);
  const tone = resolveStatusTone(updateStatus.state);

  const progress = updateDownloadProgress(updateStatus);

  return (
    <div className={settingsGroupStackClassName}>
      <section className={settingsModuleClassName} aria-labelledby="update-version-title">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="update-version-title" className={`${settingsSectionTitleClassName} mb-0`}>
            {t("settings.updates.title")}
          </h2>
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium leading-[1.5] ${STATUS_TONE_CLASS[tone]}`}
          >
            {updateStatusBadgeLabel(updateStatus.state)}
          </span>
        </div>
        <p className={settingsDescriptionClassName}>{updateStatusMessage(updateStatus)}</p>

        <div className={settingsCardClassName}>
          <div className={settingsRowClassName}>
            <div className="min-w-0 flex-1">
              <span className={settingsFieldLabelClassName}>
                {t("settings.general.currentVersion", {
                  version: updateStatus.currentVersion,
                })}
              </span>
              <p className={settingsRowDescClassName}>
                {lastCheckedAt
                  ? t("settings.updates.lastChecked", { time: formatCheckedAt(lastCheckedAt) })
                  : t("settings.updates.neverChecked")}
              </p>
            </div>
            <span className="font-mono text-[12.5px] font-medium tabular-nums text-[var(--theme-title)]">
              {updateStatus.latestVersion
                ? t("settings.updates.versionTransition", {
                    current: updateStatus.currentVersion,
                    latest: updateStatus.latestVersion,
                  })
                : t("settings.updates.latestVersion", {
                    version: updateStatus.currentVersion,
                  })}
            </span>
          </div>

          {progress ? (
            <div
              className={`${settingsRowClassName} flex-col items-stretch gap-1.5`}
              role="status"
              aria-live="polite"
            >
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--theme-hairline)]"
                aria-hidden="true"
              >
                <div
                  className="h-full rounded-full bg-[var(--theme-primary)] transition-[width] duration-200 motion-reduce:transition-none"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <p className="m-0 text-[11px] tabular-nums text-[var(--theme-muted)]">
                {progress.label}
              </p>
            </div>
          ) : null}

          <div className={`${settingsRowClassName} justify-end gap-2`}>
            {canSkip ? (
              <button
                type="button"
                className={settingsSmallButtonClassName}
                onClick={onSkipVersion}
              >
                {t("settings.updates.actions.skipVersion")}
              </button>
            ) : null}
            <button
              type="button"
              className={
                canInstall ? settingsSmallButtonClassName : settingsPrimarySmallButtonClassName
              }
              onClick={onCheckForUpdates}
              disabled={isBusy}
            >
              {isCheckingForUpdates
                ? t("settings.general.checking")
                : t("settings.updates.actions.check")}
            </button>
            {canInstall ? (
              <button
                type="button"
                className={settingsPrimarySmallButtonClassName}
                onClick={onInstallUpdate}
                disabled={isBusy}
              >
                {updateStatus.state === "available"
                  ? t("settings.updates.actions.download")
                  : t("settings.updates.actions.installAndRelaunch")}
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {notesEntry ? (
        <section className={settingsModuleClassName} aria-labelledby="update-notes-title">
          <h2 id="update-notes-title" className={settingsSectionTitleClassName}>
            {t("settings.updates.notesTitle")}
          </h2>
          <div className={settingsCardClassName}>
            <div className="max-h-[260px] overflow-y-auto px-3.5 py-2.5">
              <UpdateReleaseNotes
                entry={notesEntry}
                fallbackVersion={updateStatus.latestVersion ?? ""}
                notesTitle={t("settings.updates.notesTitle")}
                noNotesLabel={t("settings.updates.noNotes")}
              />
            </div>
            <div className={`${settingsRowClassName} justify-start gap-4`}>
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] text-[var(--theme-primary)] underline underline-offset-2"
                onClick={onOpenChangelog}
              >
                {t("settings.updates.actions.viewFullLog")}
              </button>
              <button
                type="button"
                className="border-0 bg-transparent p-0 text-[12px] text-[var(--theme-primary)] underline underline-offset-2"
                onClick={onOpenEnglishChangelog}
              >
                {t("settings.updates.actions.viewEnglishNotes")}
              </button>
            </div>
          </div>
        </section>
      ) : null}

      <section className={settingsModuleClassName} aria-labelledby="update-prefs-title">
        <h2 id="update-prefs-title" className={settingsSectionTitleClassName}>
          {t("settings.updates.preferencesTitle")}
        </h2>
        <div className={settingsCardClassName}>
          <label className={`${settingsRowClassName} cursor-pointer`}>
            <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
              {t("settings.general.autoCheck")}
            </span>
            <SettingsCheckboxSwitch
              checked={updateSettingsDraft.automaticCheck}
              onChange={(automaticCheck) => {
                // 关闭自动检测只收起自动下载行，保留用户原来的自动下载偏好。
                onChangeUpdateSettings({
                  automaticCheck,
                  automaticDownload: updateSettingsDraft.automaticDownload,
                });
              }}
            />
          </label>
          <SettingsDisclosure
            open={updateSettingsDraft.automaticCheck}
            className={settingsRowDividerClassName}
            testId="update-auto-download-disclosure"
          >
            <label className={`${settingsRowClassName} cursor-pointer`}>
              <span className={`min-w-0 flex-1 ${settingsFieldLabelClassName}`}>
                {t("settings.general.autoDownload")}
              </span>
              <SettingsCheckboxSwitch
                checked={updateSettingsDraft.automaticDownload}
                onChange={(automaticDownload) =>
                  onChangeUpdateSettings({
                    automaticCheck: updateSettingsDraft.automaticCheck,
                    automaticDownload,
                  })
                }
              />
            </label>
          </SettingsDisclosure>
        </div>
      </section>
    </div>
  );
}

/** 时间戳按当前界面语言格式化；无效值原样返回，避免显示 Invalid Date。 */
function formatCheckedAt(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString();
}

/** 状态徽标文案：状态机每个取值都有显式 key，避免运行时拼接 i18n key。 */
function updateStatusBadgeLabel(state: UpdateStatus["state"]): string {
  switch (state) {
    case "idle":
      return t("settings.updates.status.idle");
    case "checking":
      return t("settings.updates.status.checking");
    case "up-to-date":
      return t("settings.updates.status.up-to-date");
    case "available":
      return t("settings.updates.status.available");
    case "downloading":
      return t("settings.updates.status.downloading");
    case "downloaded":
      return t("settings.updates.status.downloaded");
    case "installing":
      return t("settings.updates.status.installing");
    case "installed":
      return t("settings.updates.status.installed");
    case "error":
      return t("settings.updates.status.error");
  }
}
