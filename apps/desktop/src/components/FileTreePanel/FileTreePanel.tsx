import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderIcon, PlusIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts, OPEN_FOLDER_SHORTCUT, useEditorUiActions } from "@md-editor/app-ui";
import {
  createDefaultCollapsedDirectoryPaths,
  dirname,
  joinPath,
  readCollapsedPaths,
  writeCollapsedPaths,
  isSameOrChildPath,
  type MarkdownFileTreeNode,
  type RuntimeFileService,
} from "@md-editor/file-system";
import { findFileTreeNode, findFirstMarkdownPath } from "../../app/files/file-tree-mutations";
import { useDocumentSnapshot } from "../../app/document-store";
import { cx } from "../../lib/cx";
import { getOperatingSystem, isComposingKeyboardEvent } from "../../lib/keyboard";
import { NARROW_SIDEBAR_MEDIA_QUERY } from "../AppSidebar/use-narrow-sidebar-drawer";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { useFileActionStore } from "../../app/stores/file-action-store";
import { getFileTreeWorkspace, useFileTreeStore } from "../../app/stores/file-tree-store";
import type { TreeItemKind } from "../../types";
import { FileTreeNodeView } from "./FileTreeNodeView";
import { SearchResultRow } from "./SearchResultRow";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { useFileTreeStyleLearning } from "../../app/ai/style-learning/use-file-tree-style-learning";
import type { InlineInputCommitSource } from "./InlineInput";
import type { EditingState } from "./types";
import { normalizeSearchQuery, collectSearchResults } from "./utils";
import type { FileTreeDropRejection } from "./file-tree-drag";
import {
  collectVisibleFileTreeRows,
  indexVisibleFileTreeRows,
  isUnmodifiedEditingDefault,
  resolveFileTreeNavigation,
  resolveFileTreeRowKey,
  resolveFocusCandidatesAfterRemoval,
} from "./file-tree-keyboard";
import {
  ensureFileTreeElementVisible,
  useFileTreeFocus,
  type FileTreeFocusMemory,
} from "./use-file-tree-focus";
import { useFileTreeContextMenu } from "./use-file-tree-context-menu";
import { useFileTreeDrag } from "./useFileTreeDrag";
import "./FileTreePanel.css";

export interface FileTreePanelProps {
  readonly fileService: RuntimeFileService;
  readonly searchQuery?: string;
  readonly focusMemory: React.RefObject<FileTreeFocusMemory | null>;
}

