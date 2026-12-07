import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  FolderIcon,
  MagnifyingGlassIcon,
  QueueListIcon,
  ShareIcon,
} from "@heroicons/react/24/outline";
import { basename, normalizePath } from "@md-editor/file-system";
import type { RuntimeFileService } from "@md-editor/file-system";
import { DocumentBar, OutlinePanel, useEditorUiActions, useEditorUiState } from "@md-editor/app-ui";
import { useTranslation } from "@md-editor/i18n";
import { FileTreePanel } from "../FileTreePanel";
import { ReferenceGraphPanel } from "../ReferenceGraphPanel";
import { AppTitleBar } from "../../app/AppWindowChrome";
import { useDesktopEditorActions } from "../../app/context/DesktopEditorActionsContext";
import { useDocumentSnapshot } from "../../app/document-store";
import { useDocumentUiStore } from "../../app/stores/document-ui-store";
import { useFileTreeStore } from "../../app/stores/file-tree-store";
import { useReferenceGraphStore } from "../../app/stores/reference-graph-store";
import {
  createDesktopReferenceScannerPorts,
  createReferenceIndexStore,
} from "../../app/stores/reference-index-store";
import { useSidebarStore } from "../../app/stores/sidebar-store";
import { useToastStore } from "../../app/stores/toast-store";
import type { SidebarMode } from "../../types";
import { cx } from "../../lib/cx";
import { buildReferenceGraphView, type ReferenceGraphMode } from "../../lib/reference-graph-view";
import { countMatchedFiles } from "./file-search";
import { shouldResetGraphCenter } from "./graph-center-recovery";
import { resolveReferenceGraphStatus } from "./graph-status";

export interface AppSidebarProps {
  readonly fileService: RuntimeFileService;
  readonly sidebarWidth: number;
  readonly shouldShowOverlayTitleBar: boolean;
}

const sidebarHeaderIconButtonClassName =
  "grid size-7 place-items-center rounded-lg border-0 bg-transparent text-[var(--theme-control-text)] transition-[background-color,color,transform] duration-120 ease-out hover:bg-[var(--theme-control-hover)] hover:text-[var(--theme-title)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)] [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]";

interface SidebarModeMeta {
  readonly nameKey: "sidebar.files" | "sidebar.outline" | "sidebar.graph";
  readonly ariaKey: "sidebar.fileTreeAria" | "sidebar.outlineAria" | "sidebar.graphAria";
  readonly switchKey: "sidebar.switchToFiles" | "sidebar.switchToOutline" | "sidebar.switchToGraph";
  readonly Icon: typeof FolderIcon;
}

/**
 * 侧栏三种模式的命名与图标。
 *
 * 按钮通过在顺序表上遍历，标题/aria-label 按当前模式查表（`Record` 保证三态齐全，
 * 不会因为漏写分支而静默退化成某一态）。
 */
const SIDEBAR_MODE_ORDER: readonly SidebarMode[] = ["files", "outline", "graph"];

const SIDEBAR_MODES: Record<SidebarMode, SidebarModeMeta> = {
  files: {
    nameKey: "sidebar.files",
    ariaKey: "sidebar.fileTreeAria",
    switchKey: "sidebar.switchToFiles",
    Icon: FolderIcon,
  },
  outline: {
    nameKey: "sidebar.outline",
    ariaKey: "sidebar.outlineAria",
    switchKey: "sidebar.switchToOutline",
    Icon: QueueListIcon,
  },
  graph: {
    nameKey: "sidebar.graph",
    ariaKey: "sidebar.graphAria",
    switchKey: "sidebar.switchToGraph",
    Icon: ShareIcon,
  },
};

/**
 * 桌面端主界面侧边栏组件。
 *
 * 职责：
 * 1. 展现移动端遮罩 Backdrop 与桌面端分栏 Aside 布局；
 * 2. 头部导航：文件 / 大纲 / 关系三态分段控件，并提供快速文件搜索入口；
 * 3. 实时文件检索输入栏与匹配数量统计（搜索状态完全内聚在侧栏内部，避免输入影响主工作区）；
 * 4. 底部文档状态栏（DocumentBar）：模式切换（所见即所得/源码）及快捷打开偏好设置。
 */
