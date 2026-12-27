import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import { normalizeLineEndings } from "@md-editor/shared";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchOrigin,
  WorkspaceTextMatch,
  WorkspaceTextSearch,
} from "../search/workspace-search-types";
import { runtime } from "../runtime/editor-runtime";
import { useFileTreeStore } from "../stores/file-tree-store";
import { useWorkspaceSearchUiStore } from "../stores/workspace-search-ui-store";
import { desktopPathStyle, workspacePathIdentity } from "../files/workspace-path";
import { expectedVersionFor } from "./document-disk-sync";
import { setSidebarVisible } from "./sidebar-visibility";
import { commitWorkspaceNavigation } from "./workspace-navigation-commit";
import {
  canPositionCommittedSearch,
  waitForCommittedSearchPosition,
  type CommittedSearchTarget,
  type CurrentSearchTarget,
} from "./workspace-navigation-position";
import {
  captureSearchViewport,
  currentSearchEditorView,
  restoreSearchViewport,
  type SearchViewport,
} from "./workspace-search-viewport";
import type { DocumentActionsController } from "./useDocumentActionsController";

interface Origin {
  readonly session: number;
  readonly filePath: string | null;
  readonly generation: number;
  readonly revision: number;
  readonly sourcePath: string | null;
  readonly viewport: SearchViewport | null;
  readonly token: WorkspaceSearchOrigin | null;
}
interface Dependencies {
  readonly search: WorkspaceTextSearch | null;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly decideDiscard: DocumentActionsController["decideDiscard"];
  readonly replaceDocument: DocumentActionsController["replaceDocument"];
  readonly getOpenedSource: () => string | null;
  readonly showToast: (message: string | null) => void;
  readonly unavailableMessage: string;
  readonly tryAcquireCommit: (session: number) => (() => void) | null;
}

function isMember(path: string | null, session: number): boolean {
  const { folder, workspaceSession } = useFileTreeStore.getState();
  if (!folder || workspaceSession !== session) return false;
  if (path === null) return true;
  const expected = workspacePathIdentity(path, desktopPathStyle());
  const visit = (node: typeof folder.tree): boolean =>
    node.kind === "directory"
      ? (node.children ?? []).some(visit)
      : node.kind === "markdown" &&
        workspacePathIdentity(node.path, desktopPathStyle()) === expected;
  return visit(folder.tree);
}

function sameDocument(
  a: { filePath: string | null; documentGeneration: number; contentRevision: number },
  b: typeof a,
): boolean {
  return (
    a.filePath === b.filePath &&
    a.documentGeneration === b.documentGeneration &&
    a.contentRevision === b.contentRevision
  );
}

