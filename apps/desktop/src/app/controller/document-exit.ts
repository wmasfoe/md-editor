import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import { documentEditLock, runtime } from "../runtime/editor-runtime";
import { windowOperations } from "../runtime/workspace-operations";
import { settleDocumentInputNow } from "./settle-document-input";
import { awaitDraftRetirement } from "./document-recovery";

type Identity = Pick<DocumentSnapshot, "documentGeneration" | "contentRevision" | "filePath">;
type ExitResult = "completed" | "busy" | "retirement-blocked";

/** Keep renderer edits and mutations out of the interval between durability checks and exit. */
export async function runAtDocumentExit(
  target: Identity,
  getRenderer: EditorUiActionsContextValue["getRendererPorts"],
  exit: (snapshot: DocumentSnapshot) => Promise<void>,
): Promise<ExitResult> {
  const document = runtime.document;
  if (!settleDocumentInputNow(document, getRenderer) || windowOperations.busy()) return "busy";
  const current = document.getSnapshot();
  if (
    target.documentGeneration !== current.documentGeneration ||
    target.contentRevision !== current.contentRevision ||
    target.filePath !== current.filePath ||
    current.persistenceStatus.kind !== "verified"
  )
    return "busy";
  const wasLocked = document.getEditSignal?.()?.aborted === true;
  if (!wasLocked && !documentEditLock.setLocked(current, true)) return "busy";
  const release = windowOperations.tryAcquireExclusive();
  const refreshRenderer = () => {
    const access = getRenderer();
    if (access.status === "available") access.ports.refreshDocumentEditPolicy?.();
  };
  try {
    if (!release) return "busy";
    refreshRenderer();
    try {
      // A clean snapshot may have just undone a checkpoint that is still crossing IPC.
      await awaitDraftRetirement(current);
    } catch (error) {
      console.warn("Could not settle earlier draft revisions before exit", error);
      return "retirement-blocked";
    }
    await exit(current);
    return "completed";
  } finally {
    release?.();
    if (!wasLocked) {
      documentEditLock.setLocked(current, false);
      refreshRenderer();
    }
  }
}
