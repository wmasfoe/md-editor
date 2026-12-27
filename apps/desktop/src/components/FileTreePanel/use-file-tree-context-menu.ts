import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import type { FileTreeStyleLearning } from "../../app/ai/style-learning/use-file-tree-style-learning";
import type { FileTreeWorkspace } from "../../app/files/file-tree-action-results";
import { useFileActionStore } from "../../app/stores/file-action-store";
import {
  getCurrentFileTreeMember,
  getFileTreeWorkspace,
  isCurrentFileTreeWorkspace,
} from "../../app/stores/file-tree-store";
import {
  FILE_TREE_CONTEXT_MENU_ACTION as ACTION,
  copyNativeFileTreePath,
  isDesktopNativeFileTreeContextMenuAvailable,
  listenToNativeFileTreeContextMenuActions,
  revealNativeFileTreeItemInFinder,
  showNativeFileTreeContextMenu,
  type FileTreeContextMenuAction,
} from "../../desktop/file-tree-context-menu";
import type { FileTreeContextMenuState, TreeItemKind } from "../../types";
import { captureSidebarFocusOwner } from "../AppSidebar/sidebar-focus-ownership";

export interface FileTreeMenuRenameTarget {
  readonly workspaceSession: number;
  readonly sourcePath: string;
}

export interface FileTreeMenuSource {
  readonly workspaceSession: number;
  readonly sourcePath: string | null;
  readonly trigger: HTMLElement;
  /** Checks the lifetime of the source panel/query, independently of the trigger or member. */
  readonly isCurrent: () => boolean;
  /** Focus the replacement trigger or a local fallback when a focused page menu loses its source. */
  readonly onRestoreFocus?: () => void;
  readonly onRequestRename?: (target: FileTreeMenuRenameTarget) => void | Promise<void>;
  readonly onRequestCreate?: (
    parentPath: string,
    kind: TreeItemKind,
    defaultName: string | undefined,
    workspace: FileTreeWorkspace,
  ) => void;
  readonly onRequestDelete?: (
    node: MarkdownFileTreeNode,
    workspace: FileTreeWorkspace,
  ) => Promise<void>;
  readonly renameLabel?: string;
  readonly styleLearning?: FileTreeStyleLearning;
}

export type OpenFileTreeContextMenu = (
  event: React.MouseEvent<HTMLElement>,
  source: FileTreeMenuSource,
) => void;

interface BoundMenu {
  readonly id: string;
  readonly model: FileTreeContextMenuState;
  readonly source: FileTreeMenuSource;
  readonly workspace: FileTreeWorkspace;
  readonly nativeLease?: ReturnType<typeof captureSidebarFocusOwner>;
  pageElement?: HTMLElement;
}

function isMenuSourceCurrent({ source, workspace, model }: BoundMenu): boolean {
  return (
    source.trigger.isConnected &&
    source.isCurrent() &&
    isCurrentFileTreeWorkspace(workspace) &&
    (!model.node || getCurrentFileTreeMember(workspace, model.node.path)?.kind === model.node.kind)
  );
}

