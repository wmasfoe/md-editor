import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createDocumentState,
  isDiscardProtectionRequired,
  switchEditorModeSafely,
  type DocumentState,
} from "@md-editor/core";
import {
  createAiSuggestionRequestController,
  EditorUiProvider,
  AssetPreview,
  useEditorUiState,
  useEditorUiActions,
} from "@md-editor/app-ui";
import { getAiCompletionReadiness } from "@md-editor/ai";
import { type CodeMirrorEditorPorts } from "@md-editor/editor";
import { createMermaidGraphicalEditorRequest } from "@md-editor/syntax-plugins";
import { configureI18n, useTranslation, changeLanguage } from "@md-editor/i18n";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import { WebRecoveryCopies } from "./components/WebRecoveryCopies";
import type { RecoveryCopy } from "./lib/web-recovery";
import { WebHeader } from "./components/WebHeader";
import { WebEditor } from "./components/WebEditor";
import { WebSidebar } from "./components/WebSidebar";
import { SidebarResizer, SIDEBAR_DEFAULT_WIDTH } from "./components/SidebarResizer";
import { CollapsedSidebarReveal } from "./components/CollapsedSidebarReveal";
import { WebSettingsDialog } from "./components/WebSettingsDialog";
import { getShowcaseMarkdown } from "./presets/showcase";
import { exportMarkdown, copyMarkdown } from "./lib/export-helper";
import {
  loadSavedDraft,
  loadWebSettings,
  saveDraft,
  saveWebSettings,
  type WebSettings,
  type WebTheme,
} from "./lib/web-settings";
import { applyDesktopTheme } from "./lib/theme-manager";
import { bindWebKeyboardShortcuts } from "./lib/keyboard-shortcuts";
import { WebDocumentSession } from "./lib/web-document-session";
import { webFileSystem } from "./lib/web-file-system";
import { useImagePaste } from "./lib/use-image-paste";

// Markdown lint 的诊断文案按 `document.documentElement.lang` 选择语言，
// 因此本应用需要 i18n 在切换语言时同步该属性（库默认不碰宿主全局 DOM）。
// 放在 App 而非入口：入口若静态 import i18n，会把四份语言包拉进启动路径。
configureI18n({ syncDocumentLang: true });

let webSuggestionSequence = 0;

export function App() {
  const [settings, setSettings] = useState<WebSettings>(() => loadWebSettings());
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // 初始化 DocumentState
  const initialMarkdown = useMemo(() => {
    return loadSavedDraft() || getShowcaseMarkdown(settings.language);
  }, [settings.language]);

  const [documentState] = useState<DocumentState>(() =>
    createDocumentState({ markdown: initialMarkdown }),
  );

  const [currentMarkdown, setCurrentMarkdown] = useState(initialMarkdown);

  const toastTimerRef = useRef<NodeJS.Timeout | null>(null);
  const showToast = useCallback((msg: string | null) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToastMessage(msg);
    if (msg) {
      toastTimerRef.current = setTimeout(() => {
        setToastMessage(null);
      }, 3000);
    }
  }, []);

  // 监听多语言设置
  useEffect(() => {
    changeLanguage(settings.language);
  }, [settings.language]);

  // 复用桌面端真实主题 CSS 变量与色彩模式
  useEffect(() => {
    return applyDesktopTheme(settings);
  }, [settings]);

  return (
    <EditorUiProvider markdown={currentMarkdown} showToast={showToast}>
      <MainWebEditorApp
        settings={settings}
        setSettings={setSettings}
        documentState={documentState}
        currentMarkdown={currentMarkdown}
        setCurrentMarkdown={setCurrentMarkdown}
        toastMessage={toastMessage}
        showToast={showToast}
      />
    </EditorUiProvider>
  );
}

