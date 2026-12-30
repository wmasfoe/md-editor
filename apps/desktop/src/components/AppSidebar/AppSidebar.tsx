import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  ArrowLeftIcon,
  Bars3BottomLeftIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
} from "@heroicons/react/24/outline";
import type { RuntimeFileService } from "@md-editor/file-system";
import {
  DocumentBar,
  OutlinePanel,
  formatKeymapParts,
  useEditorUiActions,
  useEditorUiState,
} from "@md-editor/app-ui";
import { useTranslation } from "@md-editor/i18n";
import { FileTreePanel } from "../FileTreePanel";
import { FileTreeContextMenu } from "../FileTreePanel/FileTreeContextMenu";
import { useFileTreeContextMenu } from "../FileTreePanel/use-file-tree-context-menu";
import { useSidebarTreeReveal } from "./use-sidebar-tree-reveal";
import type { FileTreeFocusMemory } from "../FileTreePanel/use-file-tree-focus";
import { startTitleBarDrag } from "../../app/AppWindowChrome";
import { MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS } from "../../app/window-chrome-metrics";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { useDocumentSnapshot } from "../../app/document-store";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import {
  getCurrentFileTreeMember,
  getFileTreeWorkspace,
  renameResultItem,
  useFileTreeStore,
} from "../../app/stores/file-tree-store";
import { useToastStore } from "../../app/stores/toast-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../app/stores/sidebar-motion-store";
import { setSidebarVisible } from "../../app/controller/sidebar-visibility";
import { cx } from "../../lib/cx";
import { isComposingKeyboardEvent } from "../../lib/keyboard";
import { protectButtonEditing } from "../../lib/protect-button-editing";
import {
  WorkspaceSearchResults,
  type WorkspaceSearchRenameHandle,
} from "../WorkspaceSearch/WorkspaceSearchResults";
import { useWorkspaceSearch } from "../WorkspaceSearch/use-workspace-search";
import { collectSearchResults } from "../FileTreePanel/utils";
import { searchRelativePath, shortestSearchPaths } from "../WorkspaceSearch/search-display-path";
import { canHandOffSidebarFocus, SIDEBAR_FOCUS_VACATES_ATTRS } from "./sidebar-focus";
import { captureSidebarFocusOwner } from "./sidebar-focus-ownership";

export interface AppSidebarProps {
  readonly fileService: RuntimeFileService;
  readonly sidebarWidth: number;
  readonly shouldShowOverlayTitleBar: boolean;
  readonly findShortcut?: string;
  /** 拖拽宽度进入折叠阈值（<140px）时为 true，触发轻淡左移预提示 */
  readonly isPendingCollapse?: boolean;
}

const sidebarIconButtonBaseClassName =
  "grid size-7 shrink-0 place-items-center rounded-lg border-0 transition-[background-color,color,transform] duration-120 ease-out active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] motion-reduce:transition-none [&_svg]:size-[15px] [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]";

const sidebarIconButtonInactiveClassName =
  "bg-transparent text-[var(--theme-muted)] hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)]";

const sidebarIconButtonActiveClassName =
  "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)] hover:bg-[var(--theme-primary-soft)] hover:text-[var(--theme-primary)]";

const sidebarSearchButtonActiveClassName =
  "bg-[var(--theme-control-active)] text-[var(--theme-title)] hover:bg-[var(--theme-control-active)] hover:text-[var(--theme-title)]";

/**
 * 桌面端主界面通顶侧边栏组件。
 *
 * 职责：
 * 1. 展现移动端遮罩 Backdrop 与桌面端分栏 Aside 布局（右缘 1px 发丝分隔用独立覆盖层实现，无厚重边框）；
 * 2. 单行 40px 顶栏（与主顶栏同步）：左侧预留 macOS 交通灯安全区与可拖拽空白，右侧稳定保留「文件 / 大纲」与「搜索」无边框原生图标按钮；
 * 3. 实时文件检索输入栏与匹配数量统计（搜索状态完全内聚在侧栏内部，避免输入影响主工作区）；
 * 4. 列表区零横向滚动条 + 底部独立渐隐遮罩 + 底部对称悬浮双无边框图标按钮（DocumentBar dock）。
 */
