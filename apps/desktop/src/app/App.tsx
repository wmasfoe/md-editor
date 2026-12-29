import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { normalizePath, type RuntimeFileService } from "@md-editor/file-system";
import {
  AssetPreview,
  EditorUiProvider,
  useEditorUiActions,
  WelcomeState,
} from "@md-editor/app-ui";
import { type CodeMirrorEditorPorts } from "@md-editor/editor";
import { useTranslation } from "@md-editor/i18n";
import { useExternalPlugins } from "./plugins/use-external-plugins";
import { DesktopCodeMirrorEditor } from "../components/DesktopCodeMirrorEditor";
import {
  DocumentUnlockButton,
  EditorOverflowMenu,
  EditorTitleBarControls,
} from "../components/EditorTitleBarControls";
import { TitleBarSidebarCollapseButton } from "../components/TitleBarSidebarCollapseButton";
import { EditorLoadingState } from "../components/EditorLoadingState";
import { DesktopModals } from "../components/DesktopModals";
import {
  AppSidebar,
  CollapsedSidebarReveal,
  SIDEBAR_DEFAULT_WIDTH,
  SidebarCollapseAnnouncer,
  SidebarResizer,
} from "../components/AppSidebar";
import { DraftRecoveryBanner } from "../components/session/DraftRecoveryBanner";
import { useNarrowSidebarDrawer } from "../components/AppSidebar/use-narrow-sidebar-drawer";
import { GraphTitleBarActions } from "../components/ReferenceGraphPanel/GraphTitleBarActions";
import { isDictationPlatformSupported } from "../dictation/platform";

/**
 * 内嵌设置页仅用于 Web/Vite fallback（原生桌面走独立设置窗的动态入口）；
 * 按需加载避免把整套设置面板塞进启动 chunk。
 */
const SettingsPage = lazy(async () => {
  const module = await import("../components/SettingsDialog");
  return { default: module.SettingsPage };
});

/**
 * 图谱界面按需加载：它只在用户打开「关系」时出现，却带着画布、布局与引用位置浮层。
 * 静态引入会把这份代码塞进启动 chunk，直接顶破包体预算。
 */
const ReferenceGraphSurface = lazy(async () => {
  const module = await import("../components/ReferenceGraphPanel/ReferenceGraphSurface");
  return { default: module.ReferenceGraphSurface };
});

/**
 * 听写运行宿主按需加载：只有「已开启语音输入」的 macOS 用户才会下载这段代码。
 * 未开启时零 chunk、零 DOM 监听，因此听写不会给默认用户增加任何启动成本。
 */
const DictationRuntimeHost = lazy(async () => {
  const module = await import("../dictation/DictationRuntimeHost");
  return { default: module.DictationRuntimeHost };
});

/**
 * 主窗口 AI 引擎启动光晕按需加载：只有收到跨窗口光束事件时才需要 WebGL 着色器代码。
 */
const AiActivationBeamOverlay = lazy(async () => {
  const module = await import("@md-editor/app-ui/ai-beam");
  return { default: module.AiActivationBeamOverlay };
});

/**
 * 工作区全文搜索导航宿主按需加载：启动时只保留快捷键注册与首次触发入口，
 * 避免把跨文件导航与视口恢复逻辑静态塞进启动 chunk。
 */