interface MainWebEditorAppProps {
  settings: WebSettings;
  setSettings: React.Dispatch<React.SetStateAction<WebSettings>>;
  documentState: DocumentState;
  currentMarkdown: string;
  setCurrentMarkdown: (val: string) => void;
  toastMessage: string | null;
  showToast: (msg: string | null) => void;
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function MainWebEditorApp({
  settings,
  setSettings,
  documentState,
  currentMarkdown,
  setCurrentMarkdown,
  toastMessage,
  showToast,
}: MainWebEditorAppProps) {
  const { t } = useTranslation();
  const { outline, activeOutlineId } = useEditorUiState();
  const { jumpToTocItem } = useEditorUiActions();

  const [mode, setMode] = useState<"wysiwyg" | "source">("wysiwyg");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [ports, setPorts] = useState<CodeMirrorEditorPorts | null>(null);
  const portsRef = useRef<CodeMirrorEditorPorts | null>(null);
  portsRef.current = ports;
  const aiRequestController = useMemo(() => createAiSuggestionRequestController(), []);

  // 卸载时中止并作废当前 AI 请求，避免迟到响应写入已销毁的编辑器。
  useEffect(() => () => aiRequestController.cancelActive(), [aiRequestController]);

  // 文件系统与工作区状态
  const [copies, setCopies] = useState<RecoveryCopy[]>([]);
  const session = useMemo(
    () => new WebDocumentSession(documentState, webFileSystem, setCopies),
    [documentState],
  );
  useEffect(
    () => () => {
      session.cancelChoice();
    },
    [session],
  );
  const [folder, setFolder] = useState<MarkdownFolder | null>(() =>
    webFileSystem.getOpenedFolder(),
  );
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [openedAsset, setOpenedAsset] = useState<{ name: string; url: string } | null>(null);

  // 侧栏状态
  const [isSidebarVisible, setIsSidebarVisible] = useState(
    typeof window !== "undefined" ? window.innerWidth >= 960 : true,
  );
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);

  // 监听文档状态变更
  useEffect(() => {
    const unsubscribe = documentState.subscribeTransitions((event) => {
      const snap = documentState.getSnapshot();
      setCurrentMarkdown(snap.markdown);
      setMode(snap.mode);
      setActiveFilePath(snap.filePath);
      setIsDirty(isDiscardProtectionRequired(snap));
      if (event.transition.kind === "content" && !snap.filePath) saveDraft(snap.markdown);
    });
    return () => unsubscribe();
  }, [documentState, setCurrentMarkdown]);

  // 监听异步资源图片缓存就绪事件，触发视图与测量刷新
  const [, setAssetRevision] = useState(0);
  useEffect(() => {
    return webFileSystem.onAssetCacheChange(() => {
      setAssetRevision((v) => v + 1);
      ports?.requestMeasure();
    });
  }, [ports]);

  // 监听工作区目录文件树变更（粘贴图片、落盘、新建、删除等触发的重新扫描）
  useEffect(() => {
    return webFileSystem.onFolderChange((nextFolder) => {
      setFolder(nextFolder);
    });
  }, []);

  // 图片复制粘贴与拖拽落盘系统
  useImagePaste({
    ports,
    showToast,
  });

  // 编辑器模式切换
  const handleChangeMode = useCallback(
    (newMode: "wysiwyg" | "source") => {
      if (ports) {
        ports.flushPendingEdits?.();
        const res = switchEditorModeSafely(documentState, newMode, {
          operationId: `web:mode:${Date.now()}`,
          renderer: ports.mode,
          origin: { kind: "command", commandId: "view.toggleSource" },
        });
        if (!res.ok) {
          showToast(res.message);
          return;
        }
      }
      setMode(newMode);
    },
    [ports, documentState, showToast],
  );

  // 切换主题
  const handleToggleTheme = () => {
    const nextTheme: WebTheme = settings.theme === "dark" ? "light" : "dark";
    const nextSettings: WebSettings = { ...settings, theme: nextTheme };
    setSettings(nextSettings);
    saveWebSettings(nextSettings);
  };

