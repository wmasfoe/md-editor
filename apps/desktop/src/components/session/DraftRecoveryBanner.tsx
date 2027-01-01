import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { dialogButtonClassName } from "@md-editor/app-ui";
import { basename } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import { useEffect, useState } from "react";
import { RECOVERY_OPEN_EVENT } from "../../app/controller/document-recovery";
import type { DraftRevision, RecoveryList } from "../../desktop/session-adapter";

export interface DraftRecoveryBannerProps {
  readonly recovery: RecoveryList;
  readonly onRestore: (draft: DraftRevision) => Promise<void>;
  readonly onDiscard: (draft: DraftRevision) => Promise<void>;
}

function revisionKey(draft: DraftRevision): string {
  return `${draft.documentId}/${draft.revision}`;
}

export function DraftRecoveryBanner({ recovery, onRestore, onDiscard }: DraftRecoveryBannerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [selection, setSelection] = useState<string>();
  const [confirmDiscard, setConfirmDiscard] = useState<string>();
  const { drafts, preservedUnreadable } = recovery;
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(RECOVERY_OPEN_EVENT, show);
    return () => window.removeEventListener(RECOVERY_OPEN_EVENT, show);
  }, []);

  if (drafts.length === 0 && preservedUnreadable === 0) return null;
  const selected = drafts.find((draft) => revisionKey(draft) === selection) ?? drafts[0];
  const discardConfirmed = selected !== undefined && confirmDiscard === revisionKey(selected);
  const close = () => {
    if (pending) return;
    setOpen(false);
    setConfirmDiscard(undefined);
  };
  const act = async (operation: (draft: DraftRevision) => Promise<void>) => {
    if (!selected || pending) return;
    setPending(true);
    try {
      await operation(selected);
    } finally {
      setPending(false);
      setConfirmDiscard(undefined);
    }
  };

  return (
    <>
      <div
        role="status"
        className="flex shrink-0 flex-wrap items-center gap-2 bg-[var(--theme-bg-muted)] px-4 py-1 text-xs text-[var(--theme-text)]"
      >
        {drafts.length ? (
          <button type="button" className={dialogButtonClassName} onClick={() => setOpen(true)}>
            {t("draftRecovery.open")}
          </button>
        ) : null}
        {preservedUnreadable > 0 ? <span>{t("draftRecovery.unreadable")}</span> : null}
      </div>
      <Dialog open={open && drafts.length > 0} onClose={close} className="fixed inset-0 z-[60]">
        <DialogBackdrop className="fixed inset-0 bg-[var(--theme-surface)]/40" />
        <div className="fixed inset-0 grid place-items-center p-4">
          <DialogPanel className="ink-glass-surface ink-pop-in flex max-h-[calc(100dvh-2rem)] w-[min(640px,100%)] min-w-0 flex-col gap-3 overflow-hidden rounded-xl border-0 p-5">
            <DialogTitle className="text-sm font-semibold text-[var(--theme-title)]">
              {t("draftRecovery.open")}
            </DialogTitle>
            <select
              aria-label={t("draftRecovery.choose")}
              value={selected ? revisionKey(selected) : ""}
              disabled={pending}
              onChange={(event) => {
                setSelection(event.currentTarget.value);
                setConfirmDiscard(undefined);
              }}
              className="min-h-8 max-w-full shrink-0 truncate rounded-lg bg-[var(--theme-bg-muted)] pl-2 pr-6 text-sm text-[var(--theme-text)] focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)]"
            >
              {drafts.map((draft) => (
                <option key={revisionKey(draft)} value={revisionKey(draft)}>
                  {draft.source === "before-history-restore"
                    ? t("draftRecovery.beforeHistoryRestore")
                    : draft.historySnapshot
                      ? t("draftRecovery.historySnapshot")
                      : draft.filePath
                        ? basename(draft.filePath)
                        : t("draftRecovery.untitled")}
                  {draft.modifiedAt > 0 ? ` · ${new Date(draft.modifiedAt).toLocaleString()}` : ""}
                </option>
              ))}
            </select>
            {selected?.filePath ? (
              <div
                className="shrink-0 truncate text-xs text-[var(--theme-muted)]"
                title={selected.filePath}
              >
                {selected.filePath}
              </div>
            ) : null}
            <pre
              role="region"
              aria-label={t("draftRecovery.preview")}
              tabIndex={0}
              className="min-h-12 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--theme-surface)] p-3 text-xs text-[var(--theme-text)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--theme-primary)]"
            >
              {selected?.markdown || t("draftRecovery.empty")}
            </pre>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                className={dialogButtonClassName}
                onClick={close}
              >
                {t("common.close")}
              </button>
              <button
                type="button"
                disabled={pending}
                className={dialogButtonClassName}
                onClick={() => {
                  if (discardConfirmed) void act(onDiscard);
                  else if (selected) setConfirmDiscard(revisionKey(selected));
                }}
              >
                {t(discardConfirmed ? "draftRecovery.confirmDiscard" : "draftRecovery.discard")}
              </button>
              <button
                type="button"
                disabled={pending}
                className={dialogButtonClassName}
                onClick={() => void act(onRestore)}
              >
                {t("draftRecovery.restore")}
              </button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
}
