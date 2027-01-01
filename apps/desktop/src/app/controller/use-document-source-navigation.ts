import { useCallback, useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import { normalizePath } from "@md-editor/file-system";
import {
  beginWorkspaceNavigation,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  isWorkspaceUserNavigationCurrent,
  ownsWorkspaceNavigation,
  useFileTreeStore,
  type WorkspaceNavigationIntent,
} from "../stores/file-tree-store";
import {
  extractReferenceSource,
  LARGE_REFERENCE_DOCUMENT_CHARS,
} from "../references/reference-extraction";
import type { ReferenceLocation } from "../references/reference-index";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { extractReferenceSourceInWorker } from "../references/reference-worker";
import { openInEditorWindow } from "../../desktop/editor-window-routing";
import { positionDocumentNavigation } from "./document-navigation-position";

export interface DocumentSourceNavigationDeps {
  readonly openWorkspaceDocumentAtPath: (
    documentPath: string,
    options: {
      readonly intent: WorkspaceNavigationIntent;
      readonly signal: AbortSignal;
    },
  ) => Promise<DocumentSnapshot | null>;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly getSnapshot: () => DocumentSnapshot;
  readonly arePathsEquivalent: (left: string, right: string) => Promise<boolean>;
}

function isSameDocumentRevision(before: DocumentSnapshot, current: DocumentSnapshot): boolean {
  return (
    before.documentGeneration === current.documentGeneration &&
    before.contentRevision === current.contentRevision
  );
}

export async function resolveReferenceLine(
  location: Pick<ReferenceLocation, "line" | "occurrence">,
  markdown: string,
  signal: AbortSignal,
): Promise<number | null> {
  if (!location.occurrence) return location.line;
  const { key, ordinal, count } = location.occurrence;
  const current =
    markdown.length > LARGE_REFERENCE_DOCUMENT_CHARS
      ? await extractReferenceSourceInWorker(markdown, signal)
      : extractReferenceSource(markdown);
  const index = current.occurrences.findIndex(
    (occurrence) =>
      occurrence.key === key && occurrence.ordinal === ordinal && occurrence.count === count,
  );
  return current.lines[index] ?? null;
}

export function useDocumentSourceNavigation(
  deps: DocumentSourceNavigationDeps,
): (location: ReferenceLocation) => Promise<void> {
  const { openWorkspaceDocumentAtPath, getRendererPorts, getSnapshot, arePathsEquivalent } = deps;
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  return useCallback(
    async (location: ReferenceLocation) => {
      pending.current?.abort();
      const intent = beginWorkspaceNavigation();
      const userNavigationVersion = getWorkspaceUserNavigationVersion();
      let session = useFileTreeStore.getState().workspaceSession;
      let asset = useDocumentUiStore.getState().openedAsset;
      const controller = new AbortController();
      pending.current = controller;
      const { signal } = controller;
      function flushEdits(): DocumentSnapshot {
        const access = getRendererPorts();
        if (access.status === "available") access.ports.flushPendingEdits?.();
        return getSnapshot();
      }
      function isCurrent(snapshot: DocumentSnapshot): boolean {
        const current = flushEdits();
        return (
          !signal.aborted &&
          isWorkspaceUserNavigationCurrent(session, userNavigationVersion) &&
          useDocumentUiStore.getState().openedAsset === asset &&
          isSameDocumentRevision(snapshot, current) &&
          snapshot.filePath === current.filePath
        );
      }

      try {
        if (!ownsWorkspaceNavigation(intent)) return;
        const before = flushEdits();
        const sourcePath = location.sourcePath;
        const alreadyOpen =
          before.filePath !== null &&
          (normalizePath(before.filePath) === normalizePath(sourcePath) ||
            (await arePathsEquivalent(before.filePath, sourcePath)));
        if (!ownsWorkspaceNavigation(intent) || !isCurrent(before)) return;

        let target = before;
        if (!alreadyOpen) {
          if (isTauri()) {
            const { line, occurrence } = location;
            const routed = await openInEditorWindow("document", sourcePath, {
              kind: "reference",
              line,
              ...(occurrence ? { occurrence } : {}),
            });
            if (routed.outcome === "cancelled") return;
            if (routed.outcome !== "positioned") {
              throw new Error("The selected Markdown reference has changed");
            }
            return;
          }
          const opened = await openWorkspaceDocumentAtPath(sourcePath, { intent, signal });
          if (
            !opened ||
            getWorkspaceUserNavigationVersion() !== userNavigationVersion ||
            useDocumentUiStore.getState().openedAsset !== null
          )
            return;
          target = opened;
          session = useFileTreeStore.getState().workspaceSession;
          asset = null;
        }
        if (!isCurrent(target)) return;
        // Read positions from the live LF buffer. Indexed disk offsets may use CRLF or predate edits.
        const line = await resolveReferenceLine(location, target.markdown, signal);
        if (!isCurrent(target)) return;
        if (line === null) throw new Error("The selected Markdown reference has changed");
        const positioned = await positionDocumentNavigation(
          {
            kind: "reference",
            line: location.line,
            ...(location.occurrence ? { occurrence: location.occurrence } : {}),
          },
          target,
          { getRendererPorts },
          { signal, isCurrent: () => isCurrent(target), getSnapshot, focusLine: false },
        );
        if (!positioned && isCurrent(target) && !signal.aborted) {
          throw new Error("The selected Markdown reference has changed");
        }
      } catch (error) {
        if (!signal.aborted && isWorkspaceUserNavigationCurrent(session, userNavigationVersion))
          throw error;
      } finally {
        endWorkspaceNavigation(intent);
        if (pending.current === controller) pending.current = null;
      }
    },
    [arePathsEquivalent, getRendererPorts, getSnapshot, openWorkspaceDocumentAtPath],
  );
}
