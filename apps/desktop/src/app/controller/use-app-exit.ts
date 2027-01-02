import { useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "@md-editor/i18n";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import {
  bindEditorExitHandler,
  type EditorExitRequest,
} from "../../desktop/editor-window-exit-events";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import { windowOperations } from "../runtime/workspace-operations";
import { useConfirmationStore } from "../stores/confirmation-store";
import { awaitDraftRetirement, verifyDraftReceipt } from "./document-recovery";
import { settleDocumentInput, settleDocumentInputNow } from "./settle-document-input";
import type { DocumentActionsController } from "./useDocumentActionsController";

export function prepareAppUpdate(): Promise<string | null> {
  return invoke<string | null>("prepare_app_update");
}

export function finishAppUpdate(id: string, restart: boolean): Promise<void> {
  return invoke("finish_app_update", { id, restart });
}

export function useAppExit(
  getRendererPorts: EditorUiActionsContextValue["getRendererPorts"],
  decideDiscard: DocumentActionsController["decideDiscard"],
): void {
  const latest = useRef({ getRendererPorts, decideDiscard });
  latest.current = { getRendererPorts, decideDiscard };

  useEffect(() => {
    if (!isTauri()) return;
    let active: { id: string; release?: () => void } | null = null;

    const refreshRenderer = () => {
      const access = latest.current.getRendererPorts();
      if (access.status === "available") access.ports.refreshDocumentEditPolicy?.();
    };
    const documentState = runtime.document;
    const reply = (message: EditorExitRequest, ready: boolean, error?: string) =>
      invoke("reply_app_exit", { ...message, ready, error });
    const onRequest = async (request: EditorExitRequest) => {
      if (request.phase === "thaw") {
        if (active?.id !== request.id) return;
        active.release?.();
        active = null;
        return;
      }
      if (request.phase === "freeze") {
        if (active) {
          await reply(request, false, t("draftRecovery.currentDocumentBusy"));
          return;
        }
        const transaction = { id: request.id, release: undefined as (() => void) | undefined };
        active = transaction;
        if (
          useConfirmationStore.getState().hasPendingConfirmation() ||
          !(await settleDocumentInput(documentState, latest.current.getRendererPorts))
        ) {
          await reply(request, false, t("draftRecovery.inputPending"));
          return;
        }
        if (active !== transaction) return;
        const current = documentState.getSnapshot();
        const release = windowOperations.tryFreeze();
        if (!release) {
          await reply(request, false, t("draftRecovery.currentDocumentBusy"));
          return;
        }
        const wasLocked = documentState.getEditSignal?.()?.aborted === true;
        if (!wasLocked && !documentEditLock.setLocked(current, true)) {
          release();
          await reply(request, false, t("draftRecovery.currentDocumentBusy"));
          return;
        }
        transaction.release = () => {
          release();
          if (!wasLocked) documentEditLock.setLocked(documentState.getSnapshot(), false);
          refreshRenderer();
        };
        refreshRenderer();
        await reply(request, true);
        return;
      }
      const transaction = active;
      const stillFrozen = () => active === transaction;
      if (!transaction?.release || transaction.id !== request.id) {
        await reply(request, false, t("draftRecovery.currentDocumentBusy"));
        return;
      }
      const decision = await latest.current.decideDiscard(undefined, stillFrozen, true);
      if (!("document" in decision)) {
        await reply(
          request,
          false,
          decision.kind === "failed" ? t("draftRecovery.checkpointFailed") : undefined,
        );
        return;
      }
      if (
        !stillFrozen() ||
        !settleDocumentInputNow(documentState, latest.current.getRendererPorts)
      ) {
        await reply(request, false, t("draftRecovery.inputPending"));
        return;
      }
      const current = documentState.getSnapshot();
      if (
        current.documentGeneration !== decision.document.documentGeneration ||
        current.contentRevision !== decision.document.contentRevision ||
        current.filePath !== decision.document.filePath ||
        current.persistenceStatus.kind !== "verified"
      ) {
        await reply(request, false, t("draftRecovery.currentDocumentBusy"));
        return;
      }
      await awaitDraftRetirement(current);
      const draftVerified =
        !decision.draftReceipt ||
        (await verifyDraftReceipt(decision.draftReceipt, current.markdown));
      if (!draftVerified || !stillFrozen() || documentState.getSnapshot() !== current) {
        await reply(request, false, t("draftRecovery.checkpointFailed"));
        return;
      }
      await reply(request, true);
    };

    const unbind = bindEditorExitHandler((payload) => {
      void onRequest(payload).catch((error: unknown) =>
        reply(payload, false, error instanceof Error ? error.message : String(error)).catch(
          console.error,
        ),
      );
    });

    return () => {
      active?.release?.();
      active = null;
      unbind();
    };
  }, []);
}
