/**
 * @fileoverview Desktop wiring helpers shared by the dictation host and hook.
 */
import { runtime } from "../app/runtime/editor-runtime";
import { useDocumentUiStore } from "../app/stores/document-ui-store";
import { useReferenceGraphStore } from "../app/stores/reference-graph-store";
import { useConfirmationStore } from "../app/stores/confirmation-store";
import { useCjkTypographyStore } from "../app/stores/cjk-typography-store";
import { useExternalConflictStore } from "../app/stores/external-conflict-store";
import { useLinkUpdateStore } from "../app/stores/link-update-store";
import { hasVisibleDialog } from "./blocking-dialogs.ts";
import type { DictationSelectionSnapshot } from "./editor-adapter.ts";

/** True when a modal, overlay preview, graph or non-editor surface owns the workspace. */
export function isDesktopDictationBlocked(): boolean {
  const documentUi = useDocumentUiStore.getState();
  if (
    !documentUi.hasActiveDocument ||
    documentUi.openedAsset !== null ||
    documentUi.isMdxComponentMenuOpen ||
    documentUi.isInsertTableDialogOpen ||
    documentUi.isHistoryDrawerOpen
  ) {
    return true;
  }
  if (useReferenceGraphStore.getState().isOpen) return true;
  if (useConfirmationStore.getState().confirmation !== null) return true;
  if (useCjkTypographyStore.getState().plan !== null) return true;
  if (useExternalConflictStore.getState().review !== null) return true;
  if (useLinkUpdateStore.getState().dialogOpen) return true;
  // Hidden dialogs (display:none / [hidden]) must not block real editing.
  if (typeof document !== "undefined" && hasVisibleDialog()) return true;
  return false;
}

export function readDesktopDocumentKey(): string {
  const snapshot = runtime.document.getSnapshot();
  return `${snapshot.documentGeneration}:${snapshot.contentRevision}:${snapshot.mode}:${snapshot.filePath ?? ""}`;
}

export function readDesktopSelectionKey(
  ports: {
    readonly getSelectionSnapshot: () => DictationSelectionSnapshot;
    readonly getSelectionRangeCount?: () => number;
  } | null,
): string | null {
  if (!ports) return null;
  const selection = ports.getSelectionSnapshot();
  return `${selection.from}:${selection.to}:${selection.head}:${selection.anchor}:${ports.getSelectionRangeCount?.() ?? 1}`;
}

export function subscribeDesktopDocumentChanges(listener: () => void): () => void {
  return runtime.document.subscribeTransitions(() => {
    listener();
  });
}

/** Subscribe to every store that can block dictation while a session is active. */
export function subscribeDesktopDictationBlocking(listener: () => void): () => void {
  const stores = [
    useDocumentUiStore,
    useReferenceGraphStore,
    useConfirmationStore,
    useCjkTypographyStore,
    useExternalConflictStore,
    useLinkUpdateStore,
  ] as const;
  const unsubscribes = stores.map((store) => store.subscribe(listener));
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
