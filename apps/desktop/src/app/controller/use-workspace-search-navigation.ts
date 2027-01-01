import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import { normalizeLineEndings } from "@md-editor/shared";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchOrigin,
  WorkspaceTextMatch,
  WorkspaceTextSearch,
} from "../search/workspace-search-types";
import { runtime } from "../runtime/editor-runtime";
import {
  canCommitWorkspaceSearch,
  getWorkspaceUserNavigationVersion,
  isWorkspaceUserNavigationCurrent,
  useFileTreeStore,
} from "../stores/file-tree-store";
import { searchMatchKey } from "../stores/workspace-search-keys";
import { useWorkspaceSearchSelectionStore } from "../stores/workspace-search-selection-store";
import { useWorkspaceSearchUiStore } from "../stores/workspace-search-ui-store";
import { useDocumentUiStore } from "../stores/document-ui-store";
import { desktopPathStyle, workspacePathIdentity } from "../files/workspace-path";
import { expectedVersionFor } from "./document-disk-sync";
import { setSidebarVisible } from "./sidebar-visibility";
import { commitWorkspaceNavigation } from "./workspace-navigation-commit";
import { revealSearchMember, type RevealTreeMember } from "./workspace-search-reveal";
import type { ToastAction } from "../stores/toast-store";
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
import { openInEditorWindow } from "../../desktop/editor-window-routing";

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
  readonly showToast: (message: string | null, action?: ToastAction) => void;
  readonly revealTreeMember?: RevealTreeMember;
  readonly revealLabel?: string;
  readonly unavailableMessage: string;
  readonly staleMessage?: string;
  readonly tooLargeMessage?: string;
  readonly commitNavigation: (action: () => boolean) => boolean;
}

type WorkspaceFolder = NonNullable<ReturnType<typeof useFileTreeStore.getState>["folder"]>;

function folderContains(folder: WorkspaceFolder, path: string): boolean {
  const expected = workspacePathIdentity(path, desktopPathStyle());
  const visit = (node: typeof folder.tree): boolean =>
    node.kind === "directory"
      ? (node.children ?? []).some(visit)
      : node.kind === "markdown" &&
        workspacePathIdentity(node.path, desktopPathStyle()) === expected;
  return visit(folder.tree);
}

function isMember(path: string | null, session: number): boolean {
  const { folder, workspaceSession } = useFileTreeStore.getState();
  return Boolean(
    folder && workspaceSession === session && (path === null || folderContains(folder, path)),
  );
}

