import { useRef, type MouseEvent, type RefObject } from "react";
import type { MarkdownFileTreeNode, RuntimeFileService } from "@md-editor/file-system";
import { useTranslation } from "@md-editor/i18n";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { isWorkspaceNavigationReady } from "../../app/controller/workspace-navigation-idle";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import {
  getCurrentFileTreeMember,
  getFileTreeWorkspace,
  renameResultItem,
  useFileTreeStore,
} from "../../app/stores/file-tree-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { useToastStore } from "../../app/stores/toast-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";
import type { SearchResultNode } from "../FileTreePanel/types";
import type { OpenFileTreeContextMenu } from "../FileTreePanel/use-file-tree-context-menu";
import { useWorkspaceSearch } from "./use-workspace-search";
import { WorkspaceSearchResults, type WorkspaceSearchRenameHandle } from "./WorkspaceSearchResults";

interface Props {
  readonly active: boolean;
  readonly rootPath: string;
  readonly tree: MarkdownFileTreeNode;
  readonly activePath: string | null;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly onClearQuery: () => void;
  readonly fileService: RuntimeFileService;
  readonly renameRef: RefObject<WorkspaceSearchRenameHandle | null>;
  readonly showSearchRef: RefObject<boolean>;
  readonly searchInputRef: RefObject<HTMLInputElement | null>;
  readonly openContextMenu: OpenFileTreeContextMenu;
}

/** Lazy-loaded search results panel: mounts only after workspace search is opened with a folder. */
export function WorkspaceSearchPanel({
  active,
  rootPath,
  tree,
  activePath,
  query,
  caseSensitive,
  onClearQuery,
  fileService,
  renameRef,
  showSearchRef,
  searchInputRef,
  openContextMenu,
}: Props) {
  const { t } = useTranslation();
  const { workspaceNavigation } = useDesktopEditorActions();
  const navigationReady = isWorkspaceNavigationReady(workspaceNavigation);
  const view = useWorkspaceSearch(active && navigationReady, {
    query,
    caseSensitive,
    onClearQuery,
  });
  const reverifyingRef = useRef(view.reverifying);
  reverifyingRef.current = view.reverifying;

  const handleFileContextMenu = (event: MouseEvent<HTMLButtonElement>, node: SearchResultNode) => {
    if (reverifyingRef.current) return;
    const workspaceSession = useFileTreeStore.getState().workspaceSession;
    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
    const panel = event.currentTarget.closest("[data-sidebar-panel-content]");
    const sourcePaths = Array.from(
      panel?.querySelectorAll<HTMLButtonElement>("button[data-search-path]") ?? [],
      (row) => row.dataset.searchPath,
    ).filter((path): path is string => path !== undefined);
    const sourceIndex = sourcePaths.indexOf(node.path);
    const sourceIsCurrent = () =>
      !reverifyingRef.current &&
      showSearchRef.current &&
      useSidebarStore.getState().isSidebarVisible &&
      useFileTreeStore.getState().workspaceSession === workspaceSession &&
      useWorkspaceSearchUiStore.getState().inputVersion === inputVersion;
    openContextMenu(event, {
      workspaceSession,
      sourcePath: node.path,
      trigger: event.currentTarget,
      isCurrent: sourceIsCurrent,
      onRestoreFocus: () => {
        if (reverifyingRef.current || !sourceIsCurrent()) return;
        const input = searchInputRef.current;
        const currentPanel = input?.closest("[data-sidebar-panel-content]");
        if (!input?.isConnected || !currentPanel) return;
        const rows = Array.from(
          currentPanel.querySelectorAll<HTMLButtonElement>("button[data-search-path]"),
        );
        const rowsByPath = new Map(rows.map((row) => [row.dataset.searchPath, row] as const));
        const orderedPaths = [
          node.path,
          ...sourcePaths.slice(sourceIndex + 1),
          ...sourcePaths.slice(0, sourceIndex).toReversed(),
        ];
        const path = orderedPaths.find((candidate) => rowsByPath.has(candidate));
        const destination = path === undefined ? input : (rowsByPath.get(path) ?? input);
        // Choose once: if focus ownership changes, do not try another candidate.
        destination.focus({ preventScroll: true });
      },
      onRequestRename: ({ workspaceSession: session, sourcePath }) => {
        if (reverifyingRef.current) return;
        renameRef.current?.requestRename(session, sourcePath);
      },
    });
  };

  return (
    <WorkspaceSearchResults
      rootPath={rootPath}
      tree={tree}
      activePath={activePath}
      query={query}
      caseSensitive={caseSensitive}
      groups={view.groups}
      progress={view.progress}
      status={view.status}
      reverifying={view.reverifying}
      renameRef={renameRef}
      renamePort={{
        renameResultItem: (request) => {
          if (reverifyingRef.current)
            return Promise.resolve({
              kind: "cancelled" as const,
              workspaceSession: request.workspaceSession,
            });
          return renameResultItem(fileService, request);
        },
        sourceIsCurrent: (session, path) => {
          const workspace = getFileTreeWorkspace();
          return (
            !reverifyingRef.current &&
            workspace.workspaceSession === session &&
            Boolean(getCurrentFileTreeMember(workspace, path))
          );
        },
        sessionIsCurrent: (session) =>
          !reverifyingRef.current && useFileTreeStore.getState().workspaceSession === session,
        onFailureAfterExit: (message) => useToastStore.getState().showErrorToast(message),
        busyMessage: t("sidebar.workspaceRenameBusy"),
        staleMessage: t("sidebar.workspaceTargetStale"),
      }}
      onFileContextMenu={handleFileContextMenu}
      onEscape={() => searchInputRef.current?.focus()}
      onOpenFile={(node) => {
        if (reverifyingRef.current) return;
        if (node.kind === "markdown") void workspaceNavigation.openFile(node.path);
        else {
          useWorkspaceSearchUiStore.getState().cancelNavigation();
          useDocumentUiStore.getState().openAssetFromTree(node);
        }
      }}
      onOpenMatch={(group, match) => {
        if (reverifyingRef.current) return;
        const generation = view.generation;
        if (generation !== null) void workspaceNavigation.navigate(generation, group, match);
      }}
    />
  );
}
