import { useCallback, useEffect, useRef } from "react";
import { clampCursorOffset, isDiscardProtectionRequired } from "@md-editor/core";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import { t } from "@md-editor/i18n";
import type { DraftRevision } from "../../desktop/session-adapter";
import { readDocumentDiskSnapshot } from "../../desktop/file-adapter";
import { runtime } from "../runtime/editor-runtime";
import { applicationWorkspaceOperations, windowOperations } from "../runtime/workspace-operations";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { useDocumentSnapshot } from "../document-store";
import {
  checkpointDraft,
  discardRecoverableRevision,
  findRecoverableRevision,
  listRecoverableDrafts,
  trackDraftProtection,
  RECOVERY_REFRESH_EVENT,
} from "./document-recovery";
import { clearDocumentDiskBaseline, expectedVersionFor } from "./document-disk-sync";
import { settleDocumentInput, settleDocumentInputNow } from "./settle-document-input";

type GetRenderer = EditorUiActionsContextValue["getRendererPorts"];
const CHECKPOINT_INTERVAL_MS = 2000;

export function useDesktopDraftCheckpoints(
  getRenderer: GetRenderer,
  showToast: (notice: string) => void,
) {
  useEffect(() => {
    const document = runtime.document;
    let previous = document.getSnapshot();
    trackDraftProtection(previous);
    const unlisten = document.subscribeTransitions(({ snapshot }) => {
      const before = previous;
      previous = snapshot;
      trackDraftProtection(snapshot, before);
    });
    let pending = false;
    let reportedFailure = false;
    const checkpoint = async () => {
      const access = getRenderer();
      if (pending || (access.status === "available" && access.ports.isComposing())) return;
      pending = true;
      try {
        await checkpointDraft(
          document.getSnapshot(),
          access.status === "available"
            ? (access.ports.getSelectionSnapshot?.().head ?? null)
            : null,
          useDocumentUiStore.getState().hasActiveDocument,
        );
        reportedFailure = false;
      } catch (error) {
        if (!reportedFailure) {
          reportedFailure = true;
          console.warn("Periodic draft checkpoint failed", error);
          showToast(t("draftRecovery.checkpointFailed"));
        }
      } finally {
        pending = false;
      }
    };
    const timer = window.setInterval(() => void checkpoint(), CHECKPOINT_INTERVAL_MS);
    return () => {
      unlisten();
      window.clearInterval(timer);
    };
  }, [getRenderer, showToast]);
}

