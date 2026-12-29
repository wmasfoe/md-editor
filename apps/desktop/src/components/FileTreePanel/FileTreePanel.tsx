import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderIcon, PlusIcon } from "@heroicons/react/24/outline";
import { useTranslation } from "@md-editor/i18n";
import { formatKeymapParts, OPEN_FOLDER_SHORTCUT, useEditorUiActions } from "@md-editor/app-ui";
import {
  createDefaultCollapsedDirectoryPaths,
  dirname,
  readCollapsedPaths,
  writeCollapsedPaths,
  isSameOrChildPath,
  type MarkdownFileTreeNode,
  type RuntimeFileService,
} from "@md-editor/file-system";
import { findFirstMarkdownPath } from "../../app/files/file-tree-mutations";
import { useDocumentSnapshot } from "../../app/document-store";
import { cx } from "../../lib/cx";
import { getOperatingSystem, isComposingKeyboardEvent } from "../../lib/keyboard";
import { NARROW_SIDEBAR_MEDIA_QUERY } from "../AppSidebar/use-narrow-sidebar-drawer";
import { useConfirmationStore } from "../../app/stores/confirmation-store";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { useFileActionStore } from "../../app/stores/file-action-store";
import {
  getCurrentFileTreeMember,
  getFileTreeWorkspace,
  isCurrentFileTreeWorkspace,
  useFileTreeStore,
} from "../../app/stores/file-tree-store";
import type { RevealTreeMember } from "../../app/files/file-tree-reveal";
import type { PendingTreeReveal } from "../AppSidebar/use-sidebar-tree-reveal";
import type { FileTreeWorkspace } from "../../app/files/file-tree-action-results";
import { captureSidebarFocusOwner } from "../AppSidebar/sidebar-focus-ownership";
import type { TreeItemKind } from "../../types";
import { FileTreeNodeView } from "./FileTreeNodeView";
import { SearchResultRow } from "./SearchResultRow";
import { useFileTreeStyleLearning } from "../../app/ai/style-learning/use-file-tree-style-learning";
import type { InlineInputCommitSource } from "./InlineInput";
import type { EditingState } from "./types";
import { canExpandFileTreeNode, normalizeSearchQuery, collectSearchResults } from "./utils";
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
  type FileTreeFocusLease,
} from "./use-file-tree-focus";
import type { OpenFileTreeContextMenu } from "./use-file-tree-context-menu";
import { useFileTreeRevealHandoff } from "./use-file-tree-reveal-handoff";
import { useFileTreeDrag } from "./useFileTreeDrag";
import "./FileTreePanel.css";

export interface FileTreePanelProps {
  readonly fileService: RuntimeFileService;
  readonly searchQuery?: string;
  readonly searchInputRef: React.RefObject<HTMLInputElement | null>;
  readonly focusMemory: React.RefObject<FileTreeFocusMemory | null>;
  readonly showContextMenu: OpenFileTreeContextMenu;
  readonly contextMenuOpenRef: React.RefObject<boolean>;
  readonly revealTreeMember: RevealTreeMember;
  readonly pendingTreeReveal: PendingTreeReveal | null;
}

