import { useCallback } from "react";
import { useTranslation } from "@md-editor/i18n";
import { runtime } from "../runtime/editor-runtime";
import { useExternalConflictStore } from "../stores/external-conflict-store";
import { conflictReviewTargetsDocument, loadDiskVersion } from "./document-disk-sync";
import { desktopDiskSyncPorts } from "./desktop-disk-sync-ports";

/** Resolve a review only for the document identity that created it. */
export function useExternalConflictResolution(
  saveDocument: (forceDialog?: boolean) => Promise<boolean>,
  showToast: (message: string | null) => void,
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
        const result = await loadDiskVersion(desktopDiskSyncPorts, review);
        if (result.kind !== "refreshed") showToast(t("toasts.externalChangeLoadFailed"));
      } else if (choice === "save-as") {
        await saveDocument(true);
      }
    },
    [saveDocument, showToast, t],
  );
}
