import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts, OPEN_FOLDER_SHORTCUT } from "@md-editor/app-ui";
import {
  createDefaultCollapsedDirectoryPaths,
  readCollapsedPaths,
  writeCollapsedPaths,
  isSameOrChildPath,
  type MarkdownFileTreeNode,
  type RuntimeFileService,
} from "@md-editor/file-system";
import { findFirstMarkdownPath } from "../../app/files/file-tree-mutations";
import {
  FILE_TREE_CONTEXT_MENU_ACTION,
  copyNativeFileTreePath,
  isDesktopNativeFileTreeContextMenuAvailable,
  listenToNativeFileTreeContextMenuActions,
  revealNativeFileTreeItemInFinder,
  showNativeFileTreeContextMenu,
  type FileTreeContextMenuAction,
} from "../../desktop/file-tree-context-menu";
import { useDocumentSnapshot } from "../../app/document-store";
import { cx } from "../../lib/cx";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { useFileActionStore } from "../../app/stores/file-action-store";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import type { FileTreeContextMenuState, TreeItemKind } from "../../types";
import { FileTreeNodeView } from "./FileTreeNodeView";
import { SearchResultRow } from "./SearchResultRow";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { useFileTreeStyleLearning } from "../../app/ai/style-learning/use-file-tree-style-learning";
import type { EditingState } from "./types";
import { normalizeSearchQuery, collectSearchResults } from "./utils";
import type { FileTreeDropRejection } from "./file-tree-drag";
import { useFileTreeDrag } from "./useFileTreeDrag";
import "./FileTreePanel.css";

export interface FileTreePanelProps {
  readonly fileService: RuntimeFileService;
  readonly searchQuery?: string;
}

