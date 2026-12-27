import { useCallback, useEffect, useRef } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import {
  normalizePath,
  type MarkdownDocumentFile,
  type RuntimeFileService,
} from "@md-editor/file-system";
import {
  extractReferenceSource,
  LARGE_REFERENCE_DOCUMENT_CHARS,
} from "../references/reference-extraction";
import type { ReferenceLocation } from "../references/reference-index";
import { extractReferenceSourceInWorker } from "../references/reference-worker";

export interface DocumentSourceNavigationDeps {
  readonly ensureDiscardAllowed: () => Promise<boolean>;
  readonly fileService: Pick<RuntimeFileService, "openDocumentAtPath">;
  readonly replaceDocument: (document: MarkdownDocumentFile, sourcePath?: string) => void;
  readonly refreshFolderForDocumentPath: (documentPath: string) => Promise<void>;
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

async function resolveReferenceLine(
  location: ReferenceLocation,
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
  const {
    ensureDiscardAllowed,
    fileService,
    replaceDocument,
    refreshFolderForDocumentPath,
    getRendererPorts,
    getSnapshot,
    arePathsEquivalent,
  } = deps;
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  return useCallback(
    async (location: ReferenceLocation) => {
      pending.current?.abort();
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
          isSameDocumentRevision(snapshot, current) &&
          snapshot.filePath === current.filePath
        );
      }

      try {
        const before = flushEdits();
        const sourcePath = location.sourcePath;
        const alreadyOpen =
          before.filePath !== null &&
          (normalizePath(before.filePath) === normalizePath(sourcePath) ||
            (await arePathsEquivalent(before.filePath, sourcePath)));
        if (!isCurrent(before)) return;

        let target = before;
        if (!alreadyOpen) {
          if (!(await ensureDiscardAllowed()) || signal.aborted) return;
          // Save and Continue can assign the first path. Capture the authorized state after saving.
          const authorized = flushEdits();
          if (!isSameDocumentRevision(before, authorized)) return;
          const document = await fileService.openDocumentAtPath(sourcePath);
          if (!isCurrent(authorized)) return;
          replaceDocument(document, sourcePath);
          target = getSnapshot();
          if (
            !target.filePath ||
            normalizePath(target.filePath) !== normalizePath(document.filePath)
          )
            return;
          await refreshFolderForDocumentPath(document.filePath);
        }
        if (!isCurrent(target)) return;
        // Read positions from the live LF buffer. Indexed disk offsets may use CRLF or predate edits.
        const line = await resolveReferenceLine(location, target.markdown, signal);
        if (!isCurrent(target)) return;
        if (line === null) throw new Error("The selected Markdown reference has changed");
        const access = getRendererPorts();
        if (access.status === "available") access.ports.scrollToLine(line);
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        if (pending.current === controller) pending.current = null;
      }
    },
    [
      arePathsEquivalent,
      ensureDiscardAllowed,
      fileService,
      getRendererPorts,
      getSnapshot,
      refreshFolderForDocumentPath,
      replaceDocument,
    ],
  );
}