export function useFileTreeContextMenu() {
  const [contextMenu, setContextMenu] = useState<FileTreeContextMenuState | null>(null);
  const activeMenu = useRef<BoundMenu | null>(null);
  const contextMenuOpenRef = useRef(false);

  const closeContextMenu = useCallback((restoreTrigger = false) => {
    const menu = activeMenu.current;
    activeMenu.current = null;
    contextMenuOpenRef.current = false;
    menu?.nativeLease?.release();
    setContextMenu(null);
    if (restoreTrigger && menu && isMenuSourceCurrent(menu)) {
      menu.source.trigger.focus({ preventScroll: true });
    }
  }, []);

  const closeInvalidMenu = useCallback(
    (menu: BoundMenu) => {
      const restore =
        menu.pageElement?.contains(document.activeElement) &&
        isCurrentFileTreeWorkspace(menu.workspace) &&
        menu.source.isCurrent();
      closeContextMenu();
      if (restore) menu.source.onRestoreFocus?.();
    },
    [closeContextMenu],
  );

  const dispatch = useCallback(
    (menu: BoundMenu, action: FileTreeContextMenuAction) => {
      if (
        activeMenu.current !== menu ||
        !isMenuSourceCurrent(menu) ||
        menu.nativeLease?.ownsFocus() === false
      ) {
        if (activeMenu.current === menu) closeInvalidMenu(menu);
        return;
      }

      closeContextMenu(true);
      const { model, source, workspace } = menu;
      const { node } = model;
      const rootPath = workspace.rootPath;
      if (!rootPath || !isMenuSourceCurrent(menu)) return;

      const parentPath = node?.kind === "directory" ? node.path : rootPath;
      const run = async () => {
        switch (action) {
          case ACTION.newMarkdown:
          case ACTION.newMdx:
          case ACTION.newFolder:
            if (model.canCreate)
              source.onRequestCreate?.(
                parentPath,
                action === ACTION.newFolder ? "directory" : "markdown",
                action === ACTION.newMdx ? "untitled.mdx" : undefined,
                workspace,
              );
            return;
          case ACTION.rename:
            if (node && model.canRename && document.activeElement === source.trigger) {
              await source.onRequestRename?.({
                workspaceSession: workspace.workspaceSession,
                sourcePath: node.path,
              });
            }
            return;
          case ACTION.delete:
            if (node && model.canDelete) await source.onRequestDelete?.(node, workspace);
            return;
          case ACTION.copyAbsolutePath:
          case ACTION.copyRelativePath: {
            if (!node) return;
            const lease = captureSidebarFocusOwner(source.trigger);
            try {
              await copyNativeFileTreePath({
                rootPath,
                path: node.path,
                relative: action === ACTION.copyRelativePath,
                isCurrent: () => lease.ownsFocus() && isMenuSourceCurrent(menu),
              });
            } finally {
              lease.release();
            }
            return;
          }
          case ACTION.revealInFinder:
            if (node) await revealNativeFileTreeItemInFinder({ rootPath, path: node.path });
            return;
          case ACTION.styleExclude:
            if (node && model.styleLearning === "exclude")
              await source.styleLearning?.exclude(node);
            return;
          case ACTION.styleRestore:
            if (node && model.styleLearning === "restore")
              await source.styleLearning?.restore(node);
            return;
        }
      };

      void run().catch((error: unknown) => {
        if (isMenuSourceCurrent(menu)) useFileActionStore.getState().showFileActionError(error);
      });
    },
    [closeContextMenu, closeInvalidMenu],
  );

  useEffect(
    () =>
      listenToNativeFileTreeContextMenuActions((id, action) => {
        const menu = activeMenu.current;
        if (menu?.id === id && menu.nativeLease) dispatch(menu, action);
      }),
    [dispatch],
  );

  useLayoutEffect(() => {
    if (activeMenu.current && !isMenuSourceCurrent(activeMenu.current))
      closeInvalidMenu(activeMenu.current);
  });
  useLayoutEffect(
    () => () => {
      activeMenu.current?.nativeLease?.release();
      activeMenu.current = null;
    },
    [],
  );

  const openContextMenu: OpenFileTreeContextMenu = useCallback(
    (event, source) => {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu();

      const workspace = getFileTreeWorkspace();
      if (
        !workspace.rootPath ||
        workspace.workspaceSession !== source.workspaceSession ||
        !source.isCurrent() ||
        !source.trigger.isConnected
      )
        return;
      const node =
        source.sourcePath === null ? null : getCurrentFileTreeMember(workspace, source.sourcePath);
      if (source.sourcePath !== null && !node) return;
      const editable = Boolean(node && node.path !== workspace.rootPath);
      const model: FileTreeContextMenuState = {
        x: event.clientX,
        y: event.clientY,
        node,
        canCreate: Boolean(source.onRequestCreate),
        canRename: editable && Boolean(source.onRequestRename),
        canDelete: editable && Boolean(source.onRequestDelete),
        renameLabel: source.renameLabel,
        styleLearning: source.styleLearning?.itemFor(node),
      };
      if (!node && !model.canCreate) return;

      source.trigger.focus({ preventScroll: true });
      const id = crypto.randomUUID();
      if (isDesktopNativeFileTreeContextMenuAvailable()) {
        const lease = captureSidebarFocusOwner(source.trigger);
        activeMenu.current = { id, model, source, workspace, nativeLease: lease };
        void showNativeFileTreeContextMenu({
          ...model,
          menuInstance: id,
          hasNode: Boolean(node),
        }).catch((error: unknown) => {
          const menu = activeMenu.current;
          if (menu?.id !== id) return;
          closeContextMenu();
          if (isMenuSourceCurrent(menu)) useFileActionStore.getState().showFileActionError(error);
        });
        return;
      }

      activeMenu.current = { id, model, source, workspace };
      contextMenuOpenRef.current = true;
      setContextMenu(model);
    },
    [closeContextMenu],
  );

  const runContextMenuAction = useCallback(
    (model: FileTreeContextMenuState, action: FileTreeContextMenuAction) => {
      const menu = activeMenu.current;
      if (menu?.model === model) dispatch(menu, action);
    },
    [dispatch],
  );

  const bindContextMenuFocus = useCallback(
    (model: FileTreeContextMenuState, element: HTMLElement) => {
      const menu = activeMenu.current;
      if (menu?.model === model) menu.pageElement = element;
    },
    [],
  );

  return {
    contextMenu,
    contextMenuOpenRef,
    openContextMenu,
    closeContextMenu,
    runContextMenuAction,
    bindContextMenuFocus,
  };
}
