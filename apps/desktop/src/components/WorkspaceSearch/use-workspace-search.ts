import { useCallback, useEffect, useRef, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
  WorkspaceTextSearch,
} from "../../app/search/workspace-search-types";
import { useDocumentSnapshot } from "../../app/document-store";
import { useFileTreeStore } from "../../app/stores/file-tree-store";

interface SearchView {
  readonly generation: number | null;
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly progress: WorkspaceSearchProgress | null;
  readonly status: "idle" | "loading" | WorkspaceSearchResult["status"];
}

const emptyView: SearchView = { generation: null, groups: [], progress: null, status: "idle" };

/** The window owns the service; invalidate immediately before scheduling the next query. */
export function useWorkspaceSearch(active: boolean) {
  const { getRendererPorts } = useEditorUiActions();
  const { workspaceSearch } = useDesktopEditorActions();
  const service = useRef<WorkspaceTextSearch | null>(null);
  service.current = workspaceSearch ?? null;
  const requestVersion = useRef(0);
  const [query, setQueryState] = useState("");
  const [caseSensitive, setCaseSensitiveState] = useState(false);
  const [view, setView] = useState<SearchView>(emptyView);
  const folder = useFileTreeStore((state) => state.folder);
  const snapshot = useDocumentSnapshot();

  const invalidateRequest = useCallback(() => {
    requestVersion.current++;
  }, []);
  useEffect(() => {
    const instance = service.current;
    if (!instance) return;
    instance.cancel();
    const version = ++requestVersion.current;
    if (!active || !folder || !query) {
      setView(emptyView);
      return;
    }
    const renderer = getRendererPorts();
    if (renderer.status === "available" && !renderer.ports.isComposing()) {
      renderer.ports.flushPendingEdits?.();
    }
    setView({ ...emptyView, status: "loading" });
    const run = instance.start({ query, caseSensitive }, (batch) => {
      if (!instance.isCurrent(batch.generation)) return;
      setView((previous) => {
        if (!instance.isCurrent(batch.generation)) return previous;
        return {
          generation: batch.generation,
          groups: [...previous.groups, ...batch.groups],
          progress: batch.progress,
          status: "loading",
        };
      });
    });
    setView((previous) => ({ ...previous, generation: run.generation }));
    void run.done.then((result) => {
      if (requestVersion.current !== version || !instance.isCurrent(result.generation)) return;
      setView((previous) =>
        requestVersion.current === version && instance.isCurrent(result.generation)
          ? {
              ...previous,
              generation: result.generation,
              progress: result.progress,
              status: result.status,
            }
          : previous,
      );
    });
    return () => {
      invalidateRequest();
      instance.cancel();
    };
  }, [
    active,
    folder,
    query,
    caseSensitive,
    snapshot.documentGeneration,
    snapshot.contentRevision,
    getRendererPorts,
    workspaceSearch,
    invalidateRequest,
  ]);

  const setQuery = useCallback(
    (value: string) => {
      if (value === query) return;
      requestVersion.current++;
      service.current?.cancel();
      setView(emptyView);
      setQueryState(value);
    },
    [query],
  );
  const setCaseSensitive = useCallback(
    (value: boolean) => {
      if (value === caseSensitive) return;
      requestVersion.current++;
      service.current?.cancel();
      setView(emptyView);
      setCaseSensitiveState(value);
    },
    [caseSensitive],
  );

  return { query, setQuery, caseSensitive, setCaseSensitive, view, service };
}
