import type { AppSettings } from "../settings/app-settings";

/** One open can refresh its read without replacing the waiting save intent. */
export function createSettingsReopen(isCurrent: () => boolean) {
  let resolve!: (opened: boolean) => void;
  const ready = new Promise<boolean>((done) => {
    resolve = done;
  });
  let readAttempt = 0;
  let queuedSave: Promise<void> | undefined;
  let failed = false;

  return {
    get failed() {
      return failed;
    },
    refresh(
      read: () => Promise<AppSettings>,
      beforeOpen: () => Promise<void>,
      onOpen: (settings: AppSettings) => void,
      onError: (error: unknown) => void,
    ) {
      const attempt = ++readAttempt;
      const isLatest = () => isCurrent() && attempt === readAttempt;
      void Promise.all([read(), beforeOpen()])
        .then(([settings]) => {
          if (!isLatest()) return;
          onOpen(settings);
          resolve(true);
        })
        .catch((error: unknown) => {
          if (!isLatest()) return;
          failed = true;
          onError(error);
          resolve(false);
        });
    },
    saveWhenReady(save: () => Promise<void>) {
      queuedSave ??= ready.then(async (opened) => {
        if (opened && isCurrent()) await save();
      });
      return queuedSave;
    },
    cancel() {
      readAttempt += 1;
      resolve(false);
    },
  };
}
