import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentState } from "@md-editor/core";

type GetRenderer = EditorUiActionsContextValue["getRendererPorts"];

export function settleDocumentInputNow(document: DocumentState, getRenderer: GetRenderer): boolean {
  const access = getRenderer();
  if (document.isMutationBusy?.()) return false;
  if (access.status !== "available") return true;
  const { ports } = access;
  return !ports.isComposing() && (ports.settlePendingEdits?.() ?? false);
}

/** Let the platform finalize IME before asking the editor to commit widget edits. */
export async function settleDocumentInput(
  document: DocumentState,
  getRenderer: GetRenderer,
): Promise<boolean> {
  const initial = getRenderer();
  if (initial.status !== "available" || !initial.ports.isComposing()) {
    return settleDocumentInputNow(document, getRenderer);
  }
  const { ports } = initial;
  const { documentGeneration } = document.getSnapshot();
  if (globalThis.document.activeElement instanceof HTMLElement)
    globalThis.document.activeElement.blur();
  const deadline = performance.now() + 1000;
  do {
    await new Promise<void>((resolve) => setTimeout(resolve, 16));
    const current = getRenderer();
    if (
      current.status !== "available" ||
      current.ports !== ports ||
      document.getSnapshot().documentGeneration !== documentGeneration
    )
      return false;
    if (!ports.isComposing()) return settleDocumentInputNow(document, getRenderer);
  } while (performance.now() < deadline);
  return false;
}
