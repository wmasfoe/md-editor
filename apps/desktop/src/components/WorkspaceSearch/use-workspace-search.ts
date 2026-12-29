import { useCallback, useEffect, useRef, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
} from "../../app/search/workspace-search-types";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";

interface SearchView {
  readonly generation: number | null;
  readonly revision: number;
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly progress: WorkspaceSearchProgress | null;
  readonly status: "idle" | "loading" | WorkspaceSearchResult["status"];
}

const emptyView: SearchView = {
  generation: null,
  revision: 0,
  groups: [],
  progress: null,
  status: "idle",
};

interface ControlledWorkspaceSearchInput {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly onClearQuery: () => void;
}

/** The window owns the service; invalidate immediately before scheduling the next query. */
export function useWorkspaceSearch(
  active: boolean,
  { query, caseSensitive, onClearQuery }: ControlledWorkspaceSearchInput,
) {
  const { getRendererPorts } = useEditorUiActions();
  const { workspaceSearch } = useDesktopEditorActions();
  const requestVersion = useRef(0);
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
        onClearQuery();
      }
      setScopeRevision((revision) => revision + 1);
    });
  }, [workspaceSearch, invalidateRequest, onClearQuery]);

  useEffect(() => {
    const instance = workspaceSearch;
    if (!instance) return;
    const version = ++requestVersion.current;
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const isCurrent = (generation: number) =>
      requestVersion.current === version &&
      useWorkspaceSearchUiStore.getState().inputVersion === inputVersion &&
      instance.isCurrent(generation);
    if (!active || !useFileTreeStore.getState().folder || !query) {
      setView(emptyView);
      return;
    }
    const renderer = getRendererPorts();
    if (renderer.status === "available" && !renderer.ports.isComposing()) {
      renderer.ports.flushPendingEdits?.();
    }
    if (
      requestVersion.current !== version ||
      useWorkspaceSearchUiStore.getState().inputVersion !== inputVersion
    )
      return;
    setView({ ...emptyView, status: "loading" });
    const run = instance.start(
      {
        query,
        caseSensitive,
        isComposing: () => {
          const access = getRendererPorts();
          return access.status === "available" && access.ports.isComposing();
        },
      },
      (batch) => {
        if (!isCurrent(batch.generation)) return;
        setView((previous) => {
          if (!isCurrent(batch.generation) || batch.revision < previous.revision) return previous;
          return {
            generation: batch.generation,
            revision: batch.revision,
            groups: batch.replace ? batch.groups : [...previous.groups, ...batch.groups],
            progress: batch.progress,
            status: previous.status,
          };
        });
      },
      (error) => {
        if (!isCurrent(error.generation)) return;
        setView((previous) =>
          isCurrent(error.generation) ? { ...previous, status: "failed" } : previous,
        );
      },
    );
    setView((previous) => ({ ...previous, generation: run.generation }));
    void run.done.then((result) => {
      if (!isCurrent(result.generation)) return;
      setView((previous) =>
        isCurrent(result.generation) && previous.status !== "failed"
          ? {
              ...previous,
              generation: result.generation,
              revision: Math.max(previous.revision, result.revision),
              progress: result.revision < previous.revision ? previous.progress : result.progress,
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

  return view;
}
