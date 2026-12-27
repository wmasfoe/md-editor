import { useCallback, useEffect, useRef, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
  WorkspaceTextSearch,
} from "../../app/search/workspace-search-types";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";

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
  const [scopeRevision, setScopeRevision] = useState(0);
  const lastSession = useRef(useFileTreeStore.getState().workspaceSession);

  const invalidateRequest = useCallback(() => {
    requestVersion.current++;
  }, []);
  useEffect(() => {
    if (!workspaceSearch) return;
    lastSession.current = useFileTreeStore.getState().workspaceSession;
    return workspaceSearch.subscribeToScopeChange(() => {
      invalidateRequest();
      setView(emptyView);
      const session = useFileTreeStore.getState().workspaceSession;
      if (session !== lastSession.current) {
        lastSession.current = session;
        useWorkspaceSearchUiStore.getState().invalidateInput();
        setQueryState("");
      }
      setScopeRevision((revision) => revision + 1);
    });
  }, [workspaceSearch, invalidateRequest]);

  useEffect(() => {
    const instance = service.current;
    if (!instance) return;
    instance.cancel();
    const version = ++requestVersion.current;
    if (!active || !useFileTreeStore.getState().folder || !query) {
      setView(emptyView);
      return;
    }
    const renderer = getRendererPorts();
    if (renderer.status === "available" && !renderer.ports.isComposing()) {
      renderer.ports.flushPendingEdits?.();
    }
    // Flushing may itself publish a newer scope; let that notification run the query once.
    if (requestVersion.current !== version) return;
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
    query,
    caseSensitive,
    getRendererPorts,
    workspaceSearch,
    invalidateRequest,
    scopeRevision,
  ]);

  const setQuery = useCallback(
    (value: string) => {
      if (value === query) return;
      useWorkspaceSearchUiStore.getState().invalidateInput();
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
      useWorkspaceSearchUiStore.getState().invalidateInput();
      requestVersion.current++;
      service.current?.cancel();
      setView(emptyView);
      setCaseSensitiveState(value);
    },
    [caseSensitive],
  );

  return { query, setQuery, caseSensitive, setCaseSensitive, view, service };
}