export function FileTreePanel({ fileService, searchQuery = "" }: FileTreePanelProps) {
  const { t } = useTranslation();
  const { folder, createTreeItem, renameTreeItem, moveTreeItem, deleteTreeItem } =
    useFileTreeStore();
  const { openAssetFromTree } = useDocumentUiStore();
  const { dispatchCommand, openDocumentFromTree } = useDesktopEditorActions();
  const { showFileActionError } = useFileActionStore();
  const { filePath: activeFilePath, isDirty } = useDocumentSnapshot();
  // 未保存语义只有一份：活动 Markdown 文档的「正文 vs 保存基线」差异。
  // 打开图片预览不会改变文档快照，因此资产行永远不会因为预览而被标脏。
  const unsavedFilePath = isDirty ? activeFilePath : null;
  const styleLearning = useFileTreeStyleLearning();

  const onOpenFolder = useCallback(
    () => void dispatchCommand("file.openFolder"),
    [dispatchCommand],
  );
  const onOpenFile = useCallback(
    (filePath: string) => void openDocumentFromTree(filePath),
    [openDocumentFromTree],
  );
  const onOpenAsset = useCallback(
    (node: MarkdownFileTreeNode) => openAssetFromTree(node),
    [openAssetFromTree],
  );
  const onCreateTreeItem = useCallback(
    (parentPath: string, kind: TreeItemKind, name: string) =>
      void createTreeItem(fileService, parentPath, kind, name),
    [createTreeItem, fileService],
  );
  const onRenameTreeItem = useCallback(
    (node: MarkdownFileTreeNode, name: string) => void renameTreeItem(fileService, node, name),
    [fileService, renameTreeItem],
  );
  const onDeleteTreeItem = useCallback(
    (node: MarkdownFileTreeNode) => void deleteTreeItem(fileService, node),
    [deleteTreeItem, fileService],
  );
  const onMoveTreeItem = useCallback(
    (node: MarkdownFileTreeNode, parentPath: string) =>
      void moveTreeItem(fileService, node, parentPath),
    [fileService, moveTreeItem],
  );
  const onContextMenuError = showFileActionError;
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<FileTreeContextMenuState | null>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const collapsedPathsRootRef = useRef<string | null>(null);
  const contextMenuTargetRef = useRef<FileTreeContextMenuState | null>(null);
  const normalizedSearchQuery = normalizeSearchQuery(searchQuery);
  const searchResults = useMemo(
    () =>
      folder && normalizedSearchQuery
        ? collectSearchResults(folder.tree, normalizedSearchQuery)
        : [],
    [folder, normalizedSearchQuery],
  );

  // 拖拽控制器把「拖到哪个目录」交给 store：打开文档路径跟随、最近文件与风格学习同步
  // 全在 store 里完成，面板不硬算移动影响面。
  const expandFolder = useCallback((path: string) => {
    setCollapsedPaths((current) => {
      if (!current.has(path)) return current;
      const next = new Set(current);
      next.delete(path);
      return next;
    });
  }, []);
  const { dragState, beginDrag, moveDrag, endDrag, cancelDrag, consumeDragClick } = useFileTreeDrag(
    { folder, onExpandFolder: expandFolder, onMove: onMoveTreeItem },
  );
  // 拖拽结束后浏览器会补发一次 click：吃掉它，避免拖动顺手打开文档或折叠目录。
  const guardedOpenFile = useCallback(
    (filePath: string) => {
      if (consumeDragClick()) return;
      onOpenFile(filePath);
    },
    [consumeDragClick, onOpenFile],
  );
  const guardedOpenAsset = useCallback(
    (node: MarkdownFileTreeNode) => {
      if (consumeDragClick()) return;
      onOpenAsset(node);
    },
    [consumeDragClick, onOpenAsset],
  );
  const dragRejection = dragState?.active ? dragState.rejection : null;
  const isRootDropTarget =
    Boolean(dragState?.active) &&
    !dragRejection &&
    dragState?.dropParentPath !== null &&
    dragState?.dropTargetPath === null;

  useEffect(() => {
    const nextRootPath = folder?.rootPath ?? null;
    if (collapsedPathsRootRef.current === nextRootPath) {
      return;
    }

    collapsedPathsRootRef.current = nextRootPath;
    if (!folder) {
      setCollapsedPaths(new Set());
      return;
    }

    const storedCollapsedPaths = readCollapsedPaths(folder.rootPath);
    setCollapsedPaths(
      storedCollapsedPaths ??
        createDefaultCollapsedDirectoryPaths(
          folder.tree,
          activeFilePath && isSameOrChildPath(activeFilePath, folder.rootPath)
            ? activeFilePath
            : findFirstMarkdownPath(folder.tree),
        ),
    );
  }, [activeFilePath, folder]);

  useEffect(() => {
    if (!folder?.rootPath || collapsedPathsRootRef.current !== folder.rootPath) {
      return;
    }

    writeCollapsedPaths(folder.rootPath, collapsedPaths);
  }, [collapsedPaths, folder?.rootPath]);

  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const closeMenu = () => setContextMenu(null);
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", closeMenu);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", closeMenu);
    };
  }, [contextMenu]);

  const toggleCollapsed = useCallback(
    (path: string) => {
      if (consumeDragClick()) return;
      setCollapsedPaths((current) => {
        const next = new Set(current);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });
    },
    [consumeDragClick],
  );

  const startCreate = useCallback(
    (parentPath: string, kind: TreeItemKind, defaultName?: string) => {
      const nextDefaultName = defaultName ?? (kind === "markdown" ? "untitled.md" : "untitled");
      // 展开目标目录
      setCollapsedPaths((current) => {
        const next = new Set(current);
        next.delete(parentPath);
        return next;
      });
      setEditing({ mode: "create", parentPath, kind, defaultName: nextDefaultName });
    },
    [],
  );

  const startRename = useCallback((node: MarkdownFileTreeNode) => {
    setEditing({ mode: "rename", node });
  }, []);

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
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.copyAbsolutePath:
          if (menu.node) {
            await copyNativeFileTreePath({
              rootPath: folder.rootPath,
              path: menu.node.path,
              relative: false,
            });
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.revealInFinder:
          if (menu.node) {
            await revealNativeFileTreeItemInFinder({
              rootPath: folder.rootPath,
              path: menu.node.path,
            });
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.rename:
          if (menu.node) {
            startRename(menu.node);
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.delete:
          if (menu.node) {
            onDeleteTreeItem(menu.node);
          }
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.styleExclude:
          if (menu.node) await styleLearning.exclude(menu.node);
          break;
        case FILE_TREE_CONTEXT_MENU_ACTION.styleRestore:
          if (menu.node) await styleLearning.restore(menu.node);
          break;
      }
    },
    [folder, onDeleteTreeItem, startCreate, startRename, styleLearning],
  );

  const runContextMenuActionWithErrorHandling = useCallback(
    (menu: FileTreeContextMenuState, action: FileTreeContextMenuAction) => {
      void runContextMenuAction(menu, action).catch((error: unknown) => {
        onContextMenuError?.(error);
      });
    },
    [onContextMenuError, runContextMenuAction],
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

      if (isDesktopNativeFileTreeContextMenuAvailable()) {
        setContextMenu(null);
        void showNativeFileTreeContextMenu({
          x: menu.x,
          y: menu.y,
          hasNode: Boolean(node),
          styleLearning: styleLearning.itemFor(node),
        }).catch((error: unknown) => {
          onContextMenuError?.(error);
        });
        return;
      }

      setContextMenu(menu);
    },
    [onContextMenuError, styleLearning],
  );

  const commitEdit = useCallback(
    (name: string) => {
      if (!editing) return;
      const trimmed = name.trim();
      if (trimmed) {
        if (editing.mode === "create") {
          onCreateTreeItem(editing.parentPath, editing.kind, trimmed);
        } else {
          onRenameTreeItem(editing.node, trimmed);
        }
      }
      setEditing(null);
    },
    [editing, onCreateTreeItem, onRenameTreeItem],
  );

  const cancelEdit = useCallback(() => setEditing(null), []);

  if (!folder) {
    return (
      <div className="flex min-h-0 flex-1 select-none flex-col items-center justify-center p-5 text-center">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--theme-surface)] shadow-[0_0_0_0.5px_var(--theme-hairline)]">
          <FolderIcon
            className="size-5 stroke-[1.75] text-[var(--theme-primary)]"
            aria-hidden="true"
          />
        </div>
        <p className="mb-1 text-[13px] font-medium text-[var(--theme-title)]">
          {t("fileTree.emptyWorkspaceTitle")}
        </p>
        <p className="mb-4 max-w-[192px] text-xs leading-relaxed text-[var(--theme-control-subtle)]">
          {t("fileTree.emptyWorkspaceDesc")}
        </p>
        <button
          type="button"
          className="group inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--theme-surface)] px-3 py-1.5 text-xs font-medium text-[var(--theme-title)] shadow-[0_0_0_0.5px_var(--theme-hairline)] transition-[background-color,box-shadow,transform] duration-120 hover:bg-[var(--theme-control-hover)] hover:shadow-[0_0_0_0.5px_var(--theme-border-strong)] active:scale-[0.97]"
          onClick={onOpenFolder}
        >
          <span>{t("fileTree.openFolder")}</span>
          {/* 快捷键取自内置 keymap 常量，避免展示与实际绑定不一致 */}
          <span className="flex items-center gap-0.5">
            {formatKeymapParts(OPEN_FOLDER_SHORTCUT).map((part, index) => (
              <kbd
                key={`${part}-${index}`}
                className="min-w-4 rounded-sm bg-[var(--theme-control-hover)] px-1 text-center font-mono text-[11px] leading-4 text-[var(--theme-control-subtle)] shadow-[0_0_0_0.5px_var(--theme-hairline)] group-hover:text-[var(--theme-title)]"
              >
                {part}
              </kbd>
            ))}
          </span>
        </button>
      </div>
    );
  }

  if (normalizedSearchQuery) {
    return (
      <div
        className="file-tree-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-transparent pb-14 pt-1"
        onContextMenu={(event) => openContextMenu(event, null)}
      >
        {searchResults.length > 0 ? (
          searchResults.map((node) => (
            <SearchResultRow
              key={node.path}
              node={node}
              rootPath={folder.rootPath}
              activeFilePath={activeFilePath}
              unsavedFilePath={unsavedFilePath}
              onOpenFile={onOpenFile}
              onOpenAsset={onOpenAsset}
              onOpenContextMenu={openContextMenu}
            />
          ))
        ) : (
          <p className="m-0 px-4 py-3 text-[13px] text-[var(--theme-control-subtle)]">
            {t("fileTree.noResults")}
          </p>
        )}
        {contextMenu ? (
          <FileTreeContextMenu
            menu={contextMenu}
            onClose={() => setContextMenu(null)}
            onRunAction={runContextMenuActionWithErrorHandling}
            styleLearning={styleLearning.itemFor(contextMenu.node)}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-file-tree-root={folder.rootPath}
      data-drop-target={isRootDropTarget ? "active" : undefined}
      className={cx(
        "file-tree-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-transparent pb-14 pt-1",
        dragRejection ? "cursor-not-allowed" : undefined,
      )}
      onContextMenu={(event) => openContextMenu(event, null)}
      onPointerDown={beginDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={cancelDrag}
    >
      <FileTreeNodeView
        node={folder.tree}
        activeFilePath={activeFilePath}
        unsavedFilePath={unsavedFilePath}
        collapsedPaths={collapsedPaths}
        editing={editing}
        dragState={dragState}
        onToggleCollapsed={toggleCollapsed}
        onOpenFile={guardedOpenFile}
        onOpenAsset={guardedOpenAsset}
        onOpenContextMenu={openContextMenu}
        onCommitEdit={commitEdit}
        onCancelEdit={cancelEdit}
        onCreateRootFile={() => startCreate(folder.rootPath, "markdown")}
      />
      {dragRejection ? (
        // 非法目标就地说明原因：不弹确认框、不动文件。
        <div
          role="status"
          data-drag-hint={dragRejection}
          className="pointer-events-none sticky bottom-0 mx-2 mt-1 rounded-lg border border-[var(--theme-danger-text)]/30 bg-[var(--theme-surface)] px-2.5 py-1.5 text-[11px] leading-normal text-[var(--theme-danger-text)]"
        >
          {t(dragRejectionMessageKey(dragRejection))}
        </div>
      ) : null}
      {contextMenu ? (
        <FileTreeContextMenu
          menu={contextMenu}
          onClose={() => setContextMenu(null)}
          onRunAction={runContextMenuActionWithErrorHandling}
          styleLearning={styleLearning.itemFor(contextMenu.node)}
        />
      ) : null}
    </div>
  );
}

/** 放置被拒原因 → 文案键：界面只解释一次，不重复弹提示。 */
type FileTreeDragMessageKey =
  | "fileTree.drag.blockedSelf"
  | "fileTree.drag.blockedSubtree"
  | "fileTree.drag.blockedNotFolder"
  | "fileTree.drag.blockedSameFolder"
  | "fileTree.drag.blockedNameConflict";

function dragRejectionMessageKey(reason: FileTreeDropRejection): FileTreeDragMessageKey {
  switch (reason) {
    case "self":
      return "fileTree.drag.blockedSelf";
    case "subtree":
      return "fileTree.drag.blockedSubtree";
    case "not-folder":
      return "fileTree.drag.blockedNotFolder";
    case "same-folder":
      return "fileTree.drag.blockedSameFolder";
    case "name-conflict":
      return "fileTree.drag.blockedNameConflict";
  }
}
