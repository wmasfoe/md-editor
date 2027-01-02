import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  beginRoutedEditorOpen,
  bindEditorWindowOpenConsumer,
  publishEditorWindowPaths,
  verifyNavigationTarget,
} from "../../desktop/editor-window-routing";
import { runtime } from "../runtime/editor-runtime";
import { useFileTreeStore } from "../stores/file-tree-store";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { positionDocumentNavigation } from "./document-navigation-position";
import type { DocumentActionsController } from "./useDocumentActionsController";

type RendererAccess = Parameters<typeof positionDocumentNavigation>[2];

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
      occupied:
        useDocumentUiStore.getState().hasActiveDocument || runtime.document.getSnapshot().isDirty,
    });
    const unbind = bindEditorWindowOpenConsumer({
      readPaths,
      onError,
      open: async ({ kind, path, navigation, generation, requestId, navigationOnly }) => {
        if (navigationOnly) {
          try {
            await beginRoutedEditorOpen({ generation, requestId });
          } catch {
            return "cancelled";
          }
          const live = runtime.document.getSnapshot();
          if (kind !== "document" || !live.filePath) return "unpositioned";
          const livePath = live.filePath;
          let verificationFailed = false;
          const positioned = await positionDocumentNavigation(
            navigation,
            live,
            latest.current.renderer,
            {
              verifyBeforeApply: async () => {
                try {
                  return await verifyNavigationTarget({ generation, requestId }, livePath);
                } catch {
                  verificationFailed = true;
                  return false;
                }
              },
            },
          );
          if (verificationFailed) return "cancelled";
          return positioned ? "positioned" : "unpositioned";
        }
        const { outcome, snapshot } = await latest.current.loadOpen(kind, path, {
          generation,
          requestId,
        });
        if (outcome === "opened" && kind === "document" && snapshot && navigation !== undefined) {
          // Losing a positioning target never invalidates a successfully loaded document.
          const positioned = await positionDocumentNavigation(
            navigation,
            snapshot,
            latest.current.renderer,
          );
          return positioned ? "positioned" : "unpositioned";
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
    const stopDocumentUi = useDocumentUiStore.subscribe(publish);
    publish();
    return () => {
      disposed = true;
      stopDocument();
      stopWorkspace();
      stopDocumentUi();
      unbind?.();
    };
  }, []);
}