  const handleOpenFolder = useCallback(async () => {
    try {
      if (await session.open({ kind: "folder" })) {
        setIsSidebarVisible(true);
        setOpenedAsset(null);
      }
    } catch (err: unknown) {
      showToast(getErrorMessage(err) || t("web.header.openFolderFailed"));
    }
  }, [session, showToast, t]);

  const handleRefreshFolder = useCallback(async () => {
    try {
      await webFileSystem.refreshDirectory(session.beginChoice());
    } catch (err: unknown) {
      showToast(getErrorMessage(err) || t("web.header.refreshTreeFailed"));
    }
  }, [session, showToast, t]);

  const handleReopenBlocked = useCallback(() => {
    showToast(t("web.header.reopenNewerInput"));
  }, [showToast, t]);

  const handleOpenSingleFile = useCallback(async () => {
    try {
      if (await session.open({ kind: "single" }, handleReopenBlocked)) setOpenedAsset(null);
    } catch (err: unknown) {
      showToast(getErrorMessage(err) || t("web.header.openFileFailed"));
    }
  }, [session, handleReopenBlocked, showToast, t]);

  const handleOpenFile = useCallback(
    async (path: string) => {
      try {
        if (await session.open({ kind: "tree", path }, handleReopenBlocked)) setOpenedAsset(null);
      } catch (err: unknown) {
        showToast(getErrorMessage(err) || t("web.header.readFileFailed"));
      }
    },
    [session, handleReopenBlocked, showToast, t],
  );

  // 点击打开图片资源预览
  const handleOpenAsset = useCallback(
    async (path: string) => {
      const current = session.beginChoice();
      const fileName = path.split("/").pop() || "Image";
      const assetUrl = await webFileSystem.getAssetUrl(path);
      if (!current()) return;
      setOpenedAsset({
        name: fileName,
        url: assetUrl ?? path,
      });
    },
    [session],
  );

  const handleNewDraft = useCallback(() => {
    if (session.newDraft("# Untitled\n\n", "file.newDraft")) setOpenedAsset(null);
  }, [session]);

  const handleSave = useCallback(async () => {
    try {
      portsRef.current?.flushPendingEdits();
      await session.save();
    } catch (err: unknown) {
      showToast(t("toasts.saveFailed", { error: getErrorMessage(err) }));
    }
  }, [session, showToast, t]);

  // 新建文件或文件夹
  const handleCreateItem = useCallback(
    async (parentPath: string, name: string, kind: "markdown" | "directory") => {
      try {
        if (await session.createItem(parentPath, name, kind)) setOpenedAsset(null);
      } catch (err: unknown) {
        showToast(t("fileTree.errors.createFailed", { error: getErrorMessage(err) }));
      }
    },
    [session, showToast, t],
  );

  // 文件与目录都在菜单入口提示，不让用户先输入无法提交的新名称。
  const handleRenameItem = useCallback(
    async (node: MarkdownFileTreeNode) => {
      try {
        await session.rename(node.path);
      } catch (error) {
        showToast(getErrorMessage(error));
      }
    },
    [session, showToast],
  );

  // 删除文件或目录
  const handleDeleteItem = useCallback(
    async (node: MarkdownFileTreeNode) => {
      try {
        if (await session.delete(node.path)) setOpenedAsset(null);
      } catch (err: unknown) {
        showToast(t("fileTree.errors.deleteFailed", { error: getErrorMessage(err) }));
      }
    },
    [session, showToast, t],
  );

  // 导出 Markdown 文件
  const handleExport = useCallback(() => {
    const filename = activeFilePath ? activeFilePath.split("/").pop()! : "inkpoint-document.md";
    exportMarkdown(currentMarkdown, filename);
    showToast(t("toasts.exportedDoc", { filename }));
  }, [activeFilePath, currentMarkdown, showToast, t]);

