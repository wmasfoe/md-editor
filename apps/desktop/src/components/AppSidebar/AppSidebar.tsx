import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { FolderIcon, MagnifyingGlassIcon, QueueListIcon } from "@heroicons/react/24/outline";
import type { RuntimeFileService } from "@md-editor/file-system";
import { DocumentBar, OutlinePanel, useEditorUiActions, useEditorUiState } from "@md-editor/app-ui";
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
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { useSidebarChromeStore } from "../../app/stores/sidebar-chrome-store";
import { useSidebarMotionStore } from "../../app/stores/sidebar-motion-store";
import { setSidebarVisible } from "../../app/controller/sidebar-visibility";
import { cx } from "../../lib/cx";
import { countMatchedFiles } from "./file-search";
import { canHandOffSidebarFocus, SIDEBAR_FOCUS_VACATES_ATTRS } from "./sidebar-focus";

export interface AppSidebarProps {
  readonly fileService: RuntimeFileService;
  readonly sidebarWidth: number;
  readonly shouldShowOverlayTitleBar: boolean;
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
  isPendingCollapse = false,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const snapshot = useDocumentSnapshot();
  const { hasActiveDocument } = useDocumentUiStore();
  const { isSidebarVisible, sidebarMode, setSidebarMode } = useSidebarStore();
  // 动画进行中：aside 还挂在屏幕上（正在滑出 / 滑入）但不参与交互，等动画真正结束才解禁。
  const isPanelAnimating = useSidebarMotionStore((state) => state.active);
  const { outline, activeOutlineId } = useEditorUiState();
  const { jumpToTocItem } = useEditorUiActions();
  const { dispatchCommand } = useDesktopEditorActions();

  const [isFileSearchOpen, setIsFileSearchOpen] = useState(false);
  const [fileSearchQuery, setFileSearchQuery] = useState("");
  const fileSearchInputRef = useRef<HTMLInputElement>(null);
  const showTreeForReveal = useCallback(() => {
    const restoreSearch = isFileSearchOpen;
    setSidebarMode("files");
    if (!isSidebarVisible) setSidebarVisible(true, "file-tree");
    setIsFileSearchOpen(false);
    return () => setIsFileSearchOpen(restoreSearch);
  }, [isFileSearchOpen, isSidebarVisible, setSidebarMode]);
  const { revealTreeMember, pendingTreeReveal } = useSidebarTreeReveal(showTreeForReveal);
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

  const folderTree = useFileTreeStore((s) => s.folder?.tree ?? null);
  const fileSearchResultCount = useMemo(
    () => countMatchedFiles(folderTree, fileSearchQuery),
    [folderTree, fileSearchQuery],
  );

  const showFileSearch = sidebarMode === "files" && isFileSearchOpen;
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
                <FolderIcon aria-hidden="true" />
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
                <QueueListIcon aria-hidden="true" />
              </button>
              <span
                className="mx-0.5 h-[13px] w-px shrink-0 bg-[var(--theme-hairline)]"
                aria-hidden="true"
              />
              <button
                type="button"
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
                  setIsFileSearchOpen((current) => !current);
                }}
              >
                <MagnifyingGlassIcon aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* 文件搜索输入框（无重边框，使用极淡发丝分隔） */}
          {showFileSearch ? (
            <div
              className="grid min-h-9 shrink-0 grid-cols-[16px_minmax(0,1fr)_minmax(16px,auto)] items-center gap-2 border-b border-[var(--theme-hairline)] bg-[var(--theme-chrome)] px-3 py-1.5 text-[var(--theme-control-subtle)] [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.5] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
              role="search"
            >
              <MagnifyingGlassIcon aria-hidden="true" />
              <input
                ref={fileSearchInputRef}
                type="search"
                className="h-6 min-w-0 border-0 bg-transparent font-sans text-[13px] leading-none text-[var(--theme-title)] outline-none placeholder:text-[var(--theme-control-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
                value={fileSearchQuery}
                autoFocus
                placeholder={t("sidebar.searchFilesPlaceholder")}
                aria-label={t("sidebar.searchFilesAria")}
                onChange={(event) => setFileSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    // 只关搜索栏这一层：`preventDefault` 让窄窗抽屉的 Escape 监听
                    // 视为「已被最内层消费」，不再顺手收起整个侧栏（只读体检 #5）。
                    event.preventDefault();
                    setFileSearchQuery("");
                    setIsFileSearchOpen(false);
                  }
                }}
              />
              <span
                className="min-w-4 text-right text-[11px] leading-none tabular-nums text-[var(--theme-control-subtle)]"
                aria-live="polite"
                title={t("sidebar.matchCount")}
              >
                {fileSearchQuery.trim() ? fileSearchResultCount : ""}
              </span>
            </div>
          ) : null}

          {/* 侧栏主体展示区：根据模式展示文件树或大纲，顶部独立渐隐层防止底部灰带 */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {sidebarMode === "files" ? (
              <FileTreePanel
                fileService={fileService}
                focusMemory={fileTreeFocusMemory}
                showContextMenu={openContextMenu}
                contextMenuOpenRef={contextMenuOpenRef}
                revealTreeMember={revealTreeMember}
                pendingTreeReveal={isSidebarVisible && !isPanelAnimating ? pendingTreeReveal : null}
                searchQuery={showFileSearch ? fileSearchQuery : ""}
                searchInputRef={fileSearchInputRef}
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