const WorkspaceSearchNavigationHost = lazy(async () => {
  const module = await import("./search/workspace-search-bundle");
  return { default: module.WorkspaceSearchNavigationHost };
});
import { discardPendingDraft, restorePendingDraft } from "./controller/session-controller";
import { APP_DISPLAY_NAME } from "../lib/app-name";
import { toAssetUrl } from "../lib/markdown-preview";
import { AppTitleBar, EditorToast, isMacPlatform } from "./AppWindowChrome";
import { useEditorOverlayTopInset } from "./editor-overlay-inset";
import { useDesktopEditorController } from "./controller/useDesktopEditorController";
import { useStyleLearning } from "./ai/style-learning/use-style-learning";
import { useMainAiActivationBeam } from "./ai/use-main-ai-activation-beam";
import { useAiBeamIdleMount } from "./ai/use-ai-beam-idle-mount";
import { resolveThemeColorScheme } from "./settings/app-settings";
import { useMcpBridgeActivation } from "../mcp/use-mcp-bridge";
import {
  DesktopEditorActionsContext,
  useDesktopEditorActions,
  type DesktopEditorActions,
} from "./context/DesktopEditorActionsContext";
import { useDocumentEditLocked, useDocumentSnapshot } from "./document-store";
import {
  useDesktopDocumentTitle,
  useDocumentLockAnnouncement,
} from "./controller/use-document-edit-lock";
import { AppSettingsProvider, useAppSettings } from "./settings-context";
import { resolveDesktopShortcuts } from "./settings/shortcuts/effective";
import { useToast } from "./controller/useToast";
import { getLoadingDescription } from "./loading-state";
import { useDocumentUiStore } from "./stores/document-ui-store";
import { useFileActionStore } from "./stores/file-action-store";
import { useSidebarStore } from "./stores/sidebar-store";
import { setSidebarVisible } from "./controller/sidebar-visibility";
import { useSidebarPanelMotion } from "./controller/use-sidebar-panel-motion";
import { useReferenceGraphStore } from "./stores/reference-graph-store";
import { useFileTreeStore } from "./stores/file-tree-store";
import { connectLinkUpdate, disconnectLinkUpdate } from "./stores/link-update-store";
import { useWorkspaceSearchUiStore } from "./stores/workspace-search-ui-store";
import {
  IDLE_WORKSPACE_NAVIGATION,
  type WorkspaceSearchNavigationHandle,
} from "./controller/workspace-navigation-idle";
import { useWorkspaceReferenceIndex } from "./references/use-reference-index";
import { runtime } from "./runtime/editor-runtime";
import { requireWorkspaceSessionReader } from "./runtime/workspace-operations";
import type { ReferenceLocation } from "./references/reference-index";

export interface AppProps {
  readonly fileService: RuntimeFileService;
  readonly onDesktopActionsChange?: (actions: DesktopEditorActions | null) => void;
  readonly onRendererPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
}

/**
 * 桌面端主应用入口与顶层布局容器。
 *
 * 核心架构分层：
 * 1. AppSettingsProvider: 提供全局偏好设置上下文（外观主题、字体大小、更新检查等）；
 * 2. DesktopEditorUiProvider: 架构适配层，从桌面端 document-store 读取当前活动文档的 snapshot.markdown，
 *    桥接给跨包通用的 EditorUiProvider，为大纲提取、目录跳转和渲染器端口通信提供统一上下文；
 * 3. DesktopEditorEffects: 纯副作用控制器层，挂载键盘快捷键、菜单绑定、文件监视与窗口防丢守卫，
 *    并将控制器动作注入 DesktopEditorActionsContext，本身不订阅任何 UI store 以免产生死循环；
 * 4. MainApp: 组装侧边栏（AppSidebar）、侧栏调宽手柄（SidebarResizer）、主编辑器工作区与全局模态弹窗（DesktopModals）。
 */
export function App({ fileService, onDesktopActionsChange, onRendererPortsChange }: AppProps) {
  requireWorkspaceSessionReader();
  const { toast, showToast } = useToast();
  return (
    <AppSettingsProvider showToast={showToast} surface="main">
      {/*
        DesktopEditorUiProvider 置于 DesktopEditorEffects 与消费组件之上：
        - 使得 useDesktopEditorController 内部能正常调用 useEditorUiActions() 注册端口和执行锚点跳转；
        - 将 useDocumentSnapshot() 引起的重渲染范围限制在当前分支，避免根组件 App 及 AppSettingsProvider 每次输入都发生重绘。
      */}
      <DesktopEditorUiProvider showToast={showToast}>
        {/* DesktopEditorEffects 只执行控制器生命周期副作用，不订阅 UI store */}
        <DesktopEditorEffects
          fileService={fileService}
          onDesktopActionsChange={onDesktopActionsChange}
          showToast={showToast}
        >
          <MainApp
            fileService={fileService}
            onRendererPortsChange={onRendererPortsChange}
            toast={toast}
            showToast={showToast}
          />
        </DesktopEditorEffects>
      </DesktopEditorUiProvider>
    </AppSettingsProvider>
  );
}

