import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { DocumentSnapshot } from "@md-editor/core";
import {
  bindEditorWindowOpenConsumer,
  publishEditorWindowPaths,
} from "../../desktop/editor-window-routing";
import { runtime } from "../runtime/editor-runtime";
import { useFileTreeStore } from "../stores/file-tree-store";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { expectedVersionFor } from "./document-disk-sync";
import { resolveReferenceLine } from "./use-document-source-navigation";
import type { DocumentActionsController } from "./useDocumentActionsController";

type RendererAccess = Pick<
  EditorUiActionsContextValue,
  "getRendererPorts" | "jumpToMarkdownFragment"
>;

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

async function positionOpenedDocument(
  input: unknown,
  target: DocumentSnapshot,
  ports: RendererAccess,
): Promise<void> {
  const navigation = object(input);
  if (!navigation || !target.filePath) return;
  const current = () => {
    const snapshot = runtime.document.getSnapshot();
    return (
      snapshot.documentGeneration === target.documentGeneration &&
      snapshot.contentRevision === target.contentRevision &&
      snapshot.filePath === target.filePath &&
      useDocumentUiStore.getState().openedAsset === null
    );
  };
  let line: number | null = null;
  let selection: { from: number; to: number } | null = null;
  if (navigation.kind === "reference") {
    const occurrence = object(navigation.occurrence);
    if ((!natural(navigation.line) || navigation.line === 0) && navigation.line !== null) return;
    if (
      navigation.occurrence !== undefined &&
      (!occurrence ||
        typeof occurrence.key !== "string" ||
        !natural(occurrence.ordinal) ||
        !natural(occurrence.count))
    )
      return;
    line = await resolveReferenceLine(
      {
        line: navigation.line,
        ...(occurrence &&
        typeof occurrence.key === "string" &&
        natural(occurrence.ordinal) &&
        natural(occurrence.count)
          ? {
              occurrence: {
                key: occurrence.key,
                ordinal: occurrence.ordinal,
                count: occurrence.count,
              },
            }
          : {}),
      },
      target.markdown,
      new AbortController().signal,
    );
    if (line === null) return;
  } else if (navigation.kind === "search") {
    const match = object(navigation.match);
    if (
      !match ||
      typeof navigation.version !== "string" ||
      expectedVersionFor(target.filePath) !== navigation.version ||
      !natural(match.from) ||
      !natural(match.to) ||
      !natural(match.line) ||
      match.line === 0 ||
      match.to <= match.from ||
      match.to > target.markdown.length
    )
      return;
    line = match.line;
    selection = { from: match.from, to: match.to };
  } else if (navigation.kind !== "fragment" || typeof navigation.fragment !== "string") {
    return;
  }

  // The renderer may still be mounting, or may not have consumed the just-published
  // document generation. Give it the same short layout window as search navigation.
  for (let frame = 0; frame < 12 && current(); frame++) {
    const access = ports.getRendererPorts();
    if (access.status === "available" && !access.ports.isComposing()) {
      const renderer = access.ports.getSelectionSnapshot();
      if (
        renderer.documentGeneration === target.documentGeneration &&
        renderer.contentRevision === target.contentRevision
      ) {
        if (typeof navigation.fragment === "string" && navigation.kind === "fragment") {
          if (navigation.fragment)
            ports.jumpToMarkdownFragment(target.markdown, navigation.fragment);
          else access.ports.scrollToLine(1);
        } else if (line !== null) {
          if (selection) access.ports.setSelection(selection.from, selection.to);
          access.ports.scrollToLine(line, { select: false, focus: true });
        }
        return;
      }
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
  }
}

export function useEditorWindowOpens(
  loadOpen: DocumentActionsController["loadRoutedOpen"],
  renderer: RendererAccess,
  showToast: (message: string) => void,
): void {
  const latest = useRef({ loadOpen, renderer, showToast });
  latest.current = { loadOpen, renderer, showToast };
  useEffect(() => {
    if (!isTauri()) return;
    const onError = (error: unknown) =>
      latest.current.showToast(error instanceof Error ? error.message : String(error));
    const readPaths = () => ({
      documentPath: runtime.document.getSnapshot().filePath,
      workspacePath: useFileTreeStore.getState().folder?.rootPath ?? null,
    });
    const unbind = bindEditorWindowOpenConsumer({
      readPaths,
      onError,
      open: async ({ kind, path, navigation, generation, requestId }) => {
        const { outcome, snapshot } = await latest.current.loadOpen(kind, path, {
          generation,
          requestId,
        });
        if (outcome === "opened" && kind === "document" && snapshot && navigation !== undefined) {
          // Losing a positioning target never invalidates a successfully loaded document.
          void positionOpenedDocument(navigation, snapshot, latest.current.renderer).catch(onError);
        }
        return outcome;
      },
    });
    let scheduled = false;
    let disposed = false;
    const publish = () => {
      if (scheduled) return;
      scheduled = true;
      // A document and its workspace are committed synchronously by the same navigation.
      queueMicrotask(() => {
        scheduled = false;
        if (!disposed) void publishEditorWindowPaths().catch(onError);
      });
    };
    const stopDocument = runtime.document.subscribeTransitions(publish);
    const stopWorkspace = useFileTreeStore.subscribe(publish);
    publish();
    return () => {
      disposed = true;
      stopDocument();
      stopWorkspace();
      unbind?.();
    };
  }, []);
}
