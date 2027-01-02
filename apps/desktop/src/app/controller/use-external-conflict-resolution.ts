import { useCallback } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import { useTranslation } from "@md-editor/i18n";
import { runtime } from "../runtime/editor-runtime";
import { useExternalConflictStore } from "../stores/external-conflict-store";
import { conflictReviewTargetsDocument, loadDiskVersion } from "./document-disk-sync";
import { desktopDiskSyncPorts } from "./desktop-disk-sync-ports";
import { confirmDraftRevision, draftInstance, releaseDraftProtection } from "./document-recovery";
import { settleDocumentInput, settleDocumentInputNow } from "./settle-document-input";

/** Resolve a review only for the document identity that created it. */
export function useExternalConflictResolution(
  saveDocument: (forceDialog?: boolean) => Promise<boolean>,
  showToast: (message: string | null) => void,
  getRenderer: EditorUiActionsContextValue["getRendererPorts"],
  persistDraft: (current: DocumentSnapshot) => Promise<boolean>,
) {
  const { t } = useTranslation();
  return useCallback(
    async (choice: "load-disk" | "keep-draft" | "save-as") => {
      const review = useExternalConflictStore.getState().review;
      useExternalConflictStore.getState().closeReview();
      if (!review) return;
      if (!conflictReviewTargetsDocument(review, runtime.document.getSnapshot())) {
        showToast(t("toasts.externalChangeReviewExpired"));
        return;
      }
      if (choice === "load-disk") {
        const document = runtime.document;
        if (!(await settleDocumentInput(document, getRenderer))) {
          showToast(t("draftRecovery.inputPending"));
          return;
        }
        const current = document.getSnapshot();
        if (
          !conflictReviewTargetsDocument(review, current) ||
          current.markdown !== review.draftMarkdown
        ) {
          showToast(t("toasts.externalChangeReviewExpired"));
          return;
        }
        if (!(await persistDraft(current))) {
          showToast(t("draftRecovery.checkpointFailed"));
          return;
        }
        if (document.getSnapshot() !== current || current.persistenceStatus.kind !== "verified") {
          showToast(t("toasts.externalChangeLoadFailed"));
          return;
        }
        const instance = draftInstance(current);
        const result = await loadDiskVersion(desktopDiskSyncPorts, review, () =>
          settleDocumentInputNow(document, getRenderer),
        );
        if (result.kind !== "refreshed") {
          showToast(t("toasts.externalChangeLoadFailed"));
          return;
        }
        const latest = document.getSnapshot();
        if (latest.documentGeneration === current.documentGeneration && !latest.isDirty) {
          if (!(await releaseDraftProtection(latest)))
            showToast(t("draftRecovery.checkpointFailed"));
        }
        try {
          await confirmDraftRevision(instance, current.stateRevision);
        } catch (error) {
          console.warn("Could not retire the discarded draft", error);
          showToast(t("draftRecovery.checkpointFailed"));
        }
      } else if (choice === "save-as") {
        await saveDocument(true);
      }
    },
    [getRenderer, persistDraft, saveDocument, showToast, t],
  );
}
