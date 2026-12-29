import { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { createDesktopWorkspaceSearch } from "../search/desktop-workspace-search";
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

/** Own the search service for the window, including time spent outside the sidebar. */
export function useWorkspaceSearchWindow() {
  const [workspaceSearch, setWorkspaceSearch] = useState<WorkspaceTextSearch | null>(null);
  useEffect(() => {
    const service = createDesktopWorkspaceSearch();
    setWorkspaceSearch(service);
    return () => service.dispose();
  }, []);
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
  return { workspaceSearch, openWorkspaceSearch, recordOpenedSource, getOpenedSource };
}
