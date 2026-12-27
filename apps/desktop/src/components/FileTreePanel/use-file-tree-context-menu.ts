/**
 * @file use-file-tree-context-menu.ts
 * @description
 * 文件树右键菜单（页内浮层 + 桌面原生菜单适配）的焦点、键盘优先级与动作分发。
 *
 * 焦点契约：
 * - 右键目标行成为下一次 Esc/动作后的焦点归属；
 * - 菜单打开期间按键先被菜单消费（Esc 只关菜单并回原行，不连带关闭窄窗抽屉）；
 * - 改名/新建由行内输入框接管焦点，删除在确认结果落地后按候选顺序恢复焦点。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import type { useFileTreeStyleLearning } from "../../app/ai/style-learning/use-file-tree-style-learning";
import type { FileTreeContextMenuState, TreeItemKind } from "../../types";
import {
  FILE_TREE_CONTEXT_MENU_ACTION,
  copyNativeFileTreePath,
  isDesktopNativeFileTreeContextMenuAvailable,
  listenToNativeFileTreeContextMenuActions,
  revealNativeFileTreeItemInFinder,
  showNativeFileTreeContextMenu,
  type FileTreeContextMenuAction,
} from "../../desktop/file-tree-context-menu";
import type { FileTreeFocusRequest } from "./use-file-tree-focus";

export interface UseFileTreeContextMenuOptions {
  readonly folder: MarkdownFolder | null;
  readonly styleLearning: ReturnType<typeof useFileTreeStyleLearning>;
  readonly getTabbablePath: () => string | null;
  readonly registerFocus: (path: string) => void;
  readonly requestFocus: (request: FileTreeFocusRequest) => void;
  readonly startCreate: (
    parentPath: string,
    kind: TreeItemKind,
    defaultName?: string,
    origin?: "root-new-file",
  ) => void;
  readonly startRename: (node: MarkdownFileTreeNode) => void;
  readonly onDeleteTreeItem: (node: MarkdownFileTreeNode) => Promise<void>;
  readonly showFileActionError?: (error: unknown) => void;
  readonly contextMenuOpenRef: React.RefObject<boolean>;
}

export interface FileTreeContextMenuController {
  readonly contextMenu: FileTreeContextMenuState | null;
  readonly openContextMenu: (event: React.MouseEvent, node: MarkdownFileTreeNode | null) => void;
  readonly closeContextMenu: () => void;
  readonly runContextMenuActionWithErrorHandling: (
    menu: FileTreeContextMenuState,
    action: FileTreeContextMenuAction,
  ) => void;
}

export function useFileTreeContextMenu({
  folder,
  styleLearning,
  getTabbablePath,
  registerFocus,
  requestFocus,
  startCreate,
  startRename,
  onDeleteTreeItem,
  showFileActionError,
  contextMenuOpenRef,
}: UseFileTreeContextMenuOptions): FileTreeContextMenuController {
  const [contextMenu, setContextMenu] = useState<FileTreeContextMenuState | null>(null);
  const contextMenuTargetRef = useRef<FileTreeContextMenuState | null>(null);
  const contextMenuReturnPathRef = useRef<string | null>(null);

  const closeContextMenu = useCallback(() => {
    contextMenuOpenRef.current = false;
    setContextMenu(null);
  }, [contextMenuOpenRef]);

  // 页内菜单关闭 & 键盘优先：Escape 只关菜单并回到原行（不连带关窄窗抽屉），
  // 菜单打开期间的其它按键只关菜单、不继续触发树行操作。
  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const closeOnClick = () => {
      closeContextMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Meta" ||
        event.key === "Control" ||
        event.key === "Alt" ||
        event.key === "Shift"
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu();
      if (event.key === "Escape") {
        const returnPath = contextMenuReturnPathRef.current ?? getTabbablePath();
        if (returnPath) {
          requestFocus({ kind: "rows", candidates: [returnPath] });
        }
      }
    };
    window.addEventListener("click", closeOnClick);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("click", closeOnClick);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [closeContextMenu, contextMenu, contextMenuOpenRef, requestFocus, getTabbablePath]);

  const focusMenuTarget = useCallback(
    (menu: FileTreeContextMenuState) => {
      const targetPath = menu.node?.path ?? contextMenuReturnPathRef.current ?? getTabbablePath();
      if (targetPath) {
        requestFocus({ kind: "rows", candidates: [targetPath] });
      }
    },
    [requestFocus, getTabbablePath],
  );

  const runContextMenuAction = useCallback(
    async (menu: FileTreeContextMenuState, action: FileTreeContextMenuAction) => {
      if (!folder) {
        return;
      }

      const parentPath = menu.node?.kind === "directory" ? menu.node.path : folder.rootPath;

      switch (action) {
        case FILE_TREE_CONTEXT_MENU_ACTION.newMarkdown:
          startCreate(parentPath, "markdown");
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.newMdx:
          startCreate(parentPath, "markdown", "untitled.mdx");
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.newFolder:
          startCreate(parentPath, "directory");
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.copyRelativePath:
          if (menu.node) {
            await copyNativeFileTreePath({
              rootPath: folder.rootPath,
              path: menu.node.path,
              relative: true,
            });
          }
          focusMenuTarget(menu);
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.copyAbsolutePath:
          if (menu.node) {
            await copyNativeFileTreePath({
              rootPath: folder.rootPath,
              path: menu.node.path,
              relative: false,
            });
          }
          focusMenuTarget(menu);
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.revealInFinder:
          if (menu.node) {
            await revealNativeFileTreeItemInFinder({
              rootPath: folder.rootPath,
              path: menu.node.path,
            });
          }
          focusMenuTarget(menu);
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.rename:
          if (menu.node) {
            startRename(menu.node);
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.delete:
          if (menu.node) {
            await onDeleteTreeItem(menu.node);
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.styleExclude:
          if (menu.node) await styleLearning.exclude(menu.node);
          focusMenuTarget(menu);
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.styleRestore:
          if (menu.node) await styleLearning.restore(menu.node);
          focusMenuTarget(menu);
          break;
      }
    },
    [focusMenuTarget, folder, onDeleteTreeItem, startCreate, startRename, styleLearning],
  );

  const runContextMenuActionWithErrorHandling = useCallback(
    (menu: FileTreeContextMenuState, action: FileTreeContextMenuAction) => {
      void runContextMenuAction(menu, action).catch((error: unknown) => {
        showFileActionError?.(error);
      });
    },
    [runContextMenuAction, showFileActionError],
  );

  useEffect(() => {
    return listenToNativeFileTreeContextMenuActions((action) => {
      const menu = contextMenuTargetRef.current;
      if (!menu) {
        return;
      }

      runContextMenuActionWithErrorHandling(menu, action);
    });
  }, [runContextMenuActionWithErrorHandling]);

  const openContextMenu = useCallback(
    (event: React.MouseEvent, node: MarkdownFileTreeNode | null) => {
      event.preventDefault();
      event.stopPropagation();

      const menu = {
        x: event.clientX,
        y: event.clientY,
        node,
      };
      contextMenuTargetRef.current = menu;
      contextMenuReturnPathRef.current = node?.path ?? getTabbablePath();
      if (node) {
        // 右键目标即为下一次 Esc/菜单动作的焦点归属；roving 游标同步到该行。
        registerFocus(node.path);
      }

      if (isDesktopNativeFileTreeContextMenuAvailable()) {
        contextMenuOpenRef.current = false;
        setContextMenu(null);
        void showNativeFileTreeContextMenu({
          x: menu.x,
          y: menu.y,
          hasNode: Boolean(node),
          styleLearning: styleLearning.itemFor(node),
        }).catch((error: unknown) => {
          showFileActionError?.(error);
        });
        return;
      }

      contextMenuOpenRef.current = true;
      setContextMenu(menu);
    },
    [contextMenuOpenRef, registerFocus, showFileActionError, styleLearning, getTabbablePath],
  );

  return {
    contextMenu,
    openContextMenu,
    closeContextMenu,
    runContextMenuActionWithErrorHandling,
  };
}