export function AppSidebar({
  fileService,
  sidebarWidth,
  shouldShowOverlayTitleBar,
  findShortcut,
  isPendingCollapse = false,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const snapshot = useDocumentSnapshot();
  const { hasActiveDocument, openedAsset } = useDocumentUiStore();
  const { isSidebarVisible, sidebarMode, setSidebarMode } = useSidebarStore();
  // 动画进行中：aside 还挂在屏幕上（正在滑出 / 滑入）但不参与交互，等动画真正结束才解禁。
  const isPanelAnimating = useSidebarMotionStore((state) => state.active);
  const { outline, activeOutlineId } = useEditorUiState();
  const { jumpToTocItem } = useEditorUiActions();
  const { dispatchCommand, workspaceNavigation } = useDesktopEditorActions();

  const [isFileSearchOpen, setIsFileSearchOpen] = useState(false);
  const search = useWorkspaceSearch(isFileSearchOpen && sidebarMode === "files");
  const { query: searchQuery, setQuery: setSearchQuery } = search;
  const searchRequest = useWorkspaceSearchUiStore((state) => state.requestId);
  const handledSearchRequest = useRef(searchRequest);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const renameRef = useRef<WorkspaceSearchRenameHandle>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const returnFocused = useRef(false);
  const openFolderButtonRef = useRef<HTMLButtonElement>(null);
  const showFileSearch = sidebarMode === "files" && isFileSearchOpen;
  const showSearchRef = useRef(showFileSearch);
  showSearchRef.current = showFileSearch;
  const showTreeForReveal = useCallback(() => {
    const restoreSearch = isFileSearchOpen;
    setSidebarMode("files");
    if (!isSidebarVisible) setSidebarVisible(true, "file-tree");
    setIsFileSearchOpen(false);
    return () => setIsFileSearchOpen(restoreSearch);
  }, [isFileSearchOpen, isSidebarVisible, setSidebarMode]);
  const { revealTreeMember, pendingTreeReveal } = useSidebarTreeReveal(showTreeForReveal);
  useEffect(
    () =>
      workspaceNavigation.bindRevealTreeMember(
        revealTreeMember,
        t("sidebar.workspaceRevealInTree"),
        (isCurrent) => {
          const lease = captureSidebarFocusOwner();
          const lifetime = new AbortController();
          let userTookOver = false;
          const cancel = (event: Event) => {
            if (event.isTrusted) userTookOver = true;
          };
          for (const type of ["keydown", "wheel", "touchstart", "compositionstart"])
            window.addEventListener(type, cancel, { capture: true, signal: lifetime.signal });
          requestAnimationFrame(() => {
            try {
              const input = searchInputRef.current;
              if (
                !userTookOver &&
                isCurrent() &&
                lease.ownsFocus() &&
                showSearchRef.current &&
                input?.isConnected
              )
                input.focus();
            } finally {
              lifetime.abort();
              lease.release();
            }
          });
        },
      ),
    [revealTreeMember, t, workspaceNavigation.bindRevealTreeMember],
  );
  const fileTreeFocusMemory = useRef<FileTreeFocusMemory | null>(null);
  const {
    contextMenu,
    contextMenuOpenRef,
    openContextMenu,
    closeContextMenu,
    runContextMenuAction,
    bindContextMenuFocus,
    dismissContextMenu,
    isContextMenuCurrent,
  } = useFileTreeContextMenu();
  useLayoutEffect(() => {
    if (!isSidebarVisible || sidebarMode !== "files") closeContextMenu();
  }, [closeContextMenu, isSidebarVisible, sidebarMode]);

  // 由把手展开时把焦点交给「文件」按钮（§3.5）：把手随后卸载，焦点必须落在侧栏内的
  // 可聚焦元素上，不能掉回 body。窄窗从编辑区打开时，主区会变为 inert，也需要交接。
  const filesButtonRef = useRef<HTMLButtonElement>(null);
  const revealFocusRequest = useSidebarChromeStore((state) => state.revealFocusRequest);
  const revealKeyboardFocus = useSidebarChromeStore((state) => state.revealKeyboardFocus);
  const handledRevealFocus = useRef(revealFocusRequest);
  useEffect(() => {
    if (!isSidebarVisible) {
      handledRevealFocus.current = revealFocusRequest;
      return;
    }
    if (revealFocusRequest === handledRevealFocus.current) return;
    // 展开动画期间 aside 是 inert 的，`focus()` 会被浏览器直接吞掉：
    // 等动画真正结束（inert 解除）再把焦点交给「文件」按钮。
    if (isPanelAnimating) {
      return;
    }
    handledRevealFocus.current = revealFocusRequest;
    // aside 的 inert 已在本帧解除，下一帧才拿得到可聚焦的按钮。
    const requestId = useSidebarMotionStore.getState().request?.id;
    const frame = window.requestAnimationFrame(() => {
      const target = filesButtonRef.current;
      const motion = useSidebarMotionStore.getState();
      if (
        !target ||
        !useSidebarStore.getState().isSidebarVisible ||
        motion.active ||
        motion.request?.id !== requestId ||
        !canHandOffSidebarFocus()
      )
        return;
      if (revealKeyboardFocus) target.setAttribute("data-keyboard-handoff", "");
      target.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isSidebarVisible, revealFocusRequest, revealKeyboardFocus, isPanelAnimating]);

  const folder = useFileTreeStore((state) => state.folder);
  const rootPath = folder?.rootPath ?? null;
  const hasFolder = folder !== null;
  useEffect(() => {
    if (handledSearchRequest.current === searchRequest) return;
    handledSearchRequest.current = searchRequest;
    const seed = useWorkspaceSearchUiStore.getState().seed;
    if (seed !== null && seed !== searchQuery) setSearchQuery(seed);
    setIsFileSearchOpen(true);
  }, [searchRequest, searchQuery, setSearchQuery]);
  useEffect(() => {
    if (!showFileSearch || !isSidebarVisible || isPanelAnimating) return;
    const frame = requestAnimationFrame(() => {
      const target = hasFolder ? searchInputRef.current : openFolderButtonRef.current;
      target?.focus();
      if (target === searchInputRef.current && searchRequest > 0) searchInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [rootPath, hasFolder, isPanelAnimating, isSidebarVisible, showFileSearch, searchRequest]);
  const closeSearch = () => {
    useWorkspaceSearchUiStore.getState().invalidateInput();
    workspaceNavigation.clear();
    search.setQuery("");
    setIsFileSearchOpen(false);
    requestAnimationFrame(() => searchButtonRef.current?.focus());
  };
  const origin = workspaceNavigation.origin;
  const originPath = origin?.sourcePath ?? origin?.filePath ?? null;
  const relativeOrigin =
    originPath && folder ? searchRelativePath(folder.rootPath, originPath) : null;
  const originNames = folder
    ? collectSearchResults(folder.tree, "").map((node) =>
        searchRelativePath(folder.rootPath, node.path),
      )
    : [];
  const originName = relativeOrigin
    ? (shortestSearchPaths([...originNames, relativeOrigin]).get(relativeOrigin) ?? relativeOrigin)
    : t("sidebar.workspaceUntitled");
  useLayoutEffect(() => {
    if (!origin && returnFocused.current && document.activeElement === document.body) {
      searchInputRef.current?.focus();
      returnFocused.current = false;
    }
  }, [origin]);
  const returnLabel = origin?.viewport
    ? t("sidebar.workspaceReturnLine", { name: originName, line: origin.viewport.line })
    : t("sidebar.workspaceReturnFile", { name: originName });
  const pendingCollapse = isSidebarVisible && isPendingCollapse;

  return (
    <>
      {/* 移动端/小屏幕 (<960px) 展开抽屉时的半透明遮罩背景。
          遮罩点击 = 关掉抽屉，它自己随之消失：焦点必须有人接（否则掉回 body），
          所以打上 `data-sidebar-focus-vacates`（见 `sidebar-focus.ts`）。 */}
      {isSidebarVisible ? (
        <button
          type="button"
          {...SIDEBAR_FOCUS_VACATES_ATTRS}
          className="fixed inset-0 z-[29] hidden border-0 bg-[rgba(20,27,35,0.12)] max-[960px]:block"
          aria-label={t("sidebar.closeSidebar")}
          onClick={() => setSidebarVisible(false, "drawer")}
        />
      ) : null}

      <aside
        data-sidebar-surface
        data-sidebar-width={sidebarWidth}
        data-panel-motion={isPanelAnimating ? "animating" : "idle"}
        data-pending-collapse={pendingCollapse ? "true" : undefined}
        className={cx(
          // 宽度 / flex-basis **不再做过渡**（§4.3 红线：布局属性不做动画）：折叠与展开的整段
          // 运动由 `sidebarPanelMotion` 用 transform 编排，DOM 这里只负责两个静态终态。
          "relative flex min-h-0 w-0 min-w-0 flex-[0_0_0] select-none flex-col overflow-hidden bg-[var(--theme-chrome)] text-[var(--theme-control-text)] transition-none max-[960px]:fixed max-[960px]:inset-y-0 max-[960px]:left-0 max-[960px]:z-30 max-[960px]:shadow-[var(--theme-shadow)]",
          isPanelAnimating && "pointer-events-none",
          isSidebarVisible &&
            "w-[var(--app-sidebar-width,272px)] min-w-[220px] max-w-[420px] flex-[0_0_var(--app-sidebar-width,272px)] max-[960px]:w-[min(var(--app-sidebar-width,272px),calc(100vw_-_64px))] max-[960px]:min-w-[min(220px,calc(100vw_-_64px))] max-[960px]:max-w-[calc(100vw_-_64px)] max-[960px]:flex-[0_0_min(var(--app-sidebar-width,272px),calc(100vw_-_64px))]",
          pendingCollapse
            ? "opacity-45 -translate-x-1.5 motion-reduce:translate-x-0"
            : isSidebarVisible
              ? "opacity-100 translate-x-0"
              : undefined,
        )}
        style={
          {
            "--app-sidebar-width": `${sidebarWidth}px`,
          } as CSSProperties
        }
        aria-label={sidebarMode === "files" ? t("sidebar.fileTreeAria") : t("sidebar.outlineAria")}
        aria-hidden={!isSidebarVisible}
        inert={!isSidebarVisible || isPanelAnimating}
      >
        {/*
          右缘 1px 发丝分隔线：独立覆盖层，而非 aside 的 inset box-shadow。
          inset box-shadow 绘制在子元素背景之下，会被 40px 顶栏（`--theme-chrome`）与底部
          渐隐层/`DocumentBar` dock 整段遮住，视觉上变成断开的分段线；改为 `inset-y-0`
          贯穿整高的实体覆盖层后，该线在顶栏行与底部 dock 区连续完整。
          `z-[5]` 高于底部渐隐层（`z-[4]`）与顶栏，低于 `SidebarResizer` 拖拽预览线/把手
          （`z-20`），保证拖拽时的朱砂虚线仍在发丝线之上；`pointer-events-none` 不拦截拖拽与点击。
        */}
        <span
          aria-hidden="true"
          data-testid="sidebar-hairline"
          className="pointer-events-none absolute inset-y-0 right-0 z-[5] w-px bg-[var(--theme-hairline)]"
        />

        {/* 内容容器：展开时整块 `translateX(-8px) → 0` + 淡入（§4.3，不逐行 stagger）。
            故意不加 `relative`：底部 `DocumentBar` 的 dock 仍以 aside 为定位参照。 */}
        <div data-sidebar-panel-content className="flex min-h-0 flex-1 flex-col">
          {/* 单行 40px 顶栏（与主顶栏同步）：左侧预留 macOS 交通灯安全区与拖拽空白，右侧稳定 3 图标钮 */}
          <div
            data-tauri-drag-region
            data-testid="sidebar-top-bar"
            className={cx(
              "flex shrink-0 items-center justify-end gap-1.5 bg-[var(--theme-chrome)] pr-2.5",
              MAIN_EDITOR_TITLE_BAR_HEIGHT_CLASS,
              shouldShowOverlayTitleBar ? "pl-[76px]" : "pl-3",
            )}
            onMouseDown={startTitleBarDrag}
          >
            <div
              data-testid="sidebar-top-tools"
              className="flex shrink-0 items-center gap-1"
              onMouseDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <button
                ref={filesButtonRef}
                type="button"
                className={cx(
                  sidebarIconButtonBaseClassName,
                  "data-[keyboard-handoff]:focus:outline-2 data-[keyboard-handoff]:focus:outline-offset-1 data-[keyboard-handoff]:focus:outline-[var(--theme-primary)]",
                  sidebarMode === "files"
                    ? sidebarIconButtonActiveClassName
                    : sidebarIconButtonInactiveClassName,
                )}
                data-active={sidebarMode === "files" ? "true" : undefined}
                aria-pressed={sidebarMode === "files"}
                aria-label={t("sidebar.files")}
                title={t("sidebar.files")}
                onClick={() => setSidebarMode("files")}
                onBlur={(event) => event.currentTarget.removeAttribute("data-keyboard-handoff")}
              >
                <FolderOpenIcon aria-hidden="true" />
              </button>
              <button
                type="button"
                className={cx(
                  sidebarIconButtonBaseClassName,
                  sidebarMode === "outline"
                    ? sidebarIconButtonActiveClassName
                    : sidebarIconButtonInactiveClassName,
                )}
                data-active={sidebarMode === "outline" ? "true" : undefined}
                aria-pressed={sidebarMode === "outline"}
                aria-label={t("sidebar.outline")}
                title={t("sidebar.outline")}
                onClick={() => setSidebarMode("outline")}
              >
                <Bars3BottomLeftIcon aria-hidden="true" />
              </button>
              <span
                className="mx-0.5 h-[13px] w-px shrink-0 bg-[var(--theme-hairline)]"
                aria-hidden="true"
              />
              <button
                ref={searchButtonRef}
                type="button"
                onKeyDown={protectButtonEditing}
                className={cx(
                  sidebarIconButtonBaseClassName,
                  isFileSearchOpen
                    ? sidebarSearchButtonActiveClassName
                    : sidebarIconButtonInactiveClassName,
                )}
                aria-label={
                  isFileSearchOpen ? t("sidebar.closeFileSearch") : t("sidebar.searchFiles")
                }
                aria-pressed={isFileSearchOpen}
                title={t("sidebar.searchFiles")}
                onClick={() => {
                  setSidebarMode("files");
                  if (isFileSearchOpen && sidebarMode === "files") closeSearch();
                  else setIsFileSearchOpen(true);
                }}
              >
                <MagnifyingGlassIcon aria-hidden="true" />
              </button>
            </div>
          </div>

          {showFileSearch && folder ? (
            <div className="flex min-h-9 shrink-0 items-center gap-2 px-3 py-1.5" role="search">
              {origin ? (
                <button
                  type="button"
                  onKeyDown={protectButtonEditing}
                  aria-label={returnLabel}
                  title={returnLabel}
                  onFocus={() => {
                    returnFocused.current = true;
                  }}
                  onBlur={() => {
                    returnFocused.current = false;
                  }}
                  className={cx(sidebarIconButtonBaseClassName, sidebarIconButtonInactiveClassName)}
                  onClick={() => void workspaceNavigation.returnToOrigin()}
                >
                  <ArrowLeftIcon aria-hidden="true" />
                </button>
              ) : (
                <MagnifyingGlassIcon
                  className="size-4 shrink-0 text-[var(--theme-control-subtle)]"
                  aria-hidden="true"
                />
              )}
              <input
                ref={searchInputRef}
                type="search"
                className="h-7 min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--theme-title)] outline-none placeholder:text-[var(--theme-control-subtle)] focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)] [&::-webkit-search-cancel-button]:hidden"
                value={search.query}
                placeholder={t("sidebar.workspaceSearch")}
                aria-label={t("sidebar.workspaceSearch")}
                onChange={(event) => search.setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (isComposingKeyboardEvent(event.nativeEvent)) return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeSearch();
                  }
                  if (event.key === "ArrowDown") {
                    const first = event.currentTarget
                      .closest("[data-sidebar-panel-content]")
                      ?.querySelector<HTMLButtonElement>("button[data-search-row]");
                    if (first) {
                      event.preventDefault();
                      first.focus();
                    }
                  }
                }}
              />
              <button
                type="button"
                onKeyDown={protectButtonEditing}
                aria-label={t("sidebar.workspaceMatchCase")}
                title={t("sidebar.workspaceMatchCase")}
                aria-pressed={search.caseSensitive}
                onClick={() => search.setCaseSensitive(!search.caseSensitive)}
                className={cx(
                  sidebarIconButtonBaseClassName,
                  search.caseSensitive
                    ? sidebarIconButtonActiveClassName
                    : sidebarIconButtonInactiveClassName,
                )}
              >
                Aa
              </button>
            </div>
          ) : null}

          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {showFileSearch ? (
              folder ? (
                <WorkspaceSearchResults
                  rootPath={folder.rootPath}
                  tree={folder.tree}
                  activePath={snapshot.filePath}
                  query={search.query}
                  caseSensitive={search.caseSensitive}
                  groups={search.view.groups}
                  progress={search.view.progress}
                  status={search.view.status}
                  renameRef={renameRef}
                  renamePort={{
                    renameResultItem: (request) => renameResultItem(fileService, request),
                    sourceIsCurrent: (session, path) => {
                      const workspace = getFileTreeWorkspace();
                      return (
                        workspace.workspaceSession === session &&
                        Boolean(getCurrentFileTreeMember(workspace, path))
                      );
                    },
                    sessionIsCurrent: (session) =>
                      useFileTreeStore.getState().workspaceSession === session,
                    onFailureAfterExit: (message) =>
                      useToastStore.getState().showErrorToast(message),
                    busyMessage: t("sidebar.workspaceRenameBusy"),
                    staleMessage: t("sidebar.workspaceTargetStale"),
                  }}
                  onFileContextMenu={(event, node) => {
                    const workspaceSession = useFileTreeStore.getState().workspaceSession;
                    const inputVersion = useWorkspaceSearchUiStore.getState().inputVersion;
                    const panel = event.currentTarget.closest("[data-sidebar-panel-content]");
                    const sourcePaths = Array.from(
                      panel?.querySelectorAll<HTMLButtonElement>("button[data-search-path]") ?? [],
                      (row) => row.dataset.searchPath,
                    ).filter((path): path is string => path !== undefined);
                    const sourceIndex = sourcePaths.indexOf(node.path);
                    const sourceIsCurrent = () =>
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
                        if (!sourceIsCurrent()) return;
                        const input = searchInputRef.current;
                        const currentPanel = input?.closest("[data-sidebar-panel-content]");
                        if (!input?.isConnected || !currentPanel) return;
                        const rows = Array.from(
                          currentPanel.querySelectorAll<HTMLButtonElement>(
                            "button[data-search-path]",
                          ),
                        );
                        const rowsByPath = new Map(
                          rows.map((row) => [row.dataset.searchPath, row] as const),
                        );
                        const orderedPaths = [
                          node.path,
                          ...sourcePaths.slice(sourceIndex + 1),
                          ...sourcePaths.slice(0, sourceIndex).reverse(),
                        ];
                        const path = orderedPaths.find((candidate) => rowsByPath.has(candidate));
                        const destination =
                          path === undefined ? input : (rowsByPath.get(path) ?? input);
                        // Choose once: if focus ownership changes, do not try another candidate.
                        destination.focus({ preventScroll: true });
                      },
                      onRequestRename: ({ workspaceSession: session, sourcePath }) => {
                        renameRef.current?.requestRename(session, sourcePath);
                      },
                    });
                  }}
                  onEscape={() => searchInputRef.current?.focus()}
                  onOpenFile={(node) => {
                    if (node.kind === "markdown") void workspaceNavigation.openFile(node.path);
                    else {
                      useWorkspaceSearchUiStore.getState().cancelNavigation();
                      useDocumentUiStore.getState().openAssetFromTree(node);
                    }
                  }}
                  onOpenMatch={(group, match) => {
                    const generation = search.view.generation;
                    if (generation !== null)
                      void workspaceNavigation.navigate(generation, group, match);
                  }}
                />
              ) : (
                <div
                  className="flex flex-col items-start gap-3 px-4 py-4 text-[13px] text-[var(--theme-control-text)]"
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !isComposingKeyboardEvent(event.nativeEvent)) {
                      event.preventDefault();
                      event.stopPropagation();
                      closeSearch();
                    }
                  }}
                >
                  <p className="m-0 text-[var(--theme-title)]">{t("sidebar.workspaceNoFolder")}</p>
                  <button
                    ref={openFolderButtonRef}
                    type="button"
                    className="rounded-lg bg-[var(--theme-primary-fill)] px-3 py-1.5 text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--theme-primary)]"
                    onClick={() => {
                      void dispatchCommand("file.openFolder").finally(() => {
                        if (!useFileTreeStore.getState().folder)
                          openFolderButtonRef.current?.focus();
                      });
                    }}
                  >
                    {t("sidebar.workspaceOpenFolder")}
                  </button>
                  {hasActiveDocument && !openedAsset && (
                    <button
                      type="button"
                      className="rounded-lg border-0 bg-transparent text-left focus-visible:outline-2 focus-visible:outline-[var(--theme-primary)]"
                      onClick={() => {
                        if (window.innerWidth < 960) setSidebarVisible(false, "drawer");
                        void dispatchCommand("editor.find");
                      }}
                    >
                      {t("sidebar.workspaceFindDocument")}
                      {findShortcut && (
                        <span className="ml-2 inline-flex gap-1 whitespace-nowrap text-[var(--theme-control-subtle)]">
                          {formatKeymapParts(findShortcut).map((part, index) => (
                            <kbd key={`${part}-${index}`}>{part}</kbd>
                          ))}
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )
            ) : sidebarMode === "files" ? (
              <FileTreePanel
                fileService={fileService}
                focusMemory={fileTreeFocusMemory}
                showContextMenu={openContextMenu}
                contextMenuOpenRef={contextMenuOpenRef}
                revealTreeMember={revealTreeMember}
                pendingTreeReveal={isSidebarVisible && !isPanelAnimating ? pendingTreeReveal : null}
                searchQuery=""
                searchInputRef={searchInputRef}
              />
            ) : (
              <OutlinePanel outline={outline} activeId={activeOutlineId} onJump={jumpToTocItem} />
            )}
            {isSidebarVisible && sidebarMode === "files" && contextMenu ? (
              <FileTreeContextMenu
                menu={contextMenu}
                onClose={dismissContextMenu}
                onRunAction={runContextMenuAction}
                onBindElement={bindContextMenuFocus}
                isCurrent={isContextMenuCurrent}
              />
            ) : null}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 z-[4] h-[52px] bg-[linear-gradient(to_bottom,transparent_0%,var(--theme-chrome)_86%)]"
            />
          </div>

          {/* 侧栏底部对称悬浮双无边框图标按钮：视图模式切换与偏好设置入口 */}
          <DocumentBar
            variant="dock"
            hasActiveDocument={hasActiveDocument}
            mode={snapshot.mode}
            onChangeMode={(mode) => {
              if (mode !== snapshot.mode) {
                void dispatchCommand(mode === "source" ? "view.toggleSource" : "view.showWysiwyg");
              }
            }}
            onOpenSettings={() => void dispatchCommand("settings.open")}
          />
        </div>
      </aside>
    </>
  );
}