export function FileTreePanel({ fileService, searchQuery = "", focusMemory }: FileTreePanelProps) {
  const { t } = useTranslation();
  const { getRendererPorts } = useEditorUiActions();
  const fileTree = useFileTreeStore();
  const { folder, createTreeItem, renameTreeItem, moveTreeItem, deleteTreeItem } = fileTree;
  const { workspaceSession } = getFileTreeWorkspace(fileTree);
  const { openAssetFromTree } = useDocumentUiStore();
  const { dispatchCommand, openDocumentFromTree } = useDesktopEditorActions();
  const { showFileActionError } = useFileActionStore();
  const { filePath: activeFilePath } = useDocumentSnapshot();
  const styleLearning = useFileTreeStyleLearning();
  const treeHintId = useId();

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
  const onMoveTreeItem = useCallback(
    (node: MarkdownFileTreeNode, parentPath: string) =>
      void moveTreeItem(fileService, node, parentPath),
    [fileService, moveTreeItem],
  );

  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [editing, setEditing] = useState<EditingState | null>(null);
  const editingRef = useRef<EditingState | null>(null);
  const collapsedPathsRootRef = useRef<string | null>(null);
  const contextMenuOpenRef = useRef(false);
  const normalizedSearchQuery = normalizeSearchQuery(searchQuery);
  const searchResults = useMemo(
    () =>
      folder && normalizedSearchQuery
        ? collectSearchResults(folder.tree, normalizedSearchQuery)
        : [],
    [folder, normalizedSearchQuery],
  );

  const visibleRows = useMemo(
    () => (folder ? collectVisibleFileTreeRows(folder.tree, collapsedPaths, folder.rootPath) : []),
    [collapsedPaths, folder],
  );
  const indexByPath = useMemo(() => indexVisibleFileTreeRows(visibleRows), [visibleRows]);

  const updateEditingState = useCallback((next: EditingState | null) => {
    editingRef.current = next;
    setEditing(next);
  }, []);

  const {
    containerRef,
    newFileButtonRef,
    getTabbablePath,
    registerRow,
    registerFocus,
    moveFocusTo,
    requestFocus,
  } = useFileTreeFocus({
    visibleRows,
    indexByPath,
    workspaceKey: JSON.stringify([workspaceSession, folder?.rootPath]),
    activeFilePath,
    treeVisible: !normalizedSearchQuery,
    editingActive: editing !== null,
    editingPath: editing?.mode === "rename" ? editing.node.path : undefined,
    memory: focusMemory,
  });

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
  const setFolderCollapsed = useCallback((path: string, collapsed: boolean) => {
    setCollapsedPaths((current) => {
      const alreadyCollapsed = current.has(path);
      if (alreadyCollapsed === collapsed) return current;
      const next = new Set(current);
      if (collapsed) {
        next.add(path);
      } else {
        next.delete(path);
      }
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

  // 刷新删除了正在编辑的节点时取消编辑，避免残留无主输入框状态。
  useEffect(() => {
    const current = editingRef.current;
    if (!current || !folder) return;
    if (current.mode === "rename" && findFileTreeNode(folder.tree, current.node.path) === null) {
      updateEditingState(null);
      requestFocus({ kind: "rows", candidates: [] });
    }
  }, [folder, requestFocus, updateEditingState]);

  // 行内编辑框挂载后滚入可见区（避开底部渐隐层）；重命名/新建都在末尾或深层行发生。
  useLayoutEffect(() => {
    if (!editing) return;
    const revealInput = () => {
      const container = containerRef.current;
      const input = container?.querySelector<HTMLElement>("[data-file-tree-inline-input]");
      if (container && input) {
        ensureFileTreeElementVisible(container, input);
      }
    };
    revealInput();
    const frame = window.requestAnimationFrame(revealInput);
    return () => window.cancelAnimationFrame(frame);
  }, [containerRef, editing]);

  const toggleFolderCollapsed = useCallback((path: string) => {
    setCollapsedPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const toggleCollapsed = useCallback(
    (path: string) => {
      if (consumeDragClick()) return;
      toggleFolderCollapsed(path);
    },
    [consumeDragClick, toggleFolderCollapsed],
  );

  const startCreate = useCallback(
    (parentPath: string, kind: TreeItemKind, defaultName?: string, origin?: "root-new-file") => {
      const nextDefaultName = defaultName ?? (kind === "markdown" ? "untitled.md" : "untitled");
      // 展开目标目录（含根已折叠时从＋新建）
      expandFolder(parentPath);
      updateEditingState({
        mode: "create",
        parentPath,
        kind,
        defaultName: nextDefaultName,
        origin,
      });
    },
    [expandFolder, updateEditingState],
  );

  const startRename = useCallback(
    (node: MarkdownFileTreeNode) => {
      updateEditingState({ mode: "rename", node });
    },
    [updateEditingState],
  );

  const returnFocusToEditor = useCallback((): boolean => {
    const access = getRendererPorts();
    if (access.status !== "available") {
      return false;
    }
    access.ports.focus();
    return true;
  }, [getRendererPorts]);

  const isNarrowDrawer = useCallback((): boolean => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(NARROW_SIDEBAR_MEDIA_QUERY).matches;
  }, []);

  const requestFocusAfterEditCancel = useCallback(
    (current: EditingState) => {
      if (current.mode === "rename") {
        requestFocus({ kind: "rows", candidates: [current.node.path] });
        return;
      }
      if (current.origin === "root-new-file") {
        requestFocus({ kind: "new-file-button" });
        return;
      }
      requestFocus({ kind: "rows", candidates: [current.parentPath] });
    },
    [requestFocus],
  );

  const commitEdit = useCallback(
    (rawName: string, source: InlineInputCommitSource) => {
      const current = editingRef.current;
      if (!current) return;
      updateEditingState(null);
      const trimmed = rawName.trim();
      if (!trimmed) {
        // 空名不改名/不新建：按取消处理并恢复焦点，避免任何失焦副作用。
        if (source.kind === "keyboard") {
          requestFocusAfterEditCancel(current);
        }
        return;
      }
      if (current.mode === "create") {
        const targetPath = joinPath(current.parentPath, trimmed);
        void createTreeItem(fileService, current.parentPath, current.kind, trimmed).then(() => {
          if (source.kind !== "keyboard") return;
          const latestFolder = useFileTreeStore.getState().folder;
          const createdExists = latestFolder
            ? findFileTreeNode(latestFolder.tree, targetPath) !== null
            : false;
          requestFocus({
            kind: "rows",
            candidates: createdExists ? [targetPath, current.parentPath] : [current.parentPath],
          });
        });
        return;
      }
      const node = current.node;
      const nextPath = joinPath(dirname(node.path), trimmed);
      void renameTreeItem(fileService, node, trimmed).then(() => {
        // 失焦提交（例如点到编辑器/其它控件）不抢走用户刚移到的焦点；
        // 键盘 Enter 确认后把焦点交还到新行并滚入视口。
        if (source.kind !== "keyboard") return;
        const latestFolder = useFileTreeStore.getState().folder;
        const renamedExists = latestFolder
          ? findFileTreeNode(latestFolder.tree, nextPath) !== null
          : false;
        requestFocus({
          kind: "rows",
          candidates: renamedExists ? [nextPath, node.path] : [node.path],
        });
      });
    },
    [
      createTreeItem,
      fileService,
      renameTreeItem,
      requestFocus,
      requestFocusAfterEditCancel,
      updateEditingState,
    ],
  );

  const cancelEdit = useCallback(() => {
    const current = editingRef.current;
    updateEditingState(null);
    if (current) {
      requestFocusAfterEditCancel(current);
    }
  }, [requestFocusAfterEditCancel, updateEditingState]);

  const activateTreeNode = useCallback(
    (node: MarkdownFileTreeNode) => {
      if (node.kind === "markdown") {
        onOpenFile(node.path);
        return;
      }
      if (node.kind === "asset") {
        onOpenAsset(node);
        return;
      }
      toggleFolderCollapsed(node.path);
      // 展开/折叠后让当前行保持完整可见（滚动容器位置可能被子树高度改变）。
      requestFocus({ kind: "rows", candidates: [node.path] });
    },
    [onOpenAsset, onOpenFile, requestFocus, toggleFolderCollapsed],
  );

  const handleRowKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>, node: MarkdownFileTreeNode) => {
      if (!folder || event.defaultPrevented) return;
      // 编辑框/菜单优先；树行自身聚焦由 FileTreeNodeView 的 target 守卫保证。
      if (editingRef.current || contextMenuOpenRef.current) return;

      const resolution = resolveFileTreeRowKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        isComposing: isComposingKeyboardEvent(event.nativeEvent),
        platform: getOperatingSystem(),
        isRenamable: node.path !== folder.rootPath,
      });
      if (!resolution) {
        if (isUnmodifiedEditingDefault(event.nativeEvent)) event.preventDefault();
        return;
      }

      if (resolution.preventDefault) {
        event.preventDefault();
      }
      if (resolution.ignoreRepeat && event.repeat) {
        return;
      }

      if (resolution.action === "escape") {
        // 窄窗抽屉沿用既有契约：树行上的 Escape 让抽屉关闭并由统一入口把焦点交还编辑器；
        // 宽窗/分栏下逐层退出先回正文，不触发其他 Escape 监听。
        if (isNarrowDrawer()) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        returnFocusToEditor();
        return;
      }

      event.stopPropagation();

      if (resolution.action === "move" && resolution.direction) {
        const navigation = resolveFileTreeNavigation(
          visibleRows,
          indexByPath,
          node.path,
          resolution.direction,
        );
        if (!navigation) return;
        if (navigation.kind === "focus") {
          moveFocusTo(navigation.path);
        } else if (navigation.kind === "expand") {
          setFolderCollapsed(navigation.path, false);
          requestFocus({ kind: "rows", candidates: [navigation.path] });
        } else {
          setFolderCollapsed(navigation.path, true);
          requestFocus({ kind: "rows", candidates: [navigation.path] });
        }
        return;
      }

      if (resolution.action === "rename") {
        if (node.path !== folder.rootPath) {
          startRename(node);
        }
        return;
      }

      if (resolution.action === "activate") {
        activateTreeNode(node);
      }
    },
    [
      activateTreeNode,
      folder,
      indexByPath,
      isNarrowDrawer,
      moveFocusTo,
      requestFocus,
      returnFocusToEditor,
      setFolderCollapsed,
      startRename,
      visibleRows,
    ],
  );

  const handleNewFileKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (
        event.defaultPrevented ||
        event.target !== event.currentTarget ||
        event.currentTarget.ownerDocument.activeElement !== event.currentTarget ||
        isComposingKeyboardEvent(event.nativeEvent) ||
        editingRef.current ||
        contextMenuOpenRef.current
      )
        return;
      if (event.repeat && (event.key === "Enter" || event.key === "Escape")) {
        event.preventDefault();
        return;
      }
      // Space retains the button's native activation; other editing defaults have no button action.
      if (event.key !== " " && isUnmodifiedEditingDefault(event.nativeEvent)) {
        event.preventDefault();
      }
      if (event.key !== "Escape") return;
      if (isNarrowDrawer()) return;
      event.preventDefault();
      event.stopPropagation();
      returnFocusToEditor();
    },
    [isNarrowDrawer, returnFocusToEditor],
  );

  const handleDeleteTreeItem = useCallback(
    (node: MarkdownFileTreeNode) => {
      const candidatesAfter = resolveFocusCandidatesAfterRemoval(visibleRows, node.path);
      return deleteTreeItem(fileService, node).then(() => {
        const latestFolder = useFileTreeStore.getState().folder;
        const stillExists = latestFolder
          ? findFileTreeNode(latestFolder.tree, node.path) !== null
          : false;
        requestFocus({
          kind: "rows",
          candidates: stillExists ? [node.path] : [...candidatesAfter],
        });
      });
    },
    [deleteTreeItem, fileService, requestFocus, visibleRows],
  );

  const { contextMenu, openContextMenu, closeContextMenu, runContextMenuActionWithErrorHandling } =
    useFileTreeContextMenu({
      folder,
      styleLearning,
      getTabbablePath,
      registerFocus,
      requestFocus,
      startCreate,
      startRename,
      onDeleteTreeItem: handleDeleteTreeItem,
      showFileActionError,
      contextMenuOpenRef,
    });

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
            onClose={closeContextMenu}
            onRunAction={runContextMenuActionWithErrorHandling}
            styleLearning={styleLearning.itemFor(contextMenu.node)}
          />
        ) : null}
      </div>
    );
  }

  const platform = getOperatingSystem();
  const keyboardHint = t(
    platform === "mac" ? "fileTree.keyboardHintMac" : "fileTree.keyboardHintOther",
  );
  const newFileLabel = t("fileTree.newFileInRoot", { name: folder.rootName });

  return (
    <div
      ref={containerRef}
      data-file-tree-root={folder.rootPath}
      data-drop-target={isRootDropTarget ? "active" : undefined}
      className={cx(
        "file-tree-scrollbar relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-transparent pb-14 pt-1",
        dragRejection ? "cursor-not-allowed" : undefined,
      )}
      onContextMenu={(event) => openContextMenu(event, null)}
      onPointerDown={beginDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={cancelDrag}
    >
      <div className="relative">
        {/* ＋ 是独立原生按钮：DOM 顺序位于整个树行集合之前（Tab: 前一控件 → ＋ → 当前树行），
            视觉通过绝对定位留在根行右端，随根行一起滚动。 */}
        <button
          ref={newFileButtonRef}
          type="button"
          data-testid="file-tree-new-file"
          data-file-tree-new-file=""
          aria-label={newFileLabel}
          title={newFileLabel}
          className="absolute right-1.5 top-[2px] z-[2] grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-subtle)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
          onClick={(event) => {
            event.stopPropagation();
            startCreate(folder.rootPath, "markdown", undefined, "root-new-file");
          }}
          onKeyDown={handleNewFileKeyDown}
        >
          <PlusIcon className="size-[13px] stroke-[1.7]" aria-hidden="true" />
        </button>
        <p id={treeHintId} data-file-tree-keyboard-hint="" className="sr-only">
          {keyboardHint}
        </p>
        <div
          role="tree"
          aria-label={t("sidebar.fileTreeAria")}
          aria-describedby={treeHintId}
          data-file-tree-keyboard-root=""
        >
          <FileTreeNodeView
            node={folder.tree}
            activeFilePath={activeFilePath}
            collapsedPaths={collapsedPaths}
            editing={editing}
            dragState={dragState}
            reserveRootActionSpace
            onToggleCollapsed={toggleCollapsed}
            onOpenFile={guardedOpenFile}
            onOpenAsset={guardedOpenAsset}
            onOpenContextMenu={openContextMenu}
            onCommitEdit={commitEdit}
            onCancelEdit={cancelEdit}
            registerRow={registerRow}
            onRowFocus={registerFocus}
            onRowKeyDown={handleRowKeyDown}
          />
        </div>
      </div>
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
          onClose={closeContextMenu}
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
