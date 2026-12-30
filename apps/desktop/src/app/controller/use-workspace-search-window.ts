import { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import type * as searchBundle from "../search/workspace-search-bundle";
import type { WorkspaceTextSearch } from "../search/workspace-search-types";
import { eligibleSearchSelection } from "../search/search-selection";
import { useFileTreeStore } from "../stores/file-tree-store";
import { useSidebarStore } from "../stores/sidebar-store";
import { useWorkspaceSearchUiStore } from "../stores/workspace-search-ui-store";
import { setSidebarVisible } from "./sidebar-visibility";
import { runtime } from "../runtime/editor-runtime";

interface OpenedSearchSource {
  readonly session: number;
  readonly generation: number;
  readonly sourcePath: string;
  readonly canonicalPath: string;
}

export type WorkspaceSearchBundle = typeof searchBundle;
type LoadedWorkspaceSearch = {
  readonly bundle: WorkspaceSearchBundle;
  readonly service: WorkspaceTextSearch;
};
let bundlePromise: Promise<WorkspaceSearchBundle> | undefined;

/** Own the search service for the window, loading the search engine only after first activation. */
export function useWorkspaceSearchWindow() {
  const activated = useWorkspaceSearchUiStore((state) => state.activated);
  const [loaded, setLoaded] = useState<LoadedWorkspaceSearch | "failed" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!activated) return;
    let disposed = false;
    let service: WorkspaceTextSearch | null = null;
    // The navigation host and results panel use this same load, including on retry.
    const pending = (bundlePromise ??= import("../search/workspace-search-bundle"));
    void pending
      .then((bundle) => {
        if (disposed) return;
        service = bundle.createDesktopWorkspaceSearch();
        setLoaded({ bundle, service });
      })
      .catch(() => {
        if (bundlePromise === pending) bundlePromise = undefined;
        if (!disposed) setLoaded("failed");
      });
    return () => {
      disposed = true;
      service?.dispose();
      setLoaded(null);
    };
  }, [activated, attempt]);
  const ready = loaded === "failed" ? null : loaded;
  const retryWorkspaceSearch =
    loaded === "failed"
      ? () => {
          setLoaded(null);
          setAttempt(attempt + 1);
        }
      : undefined;
  const openedSource = useRef<OpenedSearchSource | null>(null);
  const recordOpenedSource = useCallback(
    (sourcePath: string, canonicalPath: string, generation: number) => {
      openedSource.current = {
        sourcePath,
        canonicalPath,
        generation,
        session: useFileTreeStore.getState().workspaceSession,
      };
    },
    [],
  );
  const getOpenedSource = useCallback(() => {
    const record = openedSource.current;
    const snapshot = runtime.document.getSnapshot();
    return record &&
      record.session === useFileTreeStore.getState().workspaceSession &&
      record.generation === snapshot.documentGeneration &&
      record.canonicalPath === snapshot.filePath
      ? record.sourcePath
      : null;
  }, []);
  const openWorkspaceSearch = useCallback(() => {
    let seed: string | null = null;
    const folder = useFileTreeStore.getState().folder;
    const editor = document.querySelector<HTMLElement>("[data-desktop-editor-root] .cm-editor");
    if (
      folder &&
      editor &&
      document.activeElement?.closest(".cm-content") &&
      editor.contains(document.activeElement)
    ) {
      const view = EditorView.findFromDOM(editor);
      if (view && !view.composing && view.state.selection.ranges.length === 1) {
        const { anchor, head } = view.state.selection.main;
        seed = eligibleSearchSelection(anchor, head, (from, to) => view.state.sliceDoc(from, to));
      }
    }
    useSidebarStore.getState().setSidebarMode("files");
    setSidebarVisible(true, "shortcut");
    useWorkspaceSearchUiStore.getState().requestSearch(seed);
  }, []);
  return {
    workspaceSearch: ready?.service ?? null,
    workspaceSearchBundle: ready?.bundle,
    retryWorkspaceSearch,
    openWorkspaceSearch,
    recordOpenedSource,
    getOpenedSource,
  };
}