export function FileTreePanel({
  fileService,
  searchQuery = "",
  searchInputRef,
  focusMemory,
  showContextMenu,
  contextMenuOpenRef,
  revealTreeMember,
  pendingTreeReveal,
}: FileTreePanelProps) {
  const { t } = useTranslation();
  const { getRendererPorts } = useEditorUiActions();
  const { folder, workspaceSession, createTreeItem, renameTreeItem, moveTreeItem, deleteTreeItem } =
    useFileTreeStore();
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
  const editStartLease = useRef<FileTreeFocusLease | null>(null);
  const submittingEditRef = useRef<{
    edit: EditingState;
    releaseFocus: () => void;
  } | null>(null);
  const removalFocus = useRef<FileTreeFocusLease | null>(null);
  const searchResultsRef = useRef<HTMLDivElement>(null);
  const pendingSearchRemoval = useRef<{
    results: HTMLDivElement;
    candidates: readonly string[];
    fallbackToQuery: boolean;
    lease: FileTreeFocusLease;
  } | null>(null);
  const [searchFocusVersion, setSearchFocusVersion] = useState(0);
  const viewLifetime = useRef({});
  useLayoutEffect(
    () => () => {
      viewLifetime.current = {};
      submittingEditRef.current?.releaseFocus();
      removalFocus.current?.release();
      pendingSearchRemoval.current?.lease.release();
      pendingSearchRemoval.current = null;
    },
    [searchQuery],
  );
  const collapsedPathsRootRef = useRef<string | null>(null);
  const normalizedSearchQuery = normalizeSearchQuery(searchQuery);
  const searchResults = useMemo(
    () =>
      folder && normalizedSearchQuery
        ? collectSearchResults(folder.tree, normalizedSearchQuery)
        : [],
    [folder, normalizedSearchQuery],
  );

  const visibleRows = useMemo(
    () => (folder ? collectVisibleFileTreeRows(folder.tree, collapsedPaths) : []),
    [collapsedPaths, folder],
  );
  const indexByPath = useMemo(() => indexVisibleFileTreeRows(visibleRows), [visibleRows]);

  const updateEditingState = useCallback(
    (next: EditingState | null, lease: FileTreeFocusLease | null = null) => {
      if (submittingEditRef.current?.edit !== next) {
        submittingEditRef.current?.releaseFocus();
        submittingEditRef.current = null;
      }
      editStartLease.current?.release();
      editStartLease.current = lease;
      editingRef.current = next;
      setEditing(next);
    },
    [],
  );

  const {
    containerRef,
    newFileButtonRef,
    registerRow,
    registerFocus,
    moveFocusTo,
    focusFirstAvailableRow,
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
    removalFocus,
  });

  useFileTreeRevealHandoff({
    pending: pendingTreeReveal,
    folder,
    treeReady:
      !normalizedSearchQuery && !!folder && collapsedPathsRootRef.current === folder.rootPath,
    collapsedPaths,
    indexByPath,
    setCollapsedPaths,
    requestFocus,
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

  useLayoutEffect(() => {
    const current = editingRef.current;
    if (!current) return;
    if (
      normalizedSearchQuery ||
      !isCurrentFileTreeWorkspace(current.workspace) ||
      (submittingEditRef.current?.edit !== current && !hasEditMember(current))
    )
      updateEditingState(null);
  }, [folder, normalizedSearchQuery, updateEditingState, workspaceSession]);

  useLayoutEffect(() => {
    if (!editing) return;
    const container = containerRef.current;
    const input = container?.querySelector<HTMLElement>("[data-file-tree-inline-input]");
    const start = editStartLease.current;
    editStartLease.current = null;
    start?.release();
    if (!container || !input || input !== document.activeElement) {
      if (start && editingRef.current === editing) updateEditingState(null);
      return;
    }
    ensureFileTreeElementVisible(container, input);
    const lease = captureSidebarFocusOwner(input);
    const frame = window.requestAnimationFrame(() => {
      if (
        lease.ownsFocus() &&
        input === document.activeElement &&
        editingRef.current === editing &&
        isCurrentFileTreeWorkspace(editing.workspace)
      ) {
        ensureFileTreeElementVisible(container, input);
      }
      lease.release();
    });
    return () => {
      lease.release();
      window.cancelAnimationFrame(frame);
    };
  }, [containerRef, editing, updateEditingState]);

  const canFocusEdit = useCallback(
    (current: EditingState) =>
      editingRef.current === current && editStartLease.current?.ownsFocus() === true,
    [],
  );
  useLayoutEffect(() => () => editStartLease.current?.release(), []);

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

  const captureTreeFocus = useCallback(
    (
      workspace: FileTreeWorkspace,
      origin?: Element | null,
      allowTarget?: (target: Node) => boolean,
    ): FileTreeFocusLease => {
      const view = viewLifetime.current;
      const lease = captureSidebarFocusOwner(origin, allowTarget);
      return {
        ...lease,
        ownsFocus: () =>
          viewLifetime.current === view &&
          isCurrentFileTreeWorkspace(workspace) &&
          lease.ownsFocus(),
      };
    },
    [],
  );

  const startCreate = useCallback(
    (
      parentPath: string,
      kind: TreeItemKind,
      defaultName?: string,
      origin?: "root-new-file",
      workspace = getFileTreeWorkspace(),
    ) => {
      if (
        normalizedSearchQuery ||
        getCurrentFileTreeMember(workspace, parentPath)?.kind !== "directory"
      )
        return;
      expandFolder(parentPath);
      updateEditingState(
        {
          mode: "create",
          workspace,
          parentPath,
          kind,
          defaultName: defaultName ?? (kind === "markdown" ? "untitled.md" : "untitled"),
          origin,
        },
        captureTreeFocus(workspace),
      );
    },
    [captureTreeFocus, expandFolder, normalizedSearchQuery, updateEditingState],
  );

  const startRename = useCallback(
    (node: MarkdownFileTreeNode, workspace = getFileTreeWorkspace()) => {
      const member = getCurrentFileTreeMember(workspace, node.path);
      if (
        !containerRef.current ||
        !member ||
        member.kind !== node.kind ||
        member.path === workspace.rootPath
      )
        return;
      updateEditingState({ mode: "rename", node: member, workspace }, captureTreeFocus(workspace));
    },
    [captureTreeFocus, containerRef, updateEditingState],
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
    (current: EditingState, lease: FileTreeFocusLease) => {
      if (current.mode === "rename") {
        requestFocus({ kind: "rows", candidates: [current.node.path], lease });
      } else if (current.origin === "root-new-file") {
        requestFocus({ kind: "new-file-button", lease });
      } else {
        requestFocus({ kind: "rows", candidates: [current.parentPath], lease });
      }
    },
    [requestFocus],
  );

  const commitEdit = useCallback(
    async (current: EditingState, rawName: string, source: InlineInputCommitSource) => {
      if (editingRef.current !== current) return;
      if (!hasEditMember(current)) {
        updateEditingState(null);
        return;
      }
      const { input } = source;
      const view = viewLifetime.current;
      let keyboardLease =
        source.kind === "keyboard" ? captureTreeFocus(current.workspace, input) : null;
      const trimmed = rawName.trim();
      if (!trimmed) {
        updateEditingState(null);
        if (keyboardLease) requestFocusAfterEditCancel(current, keyboardLease);
        return;
      }
      const returnFocus = { lease: null as FileTreeFocusLease | null };
      const trackReturn = () => {
        if (!input.readOnly || editingRef.current !== current) return;
        returnFocus.lease?.release();
        returnFocus.lease = captureTreeFocus(
          current.workspace,
          input,
          (target) => target === input,
        );
      };
      const submission = {
        edit: current,
        releaseFocus: () => {
          input.removeEventListener("focus", trackReturn);
          keyboardLease?.release();
          returnFocus.lease?.release();
        },
      };
      submittingEditRef.current = submission;
      input.addEventListener("focus", trackReturn);
      try {
        const result =
          current.mode === "create"
            ? await createTreeItem(
                fileService,
                current.parentPath,
                current.kind,
                trimmed,
                current.workspace,
              )
            : await renameTreeItem(fileService, current.node, trimmed, current.workspace);
        if (submittingEditRef.current !== submission || viewLifetime.current !== view) return;
        if (result.kind === "failed" || result.kind === "busy") return;
        if (result.workspaceSession === current.workspace.workspaceSession) {
          if (keyboardLease?.ownsFocus()) {
            if (result.kind === "applied") {
              requestFocus({
                kind: "rows",
                candidates: [result.affectedPath],
                exact: true,
                lease: keyboardLease,
              });
              keyboardLease = null;
            } else if (result.kind === "unchanged" || result.kind === "cancelled") {
              requestFocusAfterEditCancel(current, keyboardLease);
              keyboardLease = null;
            }
          } else if (
            result.kind === "applied" &&
            returnFocus.lease?.ownsFocus() &&
            // A rename may already have replaced its row. Create still owns its input
            // until this receipt closes the edit, so verify its actual focus here.
            (current.mode === "rename" || input.ownerDocument.activeElement === input)
          ) {
            requestFocus({ kind: "tab-stop", lease: returnFocus.lease });
            returnFocus.lease = null;
          }
        }
        updateEditingState(null);
      } catch (error) {
        if (
          submittingEditRef.current === submission &&
          viewLifetime.current === view &&
          isCurrentFileTreeWorkspace(current.workspace)
        )
          showFileActionError(error);
      } finally {
        submission.releaseFocus();
        if (submittingEditRef.current === submission) submittingEditRef.current = null;
      }
    },
    [
      captureTreeFocus,
      createTreeItem,
      fileService,
      renameTreeItem,
      requestFocus,
      requestFocusAfterEditCancel,
      showFileActionError,
      updateEditingState,
    ],
  );

  const cancelEdit = useCallback(
    (current: EditingState) => {
      if (editingRef.current !== current) return;
      updateEditingState(null);
      if (hasEditMember(current))
        requestFocusAfterEditCancel(current, captureTreeFocus(current.workspace));
    },
    [captureTreeFocus, requestFocusAfterEditCancel, updateEditingState],
  );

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
      if (!canExpandFileTreeNode(node)) return;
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
      if (contextMenuOpenRef.current) return;

      const resolution = resolveFileTreeRowKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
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
          const focused = moveFocusTo(navigation.path);
          if (
            focused &&
            resolution.direction === "first" &&
            navigation.path === folder.rootPath &&
            containerRef.current
          ) {
            // Home restores the root's full top padding, even if the row is already visible.
            containerRef.current.scrollTop = 0;
          }
        } else {
          setFolderCollapsed(navigation.path, navigation.kind === "collapse");
          requestFocus({ kind: "rows", candidates: [navigation.path] });
        }
        return;
      }

      if (resolution.action === "rename") {
        startRename(node);
        return;
      }

      if (resolution.action === "activate") {
        activateTreeNode(node);
      }
    },
    [
      activateTreeNode,
      containerRef,
      folder,
      indexByPath,
      isNarrowDrawer,
      moveFocusTo,
      requestFocus,
      returnFocusToEditor,
      setFolderCollapsed,
      startRename,
      visibleRows,
      contextMenuOpenRef,
    ],
  );

  const handleNewFileKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (
        event.defaultPrevented ||
        event.target !== event.currentTarget ||
        event.currentTarget.ownerDocument.activeElement !== event.currentTarget ||
        isComposingKeyboardEvent(event.nativeEvent) ||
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
    [contextMenuOpenRef, isNarrowDrawer, returnFocusToEditor],
  );

  const focusSearchResult = useCallback(
    (candidates: readonly string[], fallbackToQuery: boolean) => {
      const buttons = getSearchResultButtons(searchResultsRef.current);
      const next = candidates.map((path) => buttons.get(path)).find(Boolean);
      if (next) next.focus();
      else if (fallbackToQuery) searchInputRef.current?.focus({ preventScroll: true });
    },
    [searchInputRef],
  );

  useLayoutEffect(() => {
    const pending = pendingSearchRemoval.current;
    if (!pending) return;
    pendingSearchRemoval.current = null;
    try {
      if (searchResultsRef.current === pending.results && pending.lease.ownsFocus()) {
        focusSearchResult(pending.candidates, pending.fallbackToQuery);
      }
    } finally {
      pending.lease.release();
    }
  }, [focusSearchResult, searchFocusVersion]);

  const handleDeleteTreeItem = useCallback(
    async (node: MarkdownFileTreeNode, workspace = getFileTreeWorkspace()) => {
      const results = searchResultsRef.current;
      const origin = document.activeElement;
      const searchButtons = results ? getSearchResultButtons(results) : null;
      if (searchButtons && searchButtons.get(node.path) !== origin) return;
      const candidatesAfter = searchButtons
        ? searchFocusCandidates([...searchButtons.keys()], node.path, false)
        : resolveFocusCandidatesAfterRemoval(visibleRows, node.path);
      let confirmation: ReturnType<typeof useConfirmationStore.getState>["confirmation"] = null;
      let dialog: Element | null = null;
      const lease = captureTreeFocus(workspace, origin, (target) => {
        if (target === origin) return true;
        const candidate =
          target instanceof Element ? target.closest('[role="dialog"][aria-modal="true"]') : null;
        if (!candidate) return false;
        if (
          !dialog &&
          confirmation &&
          useConfirmationStore.getState().confirmation === confirmation
        ) {
          dialog = candidate;
        }
        return dialog === candidate;
      });
      let handedOff = false;
      try {
        const before = useConfirmationStore.getState().confirmation;
        const result = deleteTreeItem(fileService, node, workspace);
        confirmation = useConfirmationStore.getState().confirmation;
        if (confirmation && confirmation !== before) removalFocus.current = lease;
        const { kind, workspaceSession: resultSession } = await result;
        if (
          resultSession !== workspace.workspaceSession ||
          (kind !== "applied" && kind !== "cancelled" && kind !== "failed") ||
          !lease.ownsFocus()
        )
          return;
        const candidates = kind === "applied" ? candidatesAfter : [node.path];
        if (results && results === searchResultsRef.current) {
          // Select the target from the committed results after the deleted row detaches.
          pendingSearchRemoval.current?.lease.release();
          pendingSearchRemoval.current = {
            results,
            candidates,
            fallbackToQuery: kind === "applied",
            lease,
          };
          setSearchFocusVersion((version) => version + 1);
          handedOff = true;
        } else if (!results && containerRef.current) {
          requestFocus({ kind: "rows", candidates, lease });
          handedOff = true;
        }
      } finally {
        if (removalFocus.current === lease) removalFocus.current = null;
        if (!handedOff) lease.release();
      }
    },
    [captureTreeFocus, containerRef, deleteTreeItem, fileService, requestFocus, visibleRows],
  );

  const restoreMenuSourceFocus = useCallback(
    (path: string | undefined) => {
      if (!normalizedSearchQuery) {
        const candidates: string[] = [];
        for (let candidate = path; candidate;) {
          candidates.push(candidate);
          const parent = dirname(candidate);
          if (parent === candidate) break;
          candidate = parent;
        }
        focusFirstAvailableRow(candidates);
        return;
      }

      focusSearchResult(
        searchFocusCandidates(
          searchResults.map((node) => node.path),
          path,
          true,
        ),
        true,
      );
    },
    [focusFirstAvailableRow, focusSearchResult, normalizedSearchQuery, searchResults],
  );

  const openContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>, node: MarkdownFileTreeNode | null) => {
      const trigger = node
        ? event.currentTarget
        : containerRef.current?.querySelector<HTMLElement>('[data-file-tree-item][tabindex="0"]');
      if (!trigger) return;
      const view = viewLifetime.current;
      const workspace = getFileTreeWorkspace();
      const renameInTree =
        normalizedSearchQuery && node
          ? async () => {
              const outcome = await revealTreeMember({
                workspaceSession: workspace.workspaceSession,
                path: node.path,
              });
              if (outcome === "missing" && isCurrentFileTreeWorkspace(workspace)) {
                showFileActionError(new Error(t("fileTree.errors.revealMissing")));
                return;
              }
              if (
                outcome === "revealed" &&
                document.activeElement?.getAttribute("data-file-tree-item") === node.path
              ) {
                startRename(node, workspace);
              }
            }
          : undefined;
      showContextMenu(event, {
        workspaceSession: workspace.workspaceSession,
        sourcePath: node?.path ?? null,
        trigger,
        isCurrent: () => viewLifetime.current === view,
        onRestoreFocus: () => restoreMenuSourceFocus(node?.path ?? trigger.dataset.fileTreeItem),
        onRequestCreate: normalizedSearchQuery
          ? undefined
          : (parentPath, kind, defaultName, owner) =>
              startCreate(parentPath, kind, defaultName, undefined, owner),
        onRequestRename: node ? (renameInTree ?? (() => startRename(node, workspace))) : undefined,
        renameLabel: renameInTree ? t("fileTree.contextMenu.renameInTree") : undefined,
        onRequestDelete: handleDeleteTreeItem,
        styleLearning,
      });
    },
    [
      containerRef,
      handleDeleteTreeItem,
      normalizedSearchQuery,
      restoreMenuSourceFocus,
      revealTreeMember,
      showContextMenu,
      showFileActionError,
      t,
      startCreate,
      startRename,
      styleLearning,
    ],
  );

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
        ref={searchResultsRef}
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
        "file-tree-scrollbar relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-transparent pb-14 pt-[9px]",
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
          className="absolute end-2.5 top-0.5 z-[2] grid size-7 shrink-0 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-subtle)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none"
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
            isWorkspaceRoot
            onToggleCollapsed={toggleCollapsed}
            onOpenFile={guardedOpenFile}
            onOpenAsset={guardedOpenAsset}
            onOpenContextMenu={openContextMenu}
            onCommitEdit={commitEdit}
            onCancelEdit={cancelEdit}
            canFocusEdit={canFocusEdit}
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
    </div>
  );
}

function getSearchResultButtons(results: HTMLDivElement | null) {
  return new Map(
    Array.from(
      results?.querySelectorAll<HTMLButtonElement>("button[title]") ?? [],
      (button) => [button.title, button] as const,
    ),
  );
}

function searchFocusCandidates(
  paths: readonly string[],
  sourcePath: string | undefined,
  includeSource: boolean,
): readonly string[] {
  const index = paths.findIndex((path) => path === sourcePath);
  if (index < 0) return [];
  return [...paths.slice(includeSource ? index : index + 1), ...paths.slice(0, index).toReversed()];
}

function hasEditMember(editing: EditingState): boolean {
  const path = editing.mode === "create" ? editing.parentPath : editing.node.path;
  const kind = editing.mode === "create" ? "directory" : editing.node.kind;
  return getCurrentFileTreeMember(editing.workspace, path)?.kind === kind;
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