/**
 * 桌面端编辑器 UI 上下文适配器。
 *
 * 为什么存在 DesktopEditorUiProvider 并在此注入 snapshot = useDocumentSnapshot()？
 * 1. 架构解耦：@md-editor/app-ui 是通用包，其 EditorUiProvider 只接收纯 markdown 属性，不感知桌面端的状态管理；
 * 2. 大纲响应计算：EditorUiProvider 内部封装了 useOutlineController，必须实时获得最新 markdown 才能解析 TOC 与目录树；
 * 3. 上下文层级保障：DesktopEditorEffects 内部需要调用 useEditorUiActions()，故必须被包裹在 EditorUiProvider 内；
 * 4. 渲染范围隔离：在子组件中订阅 snapshot，避免在打字时引发最外层的 App 与 AppSettingsProvider 重绘。
 */
function DesktopEditorUiProvider({
  children,
  showToast,
}: {
  readonly children: ReactNode;
  readonly showToast: (message: string | null) => void;
}) {
  const snapshot = useDocumentSnapshot();
  return (
    <EditorUiProvider markdown={snapshot.markdown} showToast={showToast}>
      {children}
    </EditorUiProvider>
  );
}

/**
 * 桌面端副作用控制器包装组件。
 *
 * 运行全局快捷键、窗口关闭确认守卫、目录监视等系统级副作用，并通过 Context 向子树分发 actions。
 */
function DesktopEditorEffects({
  children,
  fileService,
  onDesktopActionsChange,
  showToast,
}: {
  readonly children: ReactNode;
  readonly fileService: RuntimeFileService;
  readonly onDesktopActionsChange?: (actions: DesktopEditorActions | null) => void;
  readonly showToast: (message: string | null) => void;
}) {
  const searchActivated = useWorkspaceSearchUiStore((state) => state.activated);
  const [workspaceNavigation, setWorkspaceNavigation] =
    useState<WorkspaceSearchNavigationHandle>(IDLE_WORKSPACE_NAVIGATION);
  const { getRendererPorts } = useEditorUiActions();
  const actions = useDesktopEditorController({
    fileService,
    showToast,
    workspaceNavigation,
  });
  // 风格学习只在主窗口运行：空闲时在本地学习当前工作区的写作习惯。
  // 显式传入 actions：本组件位于 Context Provider 之上。
  useStyleLearning(actions);
  // 本地 MCP 桥只在主窗口运行，并且严格跟随设置里的 opt-in 开关：
  // 开关关闭即停止回环监听，换文档时作废旧授权与打开中的对话框。
  const { settings } = useAppSettings();
  useMcpBridgeActivation(settings.mcpBridge.enabled);
  useLayoutEffect(() => {
    onDesktopActionsChange?.(actions);
    return () => onDesktopActionsChange?.(null);
  }, [actions, onDesktopActionsChange]);
  return (
    <DesktopEditorActionsContext value={actions}>
      {searchActivated ? (
        <Suspense fallback={null}>
          <WorkspaceSearchNavigationHost
            search={actions.workspaceSearch}
            actions={{
              decideDiscard: actions.decideDiscard,
              replaceDocument: actions.replaceDocument,
            }}
            getOpenedSource={actions.getOpenedSource}
            getRendererPorts={getRendererPorts}
            showToast={showToast}
            onNavigationChange={setWorkspaceNavigation}
          />
        </Suspense>
      ) : null}
      {children}
    </DesktopEditorActionsContext>
  );
}

/**
 * 桌面端主界面布局组件。
 */