export function useDesktopRecovery(getRenderer: GetRenderer, showToast: (notice: string) => void) {
  const { documentGeneration, filePath } = useDocumentSnapshot();
  const active = useRef(0);
  const invalidate = useCallback(() => {
    active.current++;
  }, []);
  const refresh = useCallback(async () => {
    const request = ++active.current;
    const snapshot = runtime.document.getSnapshot();
    try {
      const recovery = await listRecoverableDrafts(snapshot);
      if (
        active.current === request &&
        runtime.document.getSnapshot().documentGeneration === snapshot.documentGeneration
      ) {
        useDocumentUiStore.getState().setRecovery(recovery);
      }
    } catch (error) {
      console.warn("Could not list recovery drafts", error);
      if (active.current === request) showToast(t("draftRecovery.readFailed"));
    }
  }, [showToast]);
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    window.addEventListener(RECOVERY_REFRESH_EVENT, onFocus);
    return () => {
      invalidate();
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(RECOVERY_REFRESH_EVENT, onFocus);
    };
  }, [documentGeneration, filePath, invalidate, refresh]);

  const restore = useCallback(
    async (receipt: DraftRevision) => {
      const document = runtime.document;
      if (!(await settleDocumentInput(document, getRenderer))) {
        showToast(t("draftRecovery.inputPending"));
        return;
      }
      const before = document.getSnapshot();
      if (windowOperations.busy() || isDiscardProtectionRequired(before)) {
        showToast(t("draftRecovery.currentDocumentBusy"));
        return;
      }
      const ui = useDocumentUiStore.getState();
      try {
        const initialRenderer = getRenderer();
        await checkpointDraft(
          before,
          initialRenderer.status === "available"
            ? initialRenderer.ports.getSelectionSnapshot().head
            : null,
          ui.hasActiveDocument,
          true,
        );
        const draft = await findRecoverableRevision(receipt);
        if (!draft) {
          showToast(t("draftRecovery.changed"));
          return;
        }
        let matchingDisk = false;
        if (
          draft.filePath &&
          before.filePath === draft.filePath &&
          draft.baselineVersion &&
          !draft.legacy
        ) {
          try {
            const disk = await readDocumentDiskSnapshot(draft.filePath);
            matchingDisk =
              disk?.version === draft.baselineVersion &&
              expectedVersionFor(draft.filePath) === draft.baselineVersion;
          } catch {
            // When the disk cannot be revalidated, recover the Markdown into an untitled copy.
          }
        }
        if (!(await findRecoverableRevision(receipt))) {
          showToast(t("draftRecovery.changed"));
          return;
        }
        const access = getRenderer();
        if (
          !settleDocumentInputNow(document, getRenderer) ||
          document.getSnapshot() !== before ||
          windowOperations.busy()
        ) {
          showToast(t("draftRecovery.currentDocumentBusy"));
          return;
        }
        let restored = false;
        const intoCurrent =
          matchingDisk && access.status === "available" && !access.ports.isReadOnly?.();
        if (intoCurrent) {
          const result = access.ports.applyExternalEdit({
            operationId: `recovery:${crypto.randomUUID()}`,
            expectedGeneration: before.documentGeneration,
            expectedContentRevision: before.contentRevision,
            markdown: draft.markdown,
            selection: "preserve-offset-clamped",
          });
          restored = result.status === "applied" || result.status === "noop";
        } else {
          restored = applicationWorkspaceOperations.commitNavigation(() => {
            const result = document.replaceDocument(
              {
                markdown: draft.markdown,
                savedMarkdown: "",
                filePath: null,
                replaceIntent: "different",
              },
              { kind: "command", commandId: "session.restoreDraft" },
            );
            if (result.status !== "applied" && result.status !== "noop") return false;
            clearDocumentDiskBaseline();
            return true;
          });
        }
        if (!restored) {
          showToast(t("draftRecovery.currentDocumentBusy"));
          return;
        }
        ui.setHasActiveDocument(true);
        ui.setOpenedAsset(null);
        const offset =
          draft.cursorOffset === null
            ? null
            : clampCursorOffset(draft.cursorOffset, draft.markdown);
        const restoredSnapshot = document.getSnapshot();
        await checkpointDraft(restoredSnapshot, offset, true);
        // Only consume the selected revision after the recovered copy is durable.
        if (!(await discardRecoverableRevision(receipt))) showToast(t("draftRecovery.changed"));
        const activeRenderer = getRenderer();
        if (
          offset !== null &&
          activeRenderer.status === "available" &&
          document.getSnapshot() === restoredSnapshot
        ) {
          activeRenderer.ports.setSelection(offset, offset);
        }
      } catch (error) {
        console.warn("Could not recover the requested draft", error);
        showToast(t("draftRecovery.checkpointFailed"));
      } finally {
        await refresh();
      }
    },
    [getRenderer, refresh, showToast],
  );

  const discard = useCallback(
    async (receipt: DraftRevision) => {
      try {
        if (!(await discardRecoverableRevision(receipt))) showToast(t("draftRecovery.changed"));
      } catch (error) {
        console.warn("Could not discard the requested draft", error);
        showToast(t("draftRecovery.checkpointFailed"));
      } finally {
        await refresh();
      }
    },
    [refresh, showToast],
  );
  return { restore, discard };
}
