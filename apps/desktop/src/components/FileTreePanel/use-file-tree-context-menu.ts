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
  readonly generation: number;
  readonly model: FileTreeContextMenuState;
  readonly source: FileTreeMenuSource;
  readonly workspace: FileTreeWorkspace;
  readonly nativeLease?: ReturnType<typeof captureSidebarFocusOwner>;
  pageElement?: HTMLElement | null;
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
  const generation = useRef(0);

  const isContextMenuCurrent = useCallback(
    (model: FileTreeContextMenuState) => activeMenu.current?.model === model,
    [],
  );

  const detachMenu = useCallback((menu: BoundMenu): boolean => {
    if (activeMenu.current !== menu) return false;
    activeMenu.current = null;
    contextMenuOpenRef.current = false;
    menu.nativeLease?.release();
    setContextMenu(null);
    return true;
  }, []);

  const closeContextMenu = useCallback(() => {
    // A panel dismissal also invalidates a menu still being opened.
    generation.current += 1;
    const menu = activeMenu.current;
    if (menu) detachMenu(menu);
  }, [detachMenu]);

  const closeInvalidMenu = useCallback(
    (menu: BoundMenu) => {
      const restore =
        menu.pageElement?.contains(document.activeElement) &&
        isCurrentFileTreeWorkspace(menu.workspace) &&
        menu.source.isCurrent();
      if (detachMenu(menu) && restore) menu.source.onRestoreFocus?.();
    },
    [detachMenu],
  );

  const dismissContextMenu = useCallback(
    (model: FileTreeContextMenuState, restoreTrigger = false) => {
      const menu = activeMenu.current;
      if (menu?.model !== model) return;
      if (restoreTrigger && !isMenuSourceCurrent(menu)) {
        closeInvalidMenu(menu);
      } else if (detachMenu(menu) && restoreTrigger) {
        menu.source.trigger.focus({ preventScroll: true });
      }
    },
    [closeInvalidMenu, detachMenu],
  );

  const dispatch = useCallback(
    (menu: BoundMenu, action: FileTreeContextMenuAction) => {
      if (
        activeMenu.current !== menu ||
        !isMenuSourceCurrent(menu) ||
        (menu.nativeLease
          ? !menu.nativeLease.ownsFocus()
          : !menu.pageElement?.contains(menu.source.trigger.ownerDocument.activeElement))
      ) {
        if (activeMenu.current === menu) closeInvalidMenu(menu);
        return;
      }

      const { model, source, workspace } = menu;
      const { node } = model;
      const { trigger } = source;
      const rootPath = workspace.rootPath;
      if (!rootPath) return;

      // Focus can run application code, including another open and close on this trigger.
      const restoreLease = captureSidebarFocusOwner(trigger, (target) => target === trigger);
      try {
        if (!detachMenu(menu)) return;
        trigger.focus({ preventScroll: true });
        if (
          generation.current !== menu.generation ||
          !isMenuSourceCurrent(menu) ||
          !restoreLease.ownsFocus() ||
          trigger.ownerDocument.activeElement !== trigger
        )
          return;
      } finally {
        restoreLease.release();
      }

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
            if (node && model.canRename) {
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
        if (generation.current === menu.generation && isMenuSourceCurrent(menu))
          useFileActionStore.getState().showFileActionError(error);
      });
    },
    [closeInvalidMenu, detachMenu],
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
      generation.current += 1;
      activeMenu.current?.nativeLease?.release();
      activeMenu.current = null;
      contextMenuOpenRef.current = false;
    },
    [],
  );

  const openContextMenu: OpenFileTreeContextMenu = useCallback(
    (event, source) => {
      event.preventDefault();
      event.stopPropagation();
      const menuGeneration = ++generation.current;
      const previous = activeMenu.current;
      if (previous) detachMenu(previous);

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
      if ((!node && !model.canCreate) || generation.current !== menuGeneration) return;

      const id = crypto.randomUUID();
      const menu = { id, generation: menuGeneration, model, source, workspace };
      const { trigger } = source;
      const openingLease = captureSidebarFocusOwner(trigger, (target) => target === trigger);
      try {
        trigger.focus({ preventScroll: true });
        if (
          generation.current !== menuGeneration ||
          !isMenuSourceCurrent(menu) ||
          !openingLease.ownsFocus() ||
          trigger.ownerDocument.activeElement !== trigger
        )
          return;
      } finally {
        openingLease.release();
      }
      if (isDesktopNativeFileTreeContextMenuAvailable()) {
        const lease = captureSidebarFocusOwner(trigger);
        activeMenu.current = { ...menu, nativeLease: lease };
        void showNativeFileTreeContextMenu({
          ...model,
          menuInstance: id,
          hasNode: Boolean(node),
        }).catch((error: unknown) => {
          const active = activeMenu.current;
          if (active?.id !== id) return;
          detachMenu(active);
          if (isMenuSourceCurrent(active)) useFileActionStore.getState().showFileActionError(error);
        });
        return;
      }

      activeMenu.current = menu;
      contextMenuOpenRef.current = true;
      setContextMenu(model);
    },
    [detachMenu],
  );

  const runContextMenuAction = useCallback(
    (model: FileTreeContextMenuState, action: FileTreeContextMenuAction) => {
      const menu = activeMenu.current;
      if (menu?.model === model) dispatch(menu, action);
    },
    [dispatch],
  );

  const bindContextMenuFocus = useCallback(
    (model: FileTreeContextMenuState, element: HTMLElement | null) => {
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
    dismissContextMenu,
    isContextMenuCurrent,
    runContextMenuAction,
    bindContextMenuFocus,
  };
}