export function AppSidebar({
  fileService,
  sidebarWidth,
  shouldShowOverlayTitleBar,
}: AppSidebarProps) {
  const { t } = useTranslation();
  const snapshot = useDocumentSnapshot();
  const { hasActiveDocument } = useDocumentUiStore();
  const { isSidebarVisible, sidebarMode, setIsSidebarVisible, setSidebarMode } = useSidebarStore();
  const { outline, activeOutlineId } = useEditorUiState();
  const { jumpToTocItem } = useEditorUiActions();
  const { dispatchCommand, openDocumentFromTree, openDocumentAtSourceLine } =
    useDesktopEditorActions();

  const [isFileSearchOpen, setIsFileSearchOpen] = useState(false);
  const [fileSearchQuery, setFileSearchQuery] = useState("");

  const folderTree = useFileTreeStore((s) => s.folder?.tree ?? null);
  const hasFolder = useFileTreeStore((s) => s.folder !== null);
  const fileSearchResultCount = useMemo(
    () => countMatchedFiles(folderTree, fileSearchQuery),
    [folderTree, fileSearchQuery],
  );

  const useReferenceIndexStore = useMemo(
    () => createReferenceIndexStore({ ports: createDesktopReferenceScannerPorts(fileService) }),
    [fileService],
  );
  useEffect(() => () => useReferenceIndexStore.getState().dispose(), [useReferenceIndexStore]);

  const referenceIndexStatus = useReferenceIndexStore((s) => s.status);
  const referenceDocuments = useReferenceIndexStore((s) => s.documents);
  const referenceForward = useReferenceIndexStore((s) => s.forward);
  const referenceReverse = useReferenceIndexStore((s) => s.reverse);
  const referenceErrors = useReferenceIndexStore((s) => s.errors);
  const startReferenceIndex = useReferenceIndexStore((s) => s.start);
  const retryReferenceIndex = useReferenceIndexStore((s) => s.retry);

  const graphMode = useReferenceGraphStore((s) => s.mode);
  const graphCenterPath = useReferenceGraphStore((s) => s.centerPath);
  const graphExpandedPaths = useReferenceGraphStore((s) => s.expandedPaths);
  const selectGraphOverview = useReferenceGraphStore((s) => s.selectOverview);
  const setGraphCenter = useReferenceGraphStore((s) => s.setCenter);
  const expandGraphNode = useReferenceGraphStore((s) => s.expand);

  // 惰性扫描：只有真的进入关系模式才启动一轮索引，在此之前不动磁盘。
  useEffect(() => {
    if (sidebarMode !== "graph") return;
    void startReferenceIndex();
  }, [sidebarMode, startReferenceIndex]);

  // 中心失效自愈：切换工作区后旧中心不在新索引里，局部图会算成空视图。
  // 判据见 `./graph-center-recovery`；这里只负责退回总览。
  useEffect(() => {
    const needsReset = shouldResetGraphCenter({
      mode: graphMode,
      centerPath: graphCenterPath,
      indexStatus: referenceIndexStatus,
      documents: referenceDocuments,
    });
    if (needsReset) selectGraphOverview();
  }, [graphCenterPath, graphMode, referenceDocuments, referenceIndexStatus, selectGraphOverview]);

  const graphView = useMemo(
    () =>
      buildReferenceGraphView({
        index: {
          documents: referenceDocuments,
          forward: referenceForward,
          reverse: referenceReverse,
        },
        mode: graphMode,
        centerPath: graphCenterPath,
        expandedPaths: graphExpandedPaths,
      }),
    [
      referenceDocuments,
      referenceForward,
      referenceReverse,
      graphMode,
      graphCenterPath,
      graphExpandedPaths,
    ],
  );

  const graphDocuments = useMemo(
    () =>
      referenceDocuments.map((document) => ({
        path: document.path,
        name: basename(document.path),
      })),
    [referenceDocuments],
  );

  /**
   * 状态映射（无工作区 → 读取失败 → 扫描中 → 空 → 可绘制），判定规则见 `./graph-status`。
   */
  const graphStatus = resolveReferenceGraphStatus({
    hasWorkspace: hasFolder,
    indexStatus: referenceIndexStatus,
    errorCount: referenceErrors.length,
    documentCount: referenceDocuments.length,
  });

  /** 总览单击 = 以该文档为中心进入局部图；局部图单击 = 展开它的入链与出链。 */
  const handleSelectGraphDocument = useCallback(
    (path: string) => {
      if (graphMode === "overview") setGraphCenter(path);
      else expandGraphNode(path);
    },
    [expandGraphNode, graphMode, setGraphCenter],
  );

  /** 切回局部图时需要一个中心：优先当前中心，其次当前打开的文档，最后工作区第一篇。 */
  const handleToggleGraphMode = useCallback(
    (mode: ReferenceGraphMode) => {
      // 点当前模式不清空已展开的关系：它只是「已经在这个视图里」。
      if (mode === graphMode) return;
      if (mode === "overview") {
        selectGraphOverview();
        return;
      }
      const activePath = snapshot.filePath ? normalizePath(snapshot.filePath) : null;
      const target =
        graphCenterPath ??
        (activePath && referenceDocuments.some((document) => document.path === activePath)
          ? activePath
          : (referenceDocuments[0]?.path ?? null));
      if (target) setGraphCenter(target);
    },
    [
      graphCenterPath,
      graphMode,
      referenceDocuments,
      selectGraphOverview,
      setGraphCenter,
      snapshot.filePath,
    ],
  );

  // 打开正文复用已有的桌面动作（与文件树同一个入口），不复制打开语义。
  const handleOpenGraphDocument = useCallback(
    (path: string) => void openDocumentFromTree(path),
    [openDocumentFromTree],
  );

  const sidebarTitle = t(SIDEBAR_MODES[sidebarMode].nameKey);
  const showFileSearch = sidebarMode === "files" && isFileSearchOpen;

  return (
    <>
      {/* 移动端/小屏幕 (<960px) 展开抽屉时的半透明遮罩背景 */}
      {isSidebarVisible ? (
        <button
          type="button"
          className="fixed inset-0 z-[29] hidden border-0 bg-[rgba(20,27,35,0.12)] max-[959px]:block"
          aria-label={t("sidebar.closeSidebar")}
          onClick={() => setIsSidebarVisible(false)}
        />
      ) : null}

      <aside
        className={cx(
          "relative flex min-h-0 w-0 min-w-0 flex-[0_0_0] select-none flex-col overflow-hidden border-r border-[var(--theme-border)] bg-[var(--theme-chrome)] text-[var(--theme-control-text)] opacity-0 transition-[width,flex-basis,opacity] duration-300 ease-out max-[959px]:fixed max-[959px]:inset-y-0 max-[959px]:left-0 max-[959px]:z-30 max-[959px]:shadow-[var(--theme-shadow)] motion-reduce:transition-none",
          isSidebarVisible &&
            "w-[var(--app-sidebar-width,272px)] min-w-[220px] max-w-[420px] flex-[0_0_var(--app-sidebar-width,272px)] opacity-100 max-[959px]:w-[min(var(--app-sidebar-width,272px),calc(100vw_-_64px))] max-[959px]:min-w-[min(220px,calc(100vw_-_64px))] max-[959px]:max-w-[calc(100vw_-_64px)] max-[959px]:flex-[0_0_min(var(--app-sidebar-width,272px),calc(100vw_-_64px))]",
        )}
        style={
          {
            "--app-sidebar-width": `${sidebarWidth}px`,
            borderRightWidth: isSidebarVisible ? 1 : 0,
          } as CSSProperties
        }
        aria-label={t(SIDEBAR_MODES[sidebarMode].ariaKey)}
        aria-hidden={!isSidebarVisible}
        inert={!isSidebarVisible}
      >
        {/* macOS 自定义红黄绿交通灯占位区域 */}
        <AppTitleBar
          isVisible={shouldShowOverlayTitleBar}
          hasWindowControlsInset
          className="border-b-0 bg-transparent"
        />

        {/* 侧栏顶栏：三态模式分段控件、标题与搜索开关 */}
        <div className="grid h-10 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--theme-border)] bg-[var(--theme-chrome)] px-2.5">
          <div className="flex items-center gap-0.5">
            {SIDEBAR_MODE_ORDER.map((mode) => {
              const { Icon, switchKey } = SIDEBAR_MODES[mode];
              const isActive = sidebarMode === mode;
              const label = t(switchKey);
              return (
                <button
                  key={mode}
                  type="button"
                  className={cx(
                    sidebarHeaderIconButtonClassName,
                    isActive && "bg-[var(--theme-control-active)] text-[var(--theme-title)]",
                  )}
                  aria-label={label}
                  aria-pressed={isActive}
                  title={label}
                  onClick={() => setSidebarMode(mode)}
                >
                  <Icon aria-hidden="true" />
                </button>
              );
            })}
          </div>
          <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-center text-[13px] font-medium leading-none text-[var(--theme-title)]">
            {sidebarTitle}
          </strong>
          <button
            type="button"
            className={cx(
              sidebarHeaderIconButtonClassName,
              isFileSearchOpen && "bg-[var(--theme-control-active)] text-[var(--theme-title)]",
            )}
            aria-label={isFileSearchOpen ? t("sidebar.closeFileSearch") : t("sidebar.searchFiles")}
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

        {/* 文件搜索输入框 */}
        {showFileSearch ? (
          <div
            className="grid min-h-9 shrink-0 grid-cols-[16px_minmax(0,1fr)_minmax(16px,auto)] items-center gap-2 border-b border-[var(--theme-border)] bg-[var(--theme-chrome)] px-3 py-1.5 text-[var(--theme-control-subtle)] [&_svg]:size-4 [&_svg]:fill-none [&_svg]:stroke-current [&_svg]:stroke-[1.35] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]"
            role="search"
          >
            <MagnifyingGlassIcon aria-hidden="true" />
            <input
              type="search"
              className="h-6 min-w-0 border-0 bg-transparent font-sans text-[13px] leading-none text-[var(--theme-title)] outline-none placeholder:text-[var(--theme-control-subtle)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--theme-primary)]"
              value={fileSearchQuery}
              autoFocus
              placeholder={t("sidebar.searchFilesPlaceholder")}
              aria-label={t("sidebar.searchFilesAria")}
              onChange={(event) => setFileSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setFileSearchQuery("");
                  setIsFileSearchOpen(false);
                }
              }}
            />
            <span
              className="min-w-4 text-right text-[11px] leading-none text-[var(--theme-control-subtle)]"
              aria-live="polite"
              title={t("sidebar.matchCount")}
            >
              {fileSearchQuery.trim() ? fileSearchResultCount : ""}
            </span>
          </div>
        ) : null}

        {/* 侧栏主体展示区：根据模式展示文件树、大纲或关系 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {sidebarMode === "files" ? (
            <FileTreePanel
              fileService={fileService}
              searchQuery={showFileSearch ? fileSearchQuery : ""}
            />
          ) : sidebarMode === "outline" ? (
            <OutlinePanel outline={outline} activeId={activeOutlineId} onJump={jumpToTocItem} />
          ) : (
            <ReferenceGraphPanel
              status={graphStatus}
              documents={graphDocuments}
              errors={referenceErrors}
              view={graphView}
              onRetry={() => void retryReferenceIndex()}
              onSelectDocument={handleSelectGraphDocument}
              onOpenDocument={handleOpenGraphDocument}
              onOpenSourceLine={(location) => {
                openDocumentAtSourceLine(location).catch(() => {
                  useToastStore.getState().showToast(t("graph.openSourceFailed"));
                });
              }}
              onToggleMode={handleToggleGraphMode}
            />
          )}
        </div>

        {/* 侧栏底栏操作区：视图模式与偏好设置入口 */}
        <DocumentBar
          hasActiveDocument={hasActiveDocument}
          mode={snapshot.mode}
          onChangeMode={(mode) => {
            if (mode !== snapshot.mode) {
              void dispatchCommand(mode === "source" ? "view.toggleSource" : "view.showWysiwyg");
            }
          }}
          onOpenSettings={() => void dispatchCommand("settings.open")}
        />
      </aside>
    </>
  );
}