  // 复制 Markdown 到剪贴板
  const handleCopy = async () => {
    const ok = await copyMarkdown(currentMarkdown);
    if (ok) {
      setIsCopied(true);
      showToast(t("toasts.copySuccess"));
      setTimeout(() => setIsCopied(false), 2000);
    } else {
      showToast(t("toasts.copyFailed"));
    }
  };

  // 重置为默认展示文档
  const handleReset = () => {
    if (session.newDraft(getShowcaseMarkdown(settings.language), "web.reset")) {
      setOpenedAsset(null);
      showToast(t("toasts.demoReset"));
    }
  };

  // 触发 AI 智能续写
  const handleTriggerAi = async () => {
    const readiness = getAiCompletionReadiness(settings.ai, "continuation", { allowLocal: false });
    if (readiness) {
      showToast(readiness);
      setIsSettingsOpen(true);
      return;
    }
    if (!ports) {
      showToast(t("toasts.editorInitializing"));
      return;
    }

    const requestDocument = documentState.getSnapshot();
    const request = aiRequestController.begin(ports, requestDocument);
    const selection = request.selection;
    const cursorPos = selection.from;
    const before = requestDocument.markdown.slice(0, cursorPos);
    const after = requestDocument.markdown.slice(cursorPos);
    const isCurrent = () =>
      aiRequestController.isCurrent(request, portsRef.current, documentState.getSnapshot());

    showToast(t("toasts.aiThinking"));

    try {
      const { webAiService } = await import("./lib/web-ai-service");
      if (!isCurrent()) return;
      const result = await webAiService.continueWriting(
        settings.ai,
        {
          before,
          after,
          selectedText: selection.text,
          mode: requestDocument.mode,
        },
        { isGhostText: false, signal: request.signal },
      );

      if (!isCurrent()) {
        return;
      }
      if (!result.continuation) {
        showToast(t("toasts.aiNoSuggestion"));
        return;
      }
      webSuggestionSequence += 1;
      ports.showSuggestion({
        items: [
          {
            id: `web-continuation-${webSuggestionSequence}`,
            from: cursorPos,
            to: cursorPos,
            text: result.continuation,
          },
        ],
        activeIndex: 0,
        labels: {
          accept: t("editor.suggestion.accept"),
          dismiss: t("editor.suggestion.dismiss"),
        },
      });
      showToast(t("toasts.aiSuggestionGenerated"));
    } catch (err) {
      if (!isCurrent()) {
        return;
      }
      console.error(err);
      showToast(t("toasts.aiRequestFailed"));
    }
  };

  const handleTriggerAiRef = useRef(handleTriggerAi);
  handleTriggerAiRef.current = handleTriggerAi;

