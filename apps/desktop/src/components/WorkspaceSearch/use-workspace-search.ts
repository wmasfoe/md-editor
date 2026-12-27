import { useCallback, useEffect, useRef, useState } from "react";
import { createDesktopWorkspaceSearch } from "../../app/search/desktop-workspace-search";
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

/** One service per mounted panel; invalidate immediately before scheduling the next query. */
export function useWorkspaceSearch(active: boolean) {
  const service = useRef<WorkspaceTextSearch | null>(null);
  const requestVersion = useRef(0);
  const [query, setQueryState] = useState("");
  const [caseSensitive, setCaseSensitiveState] = useState(false);
  const [view, setView] = useState<SearchView>(emptyView);
  const folder = useFileTreeStore((state) => state.folder);
  const snapshot = useDocumentSnapshot();

  useEffect(() => {
    const instance = createDesktopWorkspaceSearch();
    service.current = instance;
    return () => {
      service.current = null;
      instance.dispose();
    };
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
      // A failed A2 run invalidates its own generation after reporting failure.
      if (requestVersion.current !== version) return;
      setView((previous) =>
        requestVersion.current === version &&
        (result.status === "failed" || instance.isCurrent(result.generation))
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
      requestVersion.current++;
      instance.cancel();
    };
  }, [active, folder, query, caseSensitive, snapshot.documentGeneration, snapshot.contentRevision]);

  const setQuery = useCallback((value: string) => {
    requestVersion.current++;
    service.current?.cancel();
    setView(emptyView);
    setQueryState(value);
  }, []);
  const setCaseSensitive = useCallback((value: boolean) => {
    requestVersion.current++;
    service.current?.cancel();
    setView(emptyView);
    setCaseSensitiveState(value);
  }, []);

  return { query, setQuery, caseSensitive, setCaseSensitive, view, service };
}