function cancelNavigationForTrustedEvent(event: Event): void {
  if (event.isTrusted) useWorkspaceSearchUiStore.getState().cancelNavigation();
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

function matchIsAt(markdown: string, match: WorkspaceTextMatch): boolean {
  const text = normalizeLineEndings(markdown);
  const { from, to, context } = match;
  return (
    from >= context.from &&
    to > from &&
    to <= text.length &&
    text.slice(context.from, context.from + context.text.length) === context.text
  );
}

/** A window-owned origin and navigation intent, independent of query generations. */
export function useWorkspaceSearchNavigation(deps: Dependencies) {
  const latest = useRef(deps);
  const revealBinding = useRef<{
    revealTreeMember: RevealTreeMember;
    revealLabel: string;
    restoreSearchFocus: (isCurrent: () => boolean) => void;
  } | null>(null);
  const bindRevealTreeMember = useCallback(
    (
      revealTreeMember: RevealTreeMember,
      revealLabel: string,
      restoreSearchFocus: (isCurrent: () => boolean) => void,
    ) => {
      const binding = { revealTreeMember, revealLabel, restoreSearchFocus };
      revealBinding.current = binding;
      return () => {
        if (revealBinding.current === binding) revealBinding.current = null;
      };
    },
    [],
  );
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
      if (!search) return false;
      const request = useWorkspaceSearchUiStore.getState().beginNavigation();
      if (!search.isCurrent(generation) || !group.matches.includes(match)) return false;
      const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
      const { workspaceSession: session, folder: originalFolder } = useFileTreeStore.getState();
      const key = searchMatchKey(group, match);
      const userNavigationVersion = getWorkspaceUserNavigationVersion();
      const access = getRendererPorts();
      if (access.status !== "available" || access.ports.isComposing()) return false;
      access.ports.flushPendingEdits?.();
      const before = runtime.document.getSnapshot();
      const initialViewport = !attempted.current ? captureSearchViewport() : null;
      const intentCurrent = () => {
        const ui = useWorkspaceSearchUiStore.getState();
        const renderer = getRendererPorts();
        return (
          !request.signal.aborted &&
          latest.current.search === search &&
          ui.navigationSequence === request.sequence &&
          ui.inputVersion === inputVersion &&
          isWorkspaceUserNavigationCurrent(session, userNavigationVersion) &&
          renderer.status === "available" &&
          renderer.ports === access.ports &&
          !renderer.ports.isComposing()
        );
      };
      const still = (snapshot: typeof before) =>
        intentCurrent() && sameDocument(snapshot, runtime.document.getSnapshot());
      if (!still(before)) return false;
      let authorized = before;
      let provisional: WorkspaceSearchOrigin | null = null;
      let candidateViewport = initialViewport;
      let savingOrConfirming = false;
      let slowHint: ReturnType<typeof setTimeout> | undefined;
      let savedSource: { path: string; version: string; checkpoint: string } | null = null;
      let positioned = false;
      let finishFirstSave: ((saved: boolean) => Promise<void>) | null = null;
      const cancelForUser = (event: Event) => {
        if (
          savingOrConfirming &&
          event.target instanceof Element &&
          event.target.closest('[role="dialog"], [role="alertdialog"]')
        )
          return;
        cancelNavigationForTrustedEvent(event);
      };
      const startSlowHint = () => {
        slowHint = setTimeout(
          () =>
            useWorkspaceSearchSelectionStore
              .getState()
              .showMatchNavigation(request.sequence, key, true),
          300,
        );
      };
      const savedSourceIsCurrent = () => {
        if (!savedSource || !still(authorized)) return false;
        const snapshot = runtime.document.getSnapshot();
        return (
          !snapshot.isDirty &&
          snapshot.filePath === savedSource.path &&
          isMember(savedSource.path, session) &&
          snapshot.persistenceStatus.kind === "verified" &&
          snapshot.persistenceStatus.checkpointId === savedSource.checkpoint &&
          expectedVersionFor(savedSource.path) === savedSource.version
        );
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
      useWorkspaceSearchSelectionStore.getState().showMatchNavigation(request.sequence, key, false);
      startTracking();
      try {
        if (group.source.kind === "disk" && group.source.filePath !== before.filePath) {
          if (isTauri()) {
            startSlowHint();
            const source = await search.resolve(generation, group, request.signal);
            if (
              !still(before) ||
              !isMember(group.path, session) ||
              source.kind !== "disk" ||
              !source.isCurrent() ||
              source.document.version !== group.source.version ||
              !matchIsAt(source.document.markdown, match)
            )
              return false;
            const { line, from, to, context } = match;
            const target = await openInEditorWindow(
              "document",
              group.path ?? source.document.filePath,
              {
                kind: "search",
                version: group.source.version,
                match: { line, from, to, context },
              },
            );
            positioned = target.outcome === "positioned";
            return positioned;
          }
          if (before.filePath === null)
            finishFirstSave = search.beginFirstSaveHandoff(generation, intentCurrent);
          savingOrConfirming = true;
          const decision = await latest.current.decideDiscard(undefined, intentCurrent);
          savingOrConfirming = false;
          if (!("document" in decision)) return false;
          authorized = runtime.document.getSnapshot();
          if (!still(authorized) || !sameDocument(decision.document, authorized)) return false;

          startSlowHint();
          if (decision.kind === "saved" && before.filePath === null) {
            if (authorized.filePath === group.source.filePath) return false;
            if (finishFirstSave) {
              await finishFirstSave(true);
              finishFirstSave = null;
              if (!still(authorized)) return false;
            }
            const folder = useFileTreeStore.getState().folder;
            const { filePath, persistenceStatus } = authorized;
            const version = filePath && expectedVersionFor(filePath);
            // Only the successful first save of the original draft may carry an intent
            // across the membership change it caused. The old hit still needs a fresh read.
            if (
              authorized.documentGeneration === before.documentGeneration &&
              authorized.contentRevision === before.contentRevision &&
              !authorized.isDirty &&
              filePath &&
              version &&
              originalFolder &&
              folder &&
              folder !== originalFolder &&
              originalFolder.rootPath === folder.rootPath &&
              isMember(filePath, session) &&
              persistenceStatus.kind === "verified" &&
              persistenceStatus.checkpointId &&
              (search.isCurrent(generation) || !folderContains(originalFolder, filePath))
            ) {
              savedSource = { path: filePath, version, checkpoint: persistenceStatus.checkpointId };
            }
          }
          if (!savedSource && !search.isCurrent(generation)) return false;
          if (!attempted.current || (originRef.current && !originRef.current.token)) {
            const initial = originRef.current;
            const originDocument = savedSource ? before : authorized;
            if (
              !initial ||
              (initial.session === session &&
                initial.generation === originDocument.documentGeneration &&
                initial.revision === originDocument.contentRevision &&
                initial.filePath === originDocument.filePath)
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
        } else {
          startSlowHint();
        }
        const sourceIsCurrent = () =>
          still(authorized) &&
          (savedSource ? savedSourceIsCurrent() : search.isCurrent(generation));
        if (!sourceIsCurrent()) return false;

        const refreshed =
          savedSource && group.path
            ? await search.resolveTreeMember({
                workspaceSession: session,
                path: group.path,
                signal: request.signal,
              })
            : null;
        const resolved = refreshed ?? (await search.resolve(generation, group, request.signal));
        const targetIsCurrent = () =>
          sourceIsCurrent() &&
          isMember(group.path, session) &&
          resolved.kind !== "stale" &&
          resolved.isCurrent();
        if (
          !targetIsCurrent() ||
          resolved.kind === "stale" ||
          (savedSource && resolved.kind !== "disk")
        ) {
          if (savedSource && sourceIsCurrent() && latest.current.staleMessage)
            latest.current.showToast(latest.current.staleMessage);
          return false;
        }
        if (resolved.kind === "live") {
          if (
            authorized.filePath !== resolved.path ||
            authorized.documentGeneration !== resolved.revision.documentGeneration ||
            authorized.contentRevision !== resolved.revision.contentRevision ||
            !matchIsAt(authorized.markdown, match)
          )
            return false;
          const viewport = sameDocument(before, authorized)
            ? initialViewport
            : captureSearchViewport();
          const result = commitWorkspaceNavigation({
            expectedWorkspaceSession: session,
            commit: latest.current.commitNavigation,
            isCurrent: () =>
              targetIsCurrent() && canCommitWorkspaceSearch(session, userNavigationVersion),
            replace: () => {
              useDocumentUiStore.getState().closeAssetPreview();
              access.ports.setSelection(match.from, match.to);
              return true;
            },
          });
          if (result !== "applied") return false;
          if (!attempted.current) {
            attempted.current = true;
            if (viewport) {
              const next: Origin = {
                session,
                filePath: authorized.filePath,
                generation: authorized.documentGeneration,
                revision: authorized.contentRevision,
                sourcePath: latest.current.getOpenedSource(),
                viewport,
                token: null,
              };
              originRef.current = next;
              setOrigin(next);
            }
          }
          stopTracking();
          if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
          access.ports.scrollToLine(match.line, { select: false, focus: true });
          positioned = true;
          return true;
        }
        if (
          group.source.kind !== "disk" ||
          resolved.document.filePath !== group.source.filePath ||
          resolved.document.version !== group.source.version ||
          !matchIsAt(resolved.document.markdown, match)
        ) {
          if (savedSource && sourceIsCurrent() && latest.current.staleMessage)
            latest.current.showToast(latest.current.staleMessage);
          return false;
        }
        const originSourcePath = latest.current.getOpenedSource();
        const initialSelection = access.ports.getSelectionSnapshot();
        let target: CommittedSearchTarget | null = null;
        const result = commitWorkspaceNavigation({
          expectedWorkspaceSession: session,
          commit: latest.current.commitNavigation,
          isCurrent: () =>
            targetIsCurrent() && canCommitWorkspaceSearch(session, userNavigationVersion),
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
            originRef.current =
              previous && !savedSource
                ? { ...previous, token: provisional, viewport: candidateViewport }
                : next;
            provisional = null;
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
            aborted:
              request.signal.aborted ||
              !isWorkspaceUserNavigationCurrent(session, userNavigationVersion),
            inputVersion: ui.inputVersion,
            navigationSequence: ui.navigationSequence,
            workspaceSession: useFileTreeStore.getState().workspaceSession,
            documentGeneration: snapshot.documentGeneration,
            contentRevision: snapshot.contentRevision,
            filePath: snapshot.filePath,
            version: snapshot.filePath ? expectedVersionFor(snapshot.filePath) : undefined,
            clientId: selection.clientId,
            samePort: current.ports === access.ports && !current.ports.isComposing(),
            rendererGeneration: selection.documentGeneration,
            rendererRevision: selection.contentRevision,
            rendererMarkdown: view?.state.doc.toString() ?? "",
            memberPresent: isMember(group.path, session),
          };
        };
        try {
          positioned = await waitForCommittedSearchPosition(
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
          return positioned;
        } finally {
          stopTracking();
        }
      } finally {
        if (finishFirstSave) void finishFirstSave(false);
        clearTimeout(slowHint);
        stopTracking();
        if (provisional) search.releaseOrigin(provisional);
        useWorkspaceSearchSelectionStore
          .getState()
          .settleMatchNavigation(request.sequence, positioned ? key : undefined);
      }
    },
    [],
  );

  const openFile = useCallback(async (path: string) => {
    const { search, getRendererPorts } = latest.current;
    if (!search) return false;
    const request = useWorkspaceSearchUiStore.getState().beginNavigation();
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const session = useFileTreeStore.getState().workspaceSession;
    const userNavigationVersion = getWorkspaceUserNavigationVersion();
    const access = getRendererPorts();
    if (access.status !== "available" || access.ports.isComposing()) return false;
    access.ports.flushPendingEdits?.();
    let authorized = runtime.document.getSnapshot();
    const current = () => {
      const ui = useWorkspaceSearchUiStore.getState();
      const ports = getRendererPorts();
      return (
        !request.signal.aborted &&
        ui.navigationSequence === request.sequence &&
        ui.inputVersion === inputVersion &&
        isWorkspaceUserNavigationCurrent(session, userNavigationVersion) &&
        ports.status === "available" &&
        ports.ports === access.ports &&
        !ports.ports.isComposing() &&
        sameDocument(authorized, runtime.document.getSnapshot())
      );
    };
    const intentCurrent = () => {
      const ui = useWorkspaceSearchUiStore.getState();
      const ports = getRendererPorts();
      return (
        !request.signal.aborted &&
        ui.navigationSequence === request.sequence &&
        ui.inputVersion === inputVersion &&
        isWorkspaceUserNavigationCurrent(session, userNavigationVersion) &&
        ports.status === "available" &&
        ports.ports === access.ports &&
        !ports.ports.isComposing()
      );
    };
    const cancelForUser = (event: Event) => {
      if (event.isTrusted) useWorkspaceSearchUiStore.getState().cancelNavigation();
    };
    const types = ["keydown", "pointerdown", "wheel", "touchstart", "compositionstart"];
    let tracking = false;
    const startTracking = () => {
      if (!tracking) {
        tracking = true;
        for (const type of types) window.addEventListener(type, cancelForUser, true);
      }
    };
    const stopTracking = () => {
      if (tracking) {
        tracking = false;
        for (const type of types) window.removeEventListener(type, cancelForUser, true);
      }
    };
    const reportStale = (reason: string) => {
      if (!current() || reason === "cancelled") return;
      const { showToast } = latest.current;
      const revealTreeMember =
        latest.current.revealTreeMember ?? revealBinding.current?.revealTreeMember;
      const revealLabel = latest.current.revealLabel ?? revealBinding.current?.revealLabel;
      const action =
        reason === "too-large" && revealTreeMember && revealLabel
          ? {
              label: revealLabel,
              run: () => {
                if (!current()) return;
                const intent = useWorkspaceSearchUiStore.getState().beginNavigation();
                for (const type of types)
                  window.addEventListener(type, cancelNavigationForTrustedEvent, true);
                void revealSearchMember({
                  workspaceSession: session,
                  path,
                  signal: intent.signal,
                  reveal: revealTreeMember,
                  isCurrent: () =>
                    useWorkspaceSearchUiStore.getState().inputVersion === inputVersion &&
                    useWorkspaceSearchUiStore.getState().navigationSequence === intent.sequence &&
                    isWorkspaceUserNavigationCurrent(session, userNavigationVersion),
                  onFailure: () => {
                    showToast(latest.current.staleMessage ?? null);
                    revealBinding.current?.restoreSearchFocus(
                      () =>
                        !intent.signal.aborted &&
                        useWorkspaceSearchUiStore.getState().inputVersion === inputVersion &&
                        useWorkspaceSearchUiStore.getState().navigationSequence ===
                          intent.sequence &&
                        isWorkspaceUserNavigationCurrent(session, userNavigationVersion),
                    );
                  },
                }).finally(() => {
                  for (const type of types)
                    window.removeEventListener(type, cancelNavigationForTrustedEvent, true);
                });
              },
            }
          : undefined;
      showToast(
        reason === "too-large"
          ? (latest.current.tooLargeMessage ?? null)
          : (latest.current.staleMessage ?? null),
        action,
      );
    };
    startTracking();
    try {
      const initial = await search.resolveTreeMember({
        workspaceSession: session,
        path,
        signal: request.signal,
      });
      if (!current()) return false;
      if (initial.kind === "stale") {
        reportStale(initial.reason);
        return false;
      }
      if (!initial.isCurrent()) {
        reportStale("changed");
        return false;
      }
      const showLive = (resolved: typeof initial) => {
        if (resolved.kind !== "live" || !resolved.isCurrent() || !current()) return false;
        const snapshot = runtime.document.getSnapshot();
        if (
          snapshot.filePath !== resolved.path ||
          snapshot.documentGeneration !== resolved.revision.documentGeneration ||
          snapshot.contentRevision !== resolved.revision.contentRevision
        )
          return false;
        const result = commitWorkspaceNavigation({
          expectedWorkspaceSession: session,
          commit: latest.current.commitNavigation,
          isCurrent: () =>
            current() &&
            canCommitWorkspaceSearch(session, userNavigationVersion) &&
            resolved.isCurrent() &&
            isMember(path, session),
          replace: () => {
            useDocumentUiStore.getState().closeAssetPreview();
            return true;
          },
        });
        if (result !== "applied") return false;
        stopTracking();
        if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
        return true;
      };
      if (initial.kind === "live") return showLive(initial);
      stopTracking();
      const decision = await latest.current.decideDiscard(undefined, intentCurrent);
      if (!("document" in decision)) return false;
      authorized = runtime.document.getSnapshot();
      startTracking();
      if (
        !current() ||
        decision.document.documentGeneration !== authorized.documentGeneration ||
        decision.document.contentRevision !== authorized.contentRevision ||
        decision.document.filePath !== authorized.filePath
      )
        return false;
      const sourcePath = latest.current.getOpenedSource();
      let viewport: SearchViewport | null = null;
      let provisional: WorkspaceSearchOrigin | null = null;
      if (!attempted.current || (originRef.current && !originRef.current.token)) {
        const previous = originRef.current;
        if (
          !previous ||
          (previous.session === session &&
            previous.filePath === authorized.filePath &&
            previous.generation === authorized.documentGeneration &&
            previous.revision === authorized.contentRevision)
        ) {
          viewport =
            decision.kind === "discarded" ? null : (previous?.viewport ?? captureSearchViewport());
          provisional = search.captureOrigin();
          if (!provisional && sourcePath)
            provisional = await search.captureOriginFromSource({
              sourcePath,
              signal: request.signal,
            });
        }
      }
      if (!current()) {
        if (provisional) search.releaseOrigin(provisional);
        return false;
      }
      const verified = await search.resolveTreeMember({
        workspaceSession: session,
        path,
        signal: request.signal,
      });
      if (!current()) {
        if (provisional) search.releaseOrigin(provisional);
        return false;
      }
      if (verified.kind === "stale") {
        if (provisional) search.releaseOrigin(provisional);
        reportStale(verified.reason);
        return false;
      }
      if (!verified.isCurrent()) {
        if (provisional) search.releaseOrigin(provisional);
        reportStale("changed");
        return false;
      }
      if (verified.kind === "live") {
        if (provisional) search.releaseOrigin(provisional);
        return showLive(verified);
      }
      if (
        verified.document.filePath !== initial.document.filePath ||
        verified.document.version !== initial.document.version
      ) {
        if (provisional) search.releaseOrigin(provisional);
        return false;
      }
      const renderer = access.ports.getSelectionSnapshot();
      let committed: {
        generation: number;
        revision: number;
        path: string;
        version: string;
        markdown: string;
      } | null = null;
      const result = commitWorkspaceNavigation({
        expectedWorkspaceSession: session,
        commit: latest.current.commitNavigation,
        isCurrent: () =>
          current() &&
          canCommitWorkspaceSearch(session, userNavigationVersion) &&
          verified.isCurrent() &&
          isMember(path, session),
        replace: () => {
          const applied = latest.current.replaceDocument(verified.document, path);
          if (!applied || applied.status !== "applied") return false;
          const snapshot = applied.snapshot;
          if (
            snapshot.filePath === verified.document.filePath &&
            snapshot.markdown === normalizeLineEndings(verified.document.markdown) &&
            expectedVersionFor(snapshot.filePath) === verified.document.version
          )
            committed = {
              generation: snapshot.documentGeneration,
              revision: snapshot.contentRevision,
              path: snapshot.filePath,
              version: verified.document.version,
              markdown: snapshot.markdown,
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
            sourcePath,
            viewport,
            token: provisional,
          };
          originRef.current = previous ? { ...previous, token: provisional, viewport } : next;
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
      if (!committed) return true;
      const target: {
        generation: number;
        revision: number;
        path: string;
        version: string;
        markdown: string;
      } = committed;
      try {
        for (let frame = 0; frame < 120; frame++) {
          const ui = useWorkspaceSearchUiStore.getState();
          const snapshot = runtime.document.getSnapshot();
          const ports = getRendererPorts();
          if (
            request.signal.aborted ||
            ui.navigationSequence !== request.sequence ||
            ui.inputVersion !== inputVersion ||
            !isWorkspaceUserNavigationCurrent(session, userNavigationVersion) ||
            !isMember(path, session) ||
            snapshot.filePath !== target.path ||
            snapshot.documentGeneration !== target.generation ||
            snapshot.contentRevision !== target.revision ||
            expectedVersionFor(target.path) !== target.version ||
            ports.status !== "available" ||
            ports.ports !== access.ports ||
            ports.ports.isComposing()
          )
            break;
          const view = currentSearchEditorView();
          const selection = ports.ports.getSelectionSnapshot();
          if (
            view &&
            selection.clientId === renderer.clientId &&
            selection.documentGeneration === target.generation &&
            selection.contentRevision === target.revision &&
            view.state.doc.toString() === target.markdown
          ) {
            stopTracking();
            if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
            ports.ports.focus();
            break;
          }
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
      } finally {
        stopTracking();
      }
      return true;
    } finally {
      stopTracking();
    }
  }, []);

  const returnToOrigin = useCallback(async () => {
    const selected = originRef.current;
    const { search, getRendererPorts } = latest.current;
    if (!selected || !search) return false;
    const request = useWorkspaceSearchUiStore.getState().beginNavigation();
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const userNavigationVersion = getWorkspaceUserNavigationVersion();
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
        isWorkspaceUserNavigationCurrent(selected.session, userNavigationVersion) &&
        current.status === "available" &&
        current.ports === access.ports &&
        !current.ports.isComposing() &&
        sameDocument(snapshot, runtime.document.getSnapshot())
      );
    };
    const intentCurrent = () => {
      const ui = useWorkspaceSearchUiStore.getState();
      const ports = getRendererPorts();
      return (
        !request.signal.aborted &&
        ui.navigationSequence === request.sequence &&
        ui.inputVersion === inputVersion &&
        originRef.current === selected &&
        isWorkspaceUserNavigationCurrent(selected.session, userNavigationVersion) &&
        ports.status === "available" &&
        ports.ports === access.ports &&
        !ports.ports.isComposing()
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
          const result = commitWorkspaceNavigation({
            expectedWorkspaceSession: selected.session,
            commit: latest.current.commitNavigation,
            isCurrent: () =>
              still(before) && canCommitWorkspaceSearch(selected.session, userNavigationVersion),
            replace: () => {
              access.ports.setSelection(anchor, head);
              return true;
            },
          });
          if (result !== "applied") return false;
          if (window.innerWidth < 960) setSidebarVisible(false, "search-navigation");
          access.ports.focus();
          return true;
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
    const decision = await latest.current.decideDiscard(undefined, intentCurrent);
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
      let folder = useFileTreeStore.getState().folder;
      let resolved = await search.resolveOrigin({
        origin: selected.token,
        signal: request.signal,
      });
      if (!still(authorized)) return false;
      if (useFileTreeStore.getState().folder !== folder) {
        folder = useFileTreeStore.getState().folder;
        resolved = await search.resolveOrigin({ origin: selected.token, signal: request.signal });
        if (!still(authorized) || useFileTreeStore.getState().folder !== folder) return false;
      }
      if (resolved.kind === "stale") {
        if (resolved.reason !== "cancelled") {
          latest.current.showToast(latest.current.unavailableMessage);
          if (resolved.reason !== "live" && resolved.reason !== "read-failed") {
            search.releaseOrigin(selected.token);
            originRef.current = null;
            setOrigin(null);
          }
        }
        return false;
      }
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
        commit: latest.current.commitNavigation,
        isCurrent: () =>
          still(authorized) &&
          canCommitWorkspaceSearch(selected.session, userNavigationVersion) &&
          useFileTreeStore.getState().folder === folder,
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
          isWorkspaceUserNavigationCurrent(selected.session, userNavigationVersion) &&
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
                  return true;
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

  return useMemo(
    () => ({ origin, clear, navigate, openFile, returnToOrigin, bindRevealTreeMember }),
    [origin, clear, navigate, openFile, returnToOrigin, bindRevealTreeMember],
  );
}
