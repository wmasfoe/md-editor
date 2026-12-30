import { useCallback, useEffect, useRef, useState } from "react";
import { useEditorUiActions } from "@md-editor/app-ui";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
  WorkspaceSearchScopeChange,
} from "../../app/search/workspace-search-types";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";

/** A retained first-save recheck never outlives this window. */
export const FIRST_SAVE_REVERIFY_TIMEOUT_MS = 2000;

interface SearchView {
  readonly generation: number | null;
  readonly revision: number;
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly progress: WorkspaceSearchProgress | null;
  readonly status: "idle" | "loading" | WorkspaceSearchResult["status"];
  /** Keep the previous completed projection visible but inert while its replacement builds. */
  readonly reverifying: boolean;
}

const emptyView: SearchView = {
  generation: null,
  revision: 0,
  groups: [],
  progress: null,
  status: "idle",
  reverifying: false,
};

interface ViewContext {
  readonly generation: number;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly inputVersion: number;
  readonly session: number;
  readonly rootPath: string | null;
}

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
  const viewRef = useRef(view);
  viewRef.current = view;
  const [scopeRevision, setScopeRevision] = useState(0);
  const lastSession = useRef(useFileTreeStore.getState().workspaceSession);
  const latestInput = useRef({ active, query, caseSensitive });
  latestInput.current = { active, query, caseSensitive };
  const viewContext = useRef<ViewContext | null>(null);
  const retainNextQuery = useRef<ViewContext | null>(null);
  const releaseRetainedView = useRef<(() => void) | null>(null);

  const invalidateRequest = useCallback(() => {
    requestVersion.current++;
  }, []);
  useEffect(() => {
    if (!workspaceSearch) return;
    lastSession.current = useFileTreeStore.getState().workspaceSession;
    return workspaceSearch.subscribeToScopeChange((change?: WorkspaceSearchScopeChange) => {
      const currentInput = latestInput.current;
      const ui = useWorkspaceSearchUiStore.getState();
      const { folder, workspaceSession: session } = useFileTreeStore.getState();
      const rootPath = folder?.rootPath ?? null;
      const displayed = viewRef.current;
      const context = viewContext.current;
      const retained =
        change?.kind === "first-save-reverify" &&
        currentInput.active &&
        folder !== null &&
        displayed.generation !== null &&
        displayed.status === "complete" &&
        !displayed.reverifying &&
        context !== null &&
        context.generation === displayed.generation &&
        context.generation === change.generation &&
        context.session === session &&
        context.session === change.session &&
        context.rootPath === rootPath &&
        context.rootPath === change.rootPath &&
        context.query === currentInput.query &&
        context.caseSensitive === currentInput.caseSensitive &&
        context.inputVersion === ui.inputVersion;
      invalidateRequest();
      if (retained && context) {
        retainNextQuery.current = { ...context };
        setView((previous) =>
          previous.generation === context.generation &&
          previous.status === "complete" &&
          !previous.reverifying
            ? { ...previous, reverifying: true }
            : emptyView,
        );
      } else {
        retainNextQuery.current = null;
        releaseRetainedView.current = null;
        setView(emptyView);
      }
      if (session !== lastSession.current) {
        lastSession.current = session;
        useWorkspaceSearchUiStore.getState().invalidateInput();
        onClearQuery();
      }
      setScopeRevision((revision) => revision + 1);
    });
  }, [workspaceSearch, invalidateRequest, onClearQuery]);
  useEffect(
    () =>
      useWorkspaceSearchUiStore.subscribe((state, previous) => {
        if (
          state.inputVersion !== previous.inputVersion ||
          state.navigationSequence !== previous.navigationSequence
        )
          releaseRetainedView.current?.();
      }),
    [],
  );

  useEffect(() => {
    const instance = workspaceSearch;
    if (!instance) return;
    const version = ++requestVersion.current;
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const { folder, workspaceSession: session } = useFileTreeStore.getState();
    const rootPath = folder?.rootPath ?? null;
    const isCurrent = (generation: number) =>
      requestVersion.current === version &&
      useWorkspaceSearchUiStore.getState().inputVersion === inputVersion &&
      instance.isCurrent(generation);
    const retained = retainNextQuery.current;
    retainNextQuery.current = null;
    const hasQuery = query.trim().length > 0;
    const canRetain =
      retained !== null &&
      active &&
      folder !== null &&
      hasQuery &&
      retained.query === query &&
      retained.caseSensitive === caseSensitive &&
      retained.inputVersion === inputVersion &&
      retained.session === session &&
      retained.rootPath === rootPath &&
      viewRef.current.generation === retained.generation &&
      viewRef.current.status === "complete";
    if (!active || !folder || !hasQuery) {
      releaseRetainedView.current = null;
      viewContext.current = null;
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
    if (!canRetain) setView({ ...emptyView, status: "loading" });
    let retaining = canRetain;
    let pendingGeneration: number | null = null;
    let pendingRevision = 0;
    let pendingGroups: readonly WorkspaceSearchGroup[] = [];
    let pendingProgress: WorkspaceSearchProgress | null = null;
    let failed = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let startedContext: ViewContext | null = null;
    const clearRetention = () => {
      if (timeout !== undefined) {
        clearTimeout(timeout);
        timeout = undefined;
      }
      releaseRetainedView.current = null;
    };
    const release = () => {
      if (!retaining) return;
      retaining = false;
      clearRetention();
      if (startedContext) viewContext.current = startedContext;
      setView({
        generation: pendingGeneration,
        revision: pendingRevision,
        groups: pendingGroups,
        progress: pendingProgress,
        status: failed ? "failed" : "loading",
        reverifying: false,
      });
    };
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
        if (retaining) {
          if (batch.revision < pendingRevision) return;
          pendingGeneration = batch.generation;
          pendingRevision = batch.revision;
          pendingGroups = batch.replace ? batch.groups : [...pendingGroups, ...batch.groups];
          pendingProgress = batch.progress;
          return;
        }
        setView((previous) => {
          if (!isCurrent(batch.generation) || batch.revision < previous.revision) return previous;
          return {
            generation: batch.generation,
            revision: batch.revision,
            groups: batch.replace ? batch.groups : [...previous.groups, ...batch.groups],
            progress: batch.progress,
            status: previous.status,
            reverifying: false,
          };
        });
      },
      (error) => {
        if (!isCurrent(error.generation)) return;
        failed = true;
        if (retaining) {
          retaining = false;
          clearRetention();
          if (startedContext) viewContext.current = startedContext;
          setView({
            generation: error.generation,
            revision: pendingRevision,
            groups: pendingGroups,
            progress: pendingProgress,
            status: "failed",
            reverifying: false,
          });
          return;
        }
        setView((previous) =>
          isCurrent(error.generation)
            ? { ...previous, status: "failed", reverifying: false }
            : previous,
        );
      },
    );
    pendingGeneration = run.generation;
    startedContext = {
      generation: run.generation,
      query,
      caseSensitive,
      inputVersion,
      session,
      rootPath,
    };
    if (retaining) {
      releaseRetainedView.current = release;
      timeout = setTimeout(() => {
        if (!retaining || releaseRetainedView.current !== release) return;
        release();
      }, FIRST_SAVE_REVERIFY_TIMEOUT_MS);
    } else {
      viewContext.current = startedContext;
      setView((previous) => ({ ...previous, generation: run.generation }));
    }
    void run.done.then((result) => {
      if (!isCurrent(result.generation)) return;
      if (retaining) {
        retaining = false;
        clearRetention();
        if (startedContext) viewContext.current = startedContext;
        const revision = Math.max(pendingRevision, result.revision);
        const progress = result.revision < pendingRevision ? pendingProgress : result.progress;
        setView({
          generation: result.generation,
          revision,
          groups: pendingGroups,
          progress,
          status: result.status,
          reverifying: false,
        });
        return;
      }
      setView((previous) =>
        isCurrent(result.generation) && previous.status !== "failed"
          ? {
              ...previous,
              generation: result.generation,
              revision: Math.max(previous.revision, result.revision),
              progress: result.revision < previous.revision ? previous.progress : result.progress,
              status: result.status,
              reverifying: false,
            }
          : previous,
      );
    });
    return () => {
      clearRetention();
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