  // 绑定全局键盘快捷键
  useEffect(() => {
    return bindWebKeyboardShortcuts({
      onToggleSidebar: () => {
        setIsSidebarVisible((prev) => !prev);
      },
      onOpenSettings: () => {
        setIsSettingsOpen(true);
      },
      onSave: () => {
        void handleSave();
      },
      onExport: handleExport,
      onNewDocument: handleNewDraft,
      onOpenDocument: () => {
        void handleOpenSingleFile();
      },
      onOpenFolder: () => {
        void handleOpenFolder();
      },
      onTriggerAi: () => {
        void handleTriggerAiRef.current();
      },
      onCloseOverlay: () => {
        if (isSettingsOpen) {
          setIsSettingsOpen(false);
        } else {
          ports?.dismissSuggestion();
        }
      },
    });
  }, [
    mode,
    isSettingsOpen,
    ports,
    handleSave,
    handleExport,
    handleNewDraft,
    handleOpenSingleFile,
    handleOpenFolder,
    handleChangeMode,
  ]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--theme-bg)] text-[var(--theme-text)]">
      {/* 顶部导航栏 */}
      <WebHeader
        theme={settings.theme}
        isSidebarVisible={isSidebarVisible}
        activeFilePath={activeFilePath}
        isDirty={isDirty}
        mode={mode}
        isCopied={isCopied}
        onToggleSidebar={() => setIsSidebarVisible((prev) => !prev)}
        onToggleMode={handleChangeMode}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onTriggerAi={() => void handleTriggerAi()}
        onCopy={handleCopy}
        onExport={handleExport}
        onInsertDiagram={
          ports && settings.plugins.enabled["markdown.mermaid"] !== false
            ? (type) =>
                ports.openGraphicalCodeBlockEditor(createMermaidGraphicalEditorRequest(type))
            : undefined
        }
      />

      {/* 主工作区（左侧栏 + 拖拽调宽 + 编辑器） */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧可折叠侧边栏 */}
        <WebSidebar
          isVisible={isSidebarVisible}
          sidebarWidth={sidebarWidth}
          folder={folder}
          activeFilePath={activeFilePath}
          mode={mode}
          outline={outline}
          activeOutlineId={activeOutlineId}
          onSelectOutlineItem={jumpToTocItem}
          onChangeMode={handleChangeMode}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onCloseSidebar={() => setIsSidebarVisible(false)}
          onOpenFile={(path) => void handleOpenFile(path)}
          onOpenAsset={(path) => void handleOpenAsset(path)}
          onOpenFolder={() => void handleOpenFolder()}
          onOpenSingleFile={() => void handleOpenSingleFile()}
          onNewDraft={handleNewDraft}
          onRefreshFolder={() => void handleRefreshFolder()}
          onCreateItem={handleCreateItem}
          onRenameItem={handleRenameItem}
          onDeleteItem={handleDeleteItem}
        />

        {/* 侧栏调宽手柄 */}
        {isSidebarVisible ? (
          <SidebarResizer
            width={sidebarWidth}
            onCommitWidth={setSidebarWidth}
            onCollapse={() => setIsSidebarVisible(false)}
          />
        ) : null}

        {/* 从文件树按 Tab 可先到达恢复入口，避免进入编辑器后触发缩进。 */}
        {(toastMessage || copies.length > 0) && (
          <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col items-center gap-2">
            {toastMessage && (
              <div
                role="status"
                className="max-w-full rounded-xl bg-[var(--theme-surface)] px-4 py-2 text-xs font-medium text-[var(--theme-title)] shadow-[var(--theme-shadow)] [overflow-wrap:anywhere]"
              >
                {toastMessage}
              </div>
            )}
            {copies.length > 0 && <WebRecoveryCopies copies={copies} />}
          </div>
        )}

        {/* 编辑区 */}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--theme-surface)]">
          {/* 侧栏收起悬浮唤起手柄 */}
          {!isSidebarVisible && (
            <CollapsedSidebarReveal onReveal={() => setIsSidebarVisible(true)} />
          )}

          {/* 图片资源预览 或 CodeMirror 编辑器 */}
          {openedAsset ? (
            <div className="absolute inset-0 z-10 flex min-h-0 flex-col">
              <AssetPreview
                asset={{ name: openedAsset.name, path: openedAsset.url }}
                resolveAssetSrc={(p) => webFileSystem.resolveImageSrc(p, null)}
                onBack={() => setOpenedAsset(null)}
              />
            </div>
          ) : (
            <WebEditor
              document={documentState}
              settings={settings}
              activeFilePath={activeFilePath}
              onRendererPortsChange={setPorts}
            />
          )}
        </main>
      </div>

      {/* 设置面板 */}
      <WebSettingsDialog
        open={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onSaveSettings={(newSettings) => {
          setSettings(newSettings);
          saveWebSettings(newSettings);
          showToast(t("settings.saveSuccessToast"));
        }}
        mode={mode}
        onChangeMode={handleChangeMode}
        onExport={handleExport}
        onCopy={handleCopy}
        isCopied={isCopied}
        onReset={handleReset}
      />
    </div>
  );
}
