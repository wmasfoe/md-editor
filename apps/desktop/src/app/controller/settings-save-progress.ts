import {
  getWrittenSettings,
  loadAppSettings,
  publishAppSettingsChanged,
  refreshAppSettingsMenu,
  saveAppSettings,
  SettingsWriteUnconfirmedError,
  type AppSettings,
} from "../settings/app-settings";

interface WrittenRevision {
  readonly revision: number;
  notificationPending: boolean;
  notification?: Promise<void>;
  menuError?: string;
  menuRefresh?: Promise<void>;
}

export interface SettingsSaveSnapshot {
  readonly revision: number;
  readonly settings: AppSettings;
}

export function createSettingsSaveProgress() {
  let written: WrittenRevision | undefined;
  let unconfirmed: SettingsWriteUnconfirmedError | undefined;
  let writing: Promise<void> | undefined;

  function write(
    { revision, settings }: SettingsSaveSnapshot,
    isCurrent: () => boolean,
    onWritten: (persisted: AppSettings) => void,
  ) {
    let record: WrittenRevision | undefined;
    let willNotify = false;
    function commit(persisted: AppSettings, menuError?: string) {
      record = { revision, notificationPending: true, menuError };
      written = record;
      willNotify = isCurrent();
      if (willNotify) onWritten(persisted);
      return willNotify;
    }

    writing = saveAppSettings(settings, { onWritten: commit })
      .then((persisted) => {
        if (!record) commit(persisted ?? settings);
        if (willNotify && record) record.notificationPending = false;
      })
      .catch((error: unknown) => {
        // Some callers forward the existing save operation without its phase observer.
        const committed = getWrittenSettings(error);
        if (!record && committed) commit(committed.settings, committed.menuError);
        if (error instanceof SettingsWriteUnconfirmedError) unconfirmed = error;
        throw error;
      })
      .finally(() => {
        writing = undefined;
      });
    return writing;
  }

  return {
    get pendingDelivery() {
      // A retry already sending its notification must settle before a newer write.
      return writing ?? written?.notification;
    },
    assertWriteConfirmed() {
      if (unconfirmed) throw unconfirmed;
    },
    hasWritten(revision: number) {
      return written?.revision === revision;
    },
    write,
    async notify(loadLatest: () => Promise<AppSettings>, isCurrent: () => boolean) {
      const pending = written;
      if (!pending?.notificationPending) return;
      const latest = await loadLatest();
      if (!isCurrent()) return;
      // Existing receivers accept a complete settings value. Refresh it from storage
      // before retrying so an intervening save is never replaced by the old payload.
      if (!pending.notificationPending) return;
      pending.notification ??= publishAppSettingsChanged(latest)
        .then(() => {
          pending.notificationPending = false;
        })
        .finally(() => {
          pending.notification = undefined;
        });
      await pending.notification;
    },
    async refreshMenu(retry: boolean) {
      const pending = written;
      if (!pending?.menuError) return;
      if (!retry) throw new Error(pending.menuError);
      pending.menuRefresh ??= refreshAppSettingsMenu()
        .then(() => {
          pending.menuError = undefined;
        })
        .finally(() => {
          pending.menuRefresh = undefined;
        });
      await pending.menuRefresh;
    },
  };
}

export async function finishSettingsSave({
  progress,
  initialBroadcastError,
  retry,
  isCurrent,
  clearPreviews,
}: {
  progress: ReturnType<typeof createSettingsSaveProgress>;
  initialBroadcastError?: string;
  retry: boolean;
  isCurrent: () => boolean;
  clearPreviews?: () => Promise<void>;
}) {
  const results = await Promise.allSettled([
    initialBroadcastError
      ? Promise.reject(new Error(initialBroadcastError))
      : progress.notify(loadAppSettings, isCurrent),
    progress.refreshMenu(retry),
    clearPreviews?.(),
  ]);
  const stages = ["设置变更广播失败", "菜单刷新失败", "预览清理失败"];
  const failures = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [
          `${stages[index]}：${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        ]
      : [],
  );
  if (failures.length) throw new Error(`设置已保存，但${failures.join("；")}`);
}