/** A window-owned origin and navigation intent, independent of query generations. */
export function useWorkspaceSearchNavigation(deps: Dependencies) {
  const latest = useRef(deps);
  latest.current = deps;
  const originRef = useRef<Origin | null>(null);
  const attempted = useRef(false);
  const unavailableNotified = useRef(false);
  const [origin, setOrigin] = useState<Origin | null>(null);
  const clear = useCallback(() => {
    useWorkspaceSearchUiStore.getState().cancelNavigation();
    if (originRef.current?.token) latest.current.search?.releaseOrigin(originRef.current.token);
    originRef.current = null;
    attempted.current = false;
    unavailableNotified.current = false;
    setOrigin(null);
  }, []);
  useEffect(() => {
    let session = useFileTreeStore.getState().workspaceSession;
    return useFileTreeStore.subscribe((state) => {
      if (session !== state.workspaceSession) {
        session = state.workspaceSession;
        clear();
      }
    });
  }, [clear]);
  useEffect(
    () => () => {
      if (originRef.current?.token) latest.current.search?.releaseOrigin(originRef.current.token);
      useWorkspaceSearchUiStore.getState().cancelNavigation();
    },
    [],
  );

  const navigate = useCallback(
    async (generation: number, group: WorkspaceSearchGroup, match: WorkspaceTextMatch) => {
      const { search, getRendererPorts } = latest.current;
      if (!search || !search.isCurrent(generation)) return false;
      const request = useWorkspaceSearchUiStore.getState().beginNavigation();
      const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
      const session = useFileTreeStore.getState().workspaceSession;
      const access = getRendererPorts();
      if (access.status !== "available" || access.ports.isComposing()) return false;
      access.ports.flushPendingEdits?.();
      const before = runtime.document.getSnapshot();
      const initialViewport = !attempted.current ? captureSearchViewport() : null;
      const still = (snapshot: typeof before) => {
        const current = getRendererPorts();
        const ui = useWorkspaceSearchUiStore.getState();
        return (
          !request.signal.aborted &&
          ui.navigationSequence === request.sequence &&
          ui.inputVersion === inputVersion &&
          useFileTreeStore.getState().workspaceSession === session &&
          current.status === "available" &&
          current.ports === access.ports &&
          !current.ports.isComposing() &&
          sameDocument(snapshot, runtime.document.getSnapshot())
        );
      };
      if (!still(before)) return false;
      let authorized = before;
      let provisional: WorkspaceSearchOrigin | null = null;
      let candidateViewport = initialViewport;
      const cancelForUser = (event: Event) => {
        if (event.isTrusted) useWorkspaceSearchUiStore.getState().cancelNavigation();
      };
      const eventTypes = ["keydown", "pointerdown", "wheel", "touchstart", "compositionstart"];
      let tracking = false;
      const startTracking = () => {
        if (tracking) return;
        tracking = true;
        for (const type of eventTypes) window.addEventListener(type, cancelForUser, true);
      };
      const stopTracking = () => {
        if (!tracking) return;
        tracking = false;
        for (const type of eventTypes) window.removeEventListener(type, cancelForUser, true);
      };
      try {
        if (group.source.kind === "disk") {
          const decision = await latest.current.decideDiscard();
          if (!("document" in decision)) return false;
          authorized = runtime.document.getSnapshot();
          startTracking();
          if (
            !still(authorized) ||
            decision.document.documentGeneration !== authorized.documentGeneration ||
            decision.document.contentRevision !== authorized.contentRevision ||
            decision.document.filePath !== authorized.filePath ||
            !search.isCurrent(generation)
          )
            return false;
          if (!attempted.current || (originRef.current && !originRef.current.token)) {
            const initial = originRef.current;
            if (
              !initial ||
              (initial.session === session &&
                initial.generation === authorized.documentGeneration &&
                initial.revision === authorized.contentRevision &&
                initial.filePath === authorized.filePath)
            ) {
              candidateViewport =
                decision.kind === "discarded"
                  ? null
                  : (initial?.viewport ?? captureSearchViewport());
              provisional = search.captureOrigin();
              const sourcePath = latest.current.getOpenedSource();
              if (!provisional && sourcePath)
                provisional = await search.captureOriginFromSource({
                  sourcePath,
                  signal: request.signal,
                });
            }
          }
          if (!still(authorized) || !search.isCurrent(generation)) {
            if (provisional) search.releaseOrigin(provisional);
            return false;
          }
        } else {
          startTracking();
        }
        const resolved = await search.resolve(generation, group, request.signal);
        if (!still(authorized) || !search.isCurrent(generation) || resolved.kind === "stale") {
          if (provisional) search.releaseOrigin(provisional);
          return false;
        }
        if (resolved.kind === "live") {
          if (
            authorized.filePath !== resolved.path ||
            authorized.documentGeneration !== resolved.revision.documentGeneration ||
            authorized.contentRevision !== resolved.revision.contentRevision
          )
            return false;
          if (!attempted.current) {
            attempted.current = true;
            if (initialViewport) {
              const next: Origin = {
                session,
                filePath: before.filePath,
                generation: before.documentGeneration,
                revision: before.contentRevision,
                sourcePath: latest.current.getOpenedSource(),
                viewport: initialViewport,
                token: null,
              };
              originRef.current = next;
              setOrigin(next);
            }
          }
          stopTracking();
          if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
          access.ports.setSelection(match.from, match.to);
          access.ports.scrollToLine(match.line, { select: false, focus: true });
          return true;
        }
        if (
          group.source.kind !== "disk" ||
          resolved.document.filePath !== group.source.filePath ||
          resolved.document.version !== group.source.version
        ) {
          if (provisional) search.releaseOrigin(provisional);
          return false;
        }
        const originSourcePath = latest.current.getOpenedSource();
        const initialSelection = access.ports.getSelectionSnapshot();
        let target: CommittedSearchTarget | null = null;
        const result = commitWorkspaceNavigation({
          expectedWorkspaceSession: session,
          tryAcquire: latest.current.tryAcquireCommit,
          isCurrent: () =>
            still(authorized) && search.isCurrent(generation) && isMember(group.path, session),
          replace: () => {
            const applied = latest.current.replaceDocument(
              resolved.document,
              group.path ?? undefined,
            );
            if (!applied || applied.status !== "applied") return false;
            const snapshot = applied.snapshot;
            if (
              snapshot.filePath !== resolved.document.filePath ||
              snapshot.markdown !== normalizeLineEndings(resolved.document.markdown) ||
              expectedVersionFor(snapshot.filePath) !== resolved.document.version
            )
              return true;
            target = {
              inputVersion,
              navigationSequence: request.sequence,
              workspaceSession: session,
              documentGeneration: snapshot.documentGeneration,
              contentRevision: snapshot.contentRevision,
              filePath: snapshot.filePath,
              version: resolved.document.version,
              clientId: initialSelection.clientId,
              markdown: resolved.document.markdown,
              from: match.from,
              to: match.to,
            };
            return true;
          },
        });
        if (result !== "applied") {
          if (provisional) search.releaseOrigin(provisional);
          return false;
        }
        if (!attempted.current || (originRef.current && !originRef.current.token)) {
          attempted.current = true;
          if (provisional) {
            const previous = originRef.current;
            const next: Origin = {
              session,
              filePath: authorized.filePath,
              generation: authorized.documentGeneration,
              revision: authorized.contentRevision,
              sourcePath: originSourcePath,
              viewport: candidateViewport,
              token: provisional,
            };
            originRef.current = previous
              ? { ...previous, token: provisional, viewport: candidateViewport }
              : next;
            setOrigin(originRef.current);
          } else {
            originRef.current = null;
            setOrigin(null);
            latest.current.showToast(latest.current.unavailableMessage);
            unavailableNotified.current = true;
          }
        } else if (!originRef.current && !unavailableNotified.current) {
          latest.current.showToast(latest.current.unavailableMessage);
          unavailableNotified.current = true;
        }
        if (!target) return false;
        const committed: CommittedSearchTarget = target;
        const readCurrent = (): CurrentSearchTarget | null => {
          const current = getRendererPorts();
          const view = currentSearchEditorView();
          if (current.status !== "available" || current.ports !== access.ports) return null;
          const selection = current.ports.getSelectionSnapshot();
          const snapshot = runtime.document.getSnapshot();
          const ui = useWorkspaceSearchUiStore.getState();
          return {
            aborted: request.signal.aborted,
            inputVersion: ui.inputVersion,
            navigationSequence: ui.navigationSequence,
            workspaceSession: useFileTreeStore.getState().workspaceSession,
            documentGeneration: snapshot.documentGeneration,
            contentRevision: snapshot.contentRevision,
            filePath: snapshot.filePath,
            version: snapshot.filePath ? expectedVersionFor(snapshot.filePath) : undefined,
            clientId: selection.clientId,
            samePort: current.ports === access.ports,
            rendererGeneration: selection.documentGeneration,
            rendererRevision: selection.contentRevision,
            rendererMarkdown: view?.state.doc.toString() ?? "",
            memberPresent: isMember(group.path, session),
          };
        };
        try {
          return await waitForCommittedSearchPosition(
            committed,
            readCurrent,
            () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
            () => {
              const current = readCurrent();
              if (!current || !canPositionCommittedSearch(committed, current)) return false;
              stopTracking();
              if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
              access.ports.setSelection(match.from, match.to);
              access.ports.scrollToLine(match.line, { select: false, focus: true });
              return true;
            },
          );
        } finally {
          stopTracking();
        }
      } finally {
        stopTracking();
      }
    },
    [],
  );

  const returnToOrigin = useCallback(async () => {
    const selected = originRef.current;
    const { search, getRendererPorts } = latest.current;
    if (!selected || !search) return false;
    const request = useWorkspaceSearchUiStore.getState().beginNavigation();
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const access = getRendererPorts();
    if (access.status !== "available" || access.ports.isComposing()) return false;
    access.ports.flushPendingEdits?.();
    const before = runtime.document.getSnapshot();
    const still = (snapshot: typeof before) => {
      const current = getRendererPorts();
      const ui = useWorkspaceSearchUiStore.getState();
      return (
        !request.signal.aborted &&
        ui.navigationSequence === request.sequence &&
        ui.inputVersion === inputVersion &&
        originRef.current === selected &&
        useFileTreeStore.getState().workspaceSession === selected.session &&
        current.status === "available" &&
        current.ports === access.ports &&
        !current.ports.isComposing() &&
        sameDocument(snapshot, runtime.document.getSnapshot())
      );
    };
    if (!still(before)) return false;
    const sameOrigin =
      before.filePath === selected.filePath &&
      before.documentGeneration === selected.generation &&
      before.contentRevision === selected.revision;
    if (sameOrigin && selected.viewport) {
      const restored = await restoreSearchViewport(
        selected.viewport,
        () => still(before),
        (anchor, head) => {
          if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
          access.ports.setSelection(anchor, head);
          access.ports.focus();
        },
        (line) => access.ports.scrollToLine(line, { select: false, focus: false }),
      );
      if (restored && still(before)) {
        if (selected.token) search.releaseOrigin(selected.token);
        originRef.current = null;
        setOrigin(null);
        return true;
      }
      return false;
    }
    if (!selected.token) return false;
    const decision = await latest.current.decideDiscard();
    if (!("document" in decision)) return false;
    const authorized = runtime.document.getSnapshot();
    if (
      !still(authorized) ||
      decision.document.documentGeneration !== authorized.documentGeneration ||
      decision.document.contentRevision !== authorized.contentRevision ||
      decision.document.filePath !== authorized.filePath
    )
      return false;
    const cancelForUser = (event: Event) => {
      if (event.isTrusted) useWorkspaceSearchUiStore.getState().cancelNavigation();
    };
    const types = ["keydown", "pointerdown", "wheel", "touchstart", "compositionstart"];
    for (const type of types) window.addEventListener(type, cancelForUser, true);
    try {
      const folder = useFileTreeStore.getState().folder;
      const resolved = await search.resolveOrigin({
        origin: selected.token,
        signal: request.signal,
      });
      if (
        !still(authorized) ||
        resolved.kind !== "disk" ||
        useFileTreeStore.getState().folder !== folder
      )
        return false;
      const renderer = access.ports.getSelectionSnapshot();
      let committed: {
        generation: number;
        revision: number;
        path: string;
        version: string;
        markdown: string;
      } | null = null;
      const result = commitWorkspaceNavigation({
        expectedWorkspaceSession: selected.session,
        tryAcquire: latest.current.tryAcquireCommit,
        isCurrent: () => still(authorized) && useFileTreeStore.getState().folder === folder,
        replace: () => {
          const applied = latest.current.replaceDocument(
            resolved.document,
            selected.sourcePath ?? undefined,
          );
          if (!applied || applied.status !== "applied") return false;
          const snapshot = applied.snapshot;
          if (
            snapshot.filePath === resolved.document.filePath &&
            snapshot.markdown === normalizeLineEndings(resolved.document.markdown) &&
            expectedVersionFor(snapshot.filePath) === resolved.document.version
          )
            committed = {
              generation: snapshot.documentGeneration,
              revision: snapshot.contentRevision,
              path: snapshot.filePath,
              version: resolved.document.version,
              markdown: snapshot.markdown,
            };
          return true;
        },
      });
      if (result !== "applied") return false;
      search.releaseOrigin(selected.token);
      originRef.current = null;
      setOrigin(null);
      if (!committed) return true;
      const target: {
        generation: number;
        revision: number;
        path: string;
        version: string;
        markdown: string;
      } = committed;
      const current = () => {
        const ui = useWorkspaceSearchUiStore.getState();
        const snapshot = runtime.document.getSnapshot();
        const ports = getRendererPorts();
        return (
          !request.signal.aborted &&
          ui.navigationSequence === request.sequence &&
          ui.inputVersion === inputVersion &&
          useFileTreeStore.getState().workspaceSession === selected.session &&
          useFileTreeStore.getState().folder === folder &&
          snapshot.filePath === target.path &&
          snapshot.documentGeneration === target.generation &&
          snapshot.contentRevision === target.revision &&
          expectedVersionFor(target.path) === target.version &&
          ports.status === "available" &&
          ports.ports === access.ports &&
          !ports.ports.isComposing()
        );
      };
      try {
        for (let frame = 0; frame < 120 && current(); frame++) {
          const view = currentSearchEditorView();
          const selection = access.ports.getSelectionSnapshot();
          if (
            view &&
            selection.clientId === renderer.clientId &&
            selection.documentGeneration === target.generation &&
            selection.contentRevision === target.revision &&
            view.state.doc.toString() === target.markdown
          ) {
            for (const type of types) window.removeEventListener(type, cancelForUser, true);
            if (selected.viewport) {
              await restoreSearchViewport(
                selected.viewport,
                current,
                (anchor, head) => {
                  if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
                  access.ports.setSelection(anchor, head);
                  access.ports.focus();
                },
                (line) => access.ports.scrollToLine(line, { select: false, focus: false }),
              );
            } else {
              if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
              access.ports.focus();
            }
            break;
          }
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
      } finally {
        for (const type of types) window.removeEventListener(type, cancelForUser, true);
      }
      return true;
    } finally {
      for (const type of types) window.removeEventListener(type, cancelForUser, true);
    }
  }, []);

  return { origin, clear, navigate, returnToOrigin };
}