function MainApp({
  fileService,
  onRendererPortsChange,
  toast,
  showToast,
}: {
  readonly fileService: RuntimeFileService;
  readonly onRendererPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
  readonly toast: { readonly id: number; readonly message: string } | null;
  readonly showToast: (message: string | null) => void;
}) {
  const editLocked = useDocumentEditLocked();
  const lockAnnouncement = useDocumentLockAnnouncement(editLocked);
  const { t } = useTranslation();
  const { isSettingsOpen, settings } = useAppSettings();
  const mainBeam = useMainAiActivationBeam({ themeMode: settings.theme.mode });
  const showMainBeamOverlay = useAiBeamIdleMount(mainBeam.trigger !== null);
  const beamTheme = resolveThemeColorScheme(settings.theme.mode) === "dark" ? "dark" : "light";
  const snapshot = useDocumentSnapshot();
  useDesktopDocumentTitle(snapshot, editLocked);
  const { isSidebarVisible } = useSidebarStore();
  const { pendingAction } = useFileActionStore();
  const {
    hasActiveDocument,
    openedAsset,
    closeAssetPreview,
    getRecentFiles,
    pendingDraft,
    setPendingDraft,
  } = useDocumentUiStore();
  const {
    dispatchCommand,
    openDocumentFromTree,
    openDocumentAtSourceLine,
    openRecentFile,
    runEditorUpdateAction,
  } = useDesktopEditorActions();
  const graphOpen = useReferenceGraphStore((state) => state.isOpen);
  const closeGraph = useReferenceGraphStore((state) => state.closeGraph);
  const referenceIndexStore = useWorkspaceReferenceIndex(fileService);
  // 草稿恢复后需要把光标放回原位；端口只在编辑器挂载后可用，未挂载时保持默认。
  // 链接修复的应用阶段也要用同一份端口（打开文档只能走外部编辑预留协议），
  // 因此它必须定义在下面的连接 effect 之前。
  const { getRendererPorts } = useEditorUiActions();
  // 移动/改名后的链接修复计划要跟索引生命周期绑在一起：换文件服务（同一窗口重新初始化）
  // 就重连，卸载就断开。未连接时文件树里的调度是 no-op，不会凭空扫磁盘。
  useEffect(() => {
    connectLinkUpdate({
      indexStore: referenceIndexStore,
      fileService,
      getWorkspaceRoot: () => useFileTreeStore.getState().folder?.rootPath ?? null,
      getRendererPorts,
      // apply 写入后显式失效并重扫一次：不依赖文件夹监听间接触发（PRD §10 索引一致性）。
      markDocumentsChanged: (paths) => {
        void referenceIndexStore.getState().handleDocumentsChanged(paths);
      },
    });
    return disconnectLinkUpdate;
  }, [fileService, getRendererPorts, referenceIndexStore]);

  const [pluginPorts, setPluginPorts] = useState<CodeMirrorEditorPorts | null>(null);
  const externalPlugins = useExternalPlugins(pluginPorts, settings.shortcuts);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [isSidebarPendingCollapse, setIsSidebarPendingCollapse] = useState(false);
  // 侧栏折叠 / 展开：提交后一次性切布局 + FLIP（画面不逐帧回流，§4.3）
  useSidebarPanelMotion();
  /**
   * 窄窗（<960px）抽屉的模态契约：Esc 关闭 + 打开期间主区 `inert`。
   *
   * 关闭必须走 `setSidebarVisible(false, "drawer")` —— 与遮罩点击完全同一条入口，
   * 运动编排（整块滑出）与焦点去向（`sidebar-focus.ts` 的 `data-sidebar-focus-vacates`
   * → `SidebarCollapseAnnouncer` 交还编辑器 / 欢迎页落到把手）都归它所有，
   * 这里不再自己找「侧栏入口」抢焦点。
   */
  const closeSidebarDrawer = useCallback(() => setSidebarVisible(false, "drawer"), []);
  const isSidebarDrawerOpen = useNarrowSidebarDrawer(isSidebarVisible, closeSidebarDrawer);
  const shouldShowOverlayTitleBar = isMacPlatform();
  // 自绘顶栏存在时，body 级编辑器浮层（媒体查看器）必须从顶栏下方开始，否则关闭按钮会压住
  // 顶栏「更多操作」（只读体检 #6）。Web 版不设置该变量 ⇒ 浮层仍贴视口顶端。
  useEditorOverlayTopInset(shouldShowOverlayTitleBar);
  const pendingActionDescription = getLoadingDescription(pendingAction);

  /** 关闭图谱后把焦点交还编辑器：图谱只是同一窗口里的另一种界面，不是模态框。 */
  const focusEditor = useCallback(() => {
    requestAnimationFrame(() => {
      const access = getRendererPorts();
      if (access.status === "available") access.ports.focus();
    });
  }, [getRendererPorts]);

  /**
   * 收起侧栏后把焦点交还编辑器，返回**是否真的交了出去**。
   *
   * 欢迎页没有挂载渲染器（`editor-not-mounted`）时返回 false：播报区会回落到刚挂载的左缘把手，
   * 焦点不能停在 body（§9）。
   */
  const restoreEditorFocus = useCallback(() => {
    const access = getRendererPorts();
    if (access.status !== "available") {
      return false;
    }
    access.ports.focus();
    const content = document.querySelector<HTMLElement>("[data-sidebar-editor-region] .cm-content");
    if (content && document.activeElement !== content) content.focus({ preventScroll: true });
    return !!content && document.activeElement === content;
  }, [getRendererPorts]);

  const handleReturnToDocument = useCallback(() => {
    closeGraph();
  }, [closeGraph]);

  // 关闭图谱（返回按钮或 Mod-Alt-G）后把焦点交还编辑器：图谱只是同一窗口里的另一种界面。
  const wasGraphOpen = useRef(graphOpen);
  useEffect(() => {
    if (wasGraphOpen.current && !graphOpen) focusEditor();
    wasGraphOpen.current = graphOpen;
  }, [focusEditor, graphOpen]);

  /**
   * 打开图谱里的文档。
   *
   * 用户可能在丢弃确认里点「取消」：这时前台文档没变，必须留在图谱，
   * 不能因为一次未发生的导航把界面切走。
   */
  const handleOpenGraphDocument = useCallback(
    async (path: string) => {
      const before = runtime.document.getSnapshot().filePath;
      try {
        await openDocumentFromTree(path);
      } catch {
        showToast(t("graph.openSourceFailed"));
        return;
      }
      const after = runtime.document.getSnapshot().filePath;
      if (!after) return;
      const reachedTarget = normalizePath(after) === normalizePath(path);
      if (!reachedTarget && after === before) return;
      closeGraph();
    },
    [closeGraph, openDocumentFromTree, showToast, t],
  );

  const handleOpenGraphSourceLine = useCallback(
    async (location: ReferenceLocation) => {
      const before = runtime.document.getSnapshot().filePath;
      try {
        await openDocumentAtSourceLine(location);
      } catch {
        showToast(t("graph.openSourceFailed"));
        return;
      }
      const after = runtime.document.getSnapshot().filePath;
      if (!after) return;
      const reachedTarget = normalizePath(after) === normalizePath(location.sourcePath);
      if (!reachedTarget && after === before) return;
      closeGraph();
    },
    [closeGraph, openDocumentAtSourceLine, showToast, t],
  );

  // Web/Vite 预览没有原生独立子窗口，保留内嵌设置页只作为开发 fallback；桌面端走 Tauri 原生设置子窗口。
  if (isSettingsOpen) {
    return (
      <main className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-[var(--theme-bg)]">
        <Suspense fallback={null}>
          <SettingsPage
            surface="main"
            showTitleHeader={!shouldShowOverlayTitleBar}
            titleBar={
              <AppTitleBar
                title={t("settings.title")}
                isVisible={shouldShowOverlayTitleBar}
                hasWindowControlsInset
                titleAlign="center"
                variant="main-editor"
                className="bg-[var(--theme-bg)]"
              />
            }
            onApplyUpdate={() => void runEditorUpdateAction()}
          />
        </Suspense>
      </main>
    );
  }

  return (
    <main className="relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-[var(--theme-bg)]">
      {/* 光晕折射目标只覆盖主工作区内容，避开弹窗层与 Toast */}
      <div
        ref={mainBeam.contentRef}
        data-ai-refraction-target=""
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {/* 左侧抽屉/分栏侧边栏（包含文件树、大纲与文档模式栏） */}
        <AppSidebar
          fileService={fileService}
          sidebarWidth={sidebarWidth}
          shouldShowOverlayTitleBar={shouldShowOverlayTitleBar}
          isPendingCollapse={isSidebarPendingCollapse}
          findShortcut={
            resolveDesktopShortcuts(settings.shortcuts, runtime.keymaps.list()).occupied.find(
              (shortcut) => shortcut.commandId === "editor.find",
            )?.key
          }
        />

        {/* 侧边栏宽度调节器（含拖拽虚线预览与指针跟踪） */}
        {isSidebarVisible ? (
          <SidebarResizer
            width={sidebarWidth}
            onCommitWidth={setSidebarWidth}
            onCollapsePreviewChange={setIsSidebarPendingCollapse}
            onCollapse={() => {
              setIsSidebarPendingCollapse(false);
              // 拖破 <140px 的折叠：指针就在侧栏边缘，走与按钮/快捷键相同的收起表现（§5.2.1）。
              setSidebarVisible(false, "resizer");
            }}
          />
        ) : null}

        {/* 主编辑工作区 */}
        <section
          data-sidebar-editor-region=""
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--theme-surface)]"
          aria-label={t("sidebar.editorAria")}
          // 窄窗抽屉是模态形态：遮罩拦指针的同时必须拦焦点，否则 Tab 会穿到顶栏与编辑器。
          inert={isSidebarDrawerOpen}
          aria-hidden={isSidebarDrawerOpen || undefined}
        >
          {/* 编辑区窗口顶部标题栏（单行 40px 无硬框；墨点仅在未保存时显示，含文件名与未保存标记） */}
          <AppTitleBar
            title={
              graphOpen
                ? t("graph.title")
                : snapshot.filePath?.split(/[\\/]/u).pop() || APP_DISPLAY_NAME
            }
            isDirty={!graphOpen && snapshot.isDirty}
            titleActions={
              editLocked && !graphOpen && !openedAsset ? <DocumentUnlockButton /> : null
            }
            isVisible={shouldShowOverlayTitleBar}
            hasWindowControlsInset={!isSidebarVisible}
            titleAlign="center"
            variant="main-editor"
            leftActions={
              // 折叠态不再渲染「显示侧栏」图标：折叠后鼠标入口只有一个 —— 窗口左缘的把手
              // （§1.3）。顶栏左侧只剩 76px 交通灯安全区，不再并置第二颗展开按钮。
              graphOpen || !isSidebarVisible ? undefined : <TitleBarSidebarCollapseButton />
            }
            actions={
              graphOpen ? (
                <GraphTitleBarActions onBack={handleReturnToDocument} />
              ) : (
                <EditorTitleBarControls />
              )
            }
            className="bg-[var(--theme-surface)]"
          />

          {!shouldShowOverlayTitleBar ? (
            <div
              data-testid="native-title-bar-actions"
              className="flex h-10 shrink-0 items-center justify-end bg-[var(--theme-surface)] pr-2"
            >
              <EditorOverflowMenu />
            </div>
          ) : null}

          {/* 侧栏收起状态下的左边缘快捷悬浮展开按钮 */}
          {/* 左缘把手：常驻挂载、按 isCollapsed 自己决定何时卸载，
              展开时才能播 100ms 淡出（§8.1）。 */}
          <CollapsedSidebarReveal
            hasTitleBar={shouldShowOverlayTitleBar}
            isCollapsed={!isSidebarVisible}
            onReveal={() => setSidebarVisible(true, "reveal")}
          />

          {/* 核心视图区域：未打开文档欢迎页、CodeMirror 编辑器、图片资源预览与加载状态 */}
          <div
            data-sidebar-flip-content
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            {/* 顶部 16px 柔和渐隐遮罩：配合无 border-b 的 40px 顶栏，使正文上滚自然隐入顶栏下方而不拦截指针 */}
            {shouldShowOverlayTitleBar ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-[15] h-4 bg-[linear-gradient(to_bottom,var(--theme-surface)_0%,transparent_100%)]"
              />
            ) : null}
            {/* 图谱占据主区域时编辑器保持挂载（滚动位置与选区不丢），但退出 Tab 序列。
                `relative z-0` 把 CodeMirror 自己的 z-index 关进独立层叠上下文：
                编辑器内部有 z-index: 16 的层，不隔离会把图谱压到正文下面。 */}
            <div
              className="relative z-0 flex min-h-0 flex-1 flex-col overflow-hidden"
              inert={graphOpen}
              aria-hidden={graphOpen || undefined}
            >
              <DraftRecoveryBanner
                draftInfo={pendingDraft}
                onRestore={() => {
                  if (pendingDraft) {
                    const { cursorOffset, restored } = restorePendingDraft(pendingDraft);
                    if (!restored) return;
                    // 文档模型已把偏移夹取到合法区间；这里只负责写入选区，
                    // 不自行判断边界（光标语义归文档模型所有）。
                    // `undefined` 表示草稿没记录光标（旧会话 / 退出时编辑器未挂载），
                    // 此时保留文档模型默认光标，不伪造一个位置。
                    const access = getRendererPorts();
                    if (cursorOffset !== undefined && access.status === "available") {
                      access.ports.setSelection(cursorOffset, cursorOffset);
                    }
                    setPendingDraft(null);
                  }
                }}
                onDiscard={() => {
                  if (pendingDraft) {
                    void discardPendingDraft(pendingDraft.draftId);
                    setPendingDraft(null);
                  }
                }}
              />

              {!hasActiveDocument && !openedAsset ? (
                <WelcomeState
                  recentFiles={getRecentFiles()}
                  logoSrc="/logo.png"
                  onNewDocument={() => void dispatchCommand("file.new")}
                  onOpenDocument={() => void dispatchCommand("file.open")}
                  onOpenFolder={() => void dispatchCommand("file.openFolder")}
                  onOpenRecent={(path) => void openRecentFile(path)}
                />
              ) : (
                <>
                  {hasActiveDocument ? (
                    <DesktopCodeMirrorEditor
                      hidden={openedAsset !== null}
                      externalPlugins={externalPlugins}
                      onRendererPortsChange={(ports) => {
                        setPluginPorts(ports);
                        onRendererPortsChange?.(ports);
                      }}
                      showToast={showToast}
                    />
                  ) : null}
                  {openedAsset ? (
                    <div className="absolute inset-0 z-[5] flex min-h-0 flex-col">
                      <AssetPreview
                        asset={openedAsset}
                        resolveAssetSrc={toAssetUrl}
                        onBack={closeAssetPreview}
                      />
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {/*
              听写运行宿主：只在「有活动正文文档 + 非资源预览 + 平台支持 + 设置已开启」时挂载。
              它自己渲染底部浮条（portal 到 data-dictation-overlay-root），因此不占布局。
            */}
            {hasActiveDocument &&
            openedAsset === null &&
            settings.dictation.enabled &&
            isDictationPlatformSupported() ? (
              <Suspense fallback={null}>
                <DictationRuntimeHost config={settings.dictation} />
              </Suspense>
            ) : null}

            {/*
              听写预览的非阻塞挂载点：位于正文区域之上、弹窗之下。
              不能对宿主加 aria-hidden：错误态「打开系统设置 / 打开设置」是可聚焦按钮，
              祖先 aria-hidden 会把整个浮条子树从无障碍树隐藏；纯装饰元素各自标注即可。
            */}
            <div
              data-dictation-overlay-root
              className="pointer-events-none absolute inset-0 z-[20]"
            />

            {/* 主编辑区图谱：与 AssetPreview 同一模式，覆盖编辑器但不卸载它。 */}
            {graphOpen ? (
              <div className="absolute inset-0 z-[6] flex min-h-0 flex-col">
                <Suspense
                  fallback={<div className="flex min-h-0 flex-1 bg-[var(--theme-surface)]" />}
                >
                  <ReferenceGraphSurface
                    indexStore={referenceIndexStore}
                    onOpenDocument={(path) => void handleOpenGraphDocument(path)}
                    onOpenSourceLine={(location) => void handleOpenGraphSourceLine(location)}
                    onReturn={handleReturnToDocument}
                    showHeader={!shouldShowOverlayTitleBar}
                  />
                </Suspense>
              </div>
            ) : null}

            {/* 异步动作加载中指示浮层 */}
            {pendingAction ? (
              <EditorLoadingState
                title={t("loading.title")}
                description={pendingActionDescription}
                ariaLabel={pendingAction}
                isOverlay
              />
            ) : null}
          </div>
        </section>
      </div>

      {/* 收起的礼貌播报 + 焦点交还（§9）：收起不再播飞行动效，只剩这两件事 */}
      <SidebarCollapseAnnouncer onRestoreEditorFocus={restoreEditorFocus} />

      {/* 全局模态弹窗层（操作确认、命令面板 Cmd+K、MDX 组件、表格插入） */}
      <DesktopModals />

      {/* 全局顶部通知浮层 */}
      <EditorToast toast={toast} />
      <p role="status" className="sr-only" data-testid="document-lock-announcement">
        {lockAnnouncement}
      </p>

      {showMainBeamOverlay ? (
        <Suspense fallback={null}>
          <AiActivationBeamOverlay
            trigger={mainBeam.trigger}
            cancelToken={mainBeam.cancelToken}
            theme={beamTheme}
            refractionTargetRef={mainBeam.contentRef}
            debugLabel={import.meta.env.DEV ? "main" : undefined}
            onBackdropUpload={import.meta.env.DEV ? mainBeam.handleBackdropUpload : undefined}
            onContextLost={import.meta.env.DEV ? mainBeam.handleContextLost : undefined}
            onFirstFrame={import.meta.env.DEV ? mainBeam.handleFirstFrame : undefined}
            onPerfReport={import.meta.env.DEV ? mainBeam.handlePerfReport : undefined}
            onComplete={mainBeam.handleComplete}
          />
        </Suspense>
      ) : null}
    </main>
  );
}
