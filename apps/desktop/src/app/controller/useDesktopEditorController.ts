import { useCallback, useEffect, useMemo, useRef } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "@md-editor/i18n";
import type { CommandContext, EditorActionHandlers, EditorMode } from "@md-editor/core";
import type { RuntimeFileService } from "@md-editor/file-system";
import { useDocumentSnapshot } from "../document-store";
import { useAppSettings } from "../settings-context";
import {
  ensureStyleCloudConsent,
  getStyleProfileForRequest,
} from "../ai/style-learning/style-profile-request";
import { toGrammarSuggestionItems } from "../ai/grammar-suggestion-items";
import { showHostContinuationSuggestion, showHostSuggestion } from "../ai/suggestion-origins";
import { bindDesktopMenuCommands, bindRuntimeKeyboardShortcuts } from "../events/command-bindings";
import { bindRecentFileMenuEvents } from "../events/recent-file-events";
import { bindBrowserDirtyDocumentGuard, bindTauriCloseGuard } from "../events/window-guards";
import { inspectLocalLinkTarget, openExternalTarget } from "../../desktop/link-service";
import { openAboutWindowWithToast } from "../../desktop/about-window";
import { areDocumentPathsEquivalent } from "../../desktop/file-adapter";
import { listenToDesktopFileOpens } from "../../desktop/file-open-events";
import { APP_DISPLAY_NAME } from "../../lib/app-name";
import { isExternalSchemeLink, isHttpLink, splitLinkHref } from "@md-editor/file-system";
import { mdxComponents, runtime } from "../runtime/editor-runtime";
import { useDocumentSourceNavigation } from "./use-document-source-navigation";
import { recentFilesStore } from "./recent-files-store";
import { desktopAiService } from "../ai/desktop-ai-service.ts";
import { isDiscardProtectionRequired } from "@md-editor/core";
import { checkPendingDraft } from "./session-controller";
import {
  copyDocumentAsHtml,
  exportDocumentAsHtml,
  exportDocumentAsPdf,
  resolveExportStyling,
} from "./export-controller";
import { useDocumentActionsController } from "./useDocumentActionsController";
import {
  cjkTypographyNoticeKey,
  confirmCjkTypographyPreview,
  requestCjkTypographyPreview,
} from "../typography/cjk-typography";
import { useCjkTypographyStore } from "../stores/cjk-typography-store";
import {
  createAiSuggestionRequestController,
  useEditorUiActions,
  type AiSuggestionRequest,
  type HostCommandActionHandlers,
} from "@md-editor/app-ui";

import { useConfirmationStore } from "../stores/confirmation-store";
import { type PendingBlockInsertion, useDocumentUiStore } from "../stores/document-ui-store";
import { recordModeMenuChecked } from "../stores/mode-menu-store";
import { useFileActionStore } from "../stores/file-action-store";
import {
  beginWorkspaceNavigation,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  ownsWorkspaceNavigation,
  prepareWorkspaceImageRefresh,
  useFileTreeStore,
} from "../stores/file-tree-store";
import { bindFolderWatchReactions } from "./bind-folder-watch-reactions";
import {
  closeInvalidatedConflictReview,
  conflictReviewTargetsDocument,
  loadDiskVersion,
} from "./document-disk-sync";
import { desktopDiskSyncPorts } from "./desktop-disk-sync-ports";
import { useDocumentWatcher } from "./use-document-watcher";
import { useExternalConflictStore } from "../stores/external-conflict-store";
import { NARROW_SIDEBAR_MEDIA_QUERY } from "../../components/AppSidebar/sidebar-reveal-geometry";
import { setSidebarVisible, toggleSidebarVisible } from "./sidebar-visibility";
import { isUpdateActionBusy, shouldShowEditorUpdateAction } from "../updates/update-status";
import { listenUpdateCommands } from "../updates/update-bridge";
import type { DesktopEditorActions } from "../context/DesktopEditorActionsContext";
import type { ToastAction } from "../stores/toast-store";
import { dispatchDiagramCommand } from "./diagram-commands";
import { getBlockInsertionReadOnlyNotice } from "./block-insertion-feedback";
import { LOCK_DOCUMENT, UNLOCK_DOCUMENT } from "../runtime/document-lock-commands";
import { useDocumentEditLock, withDocumentLockCommands } from "./use-document-edit-lock";
import type { WorkspaceFolderRefreshProof } from "../runtime/workspace-operations";

export interface UseDesktopEditorControllerInput {
  readonly fileService: RuntimeFileService;
  readonly showToast: (message: string | null, action?: ToastAction, durationMs?: number) => void;
}

export function useDesktopEditorController({
  fileService,
  showToast,
}: UseDesktopEditorControllerInput): DesktopEditorActions {
  const {
    settings,
    updateStatus,
    openSettings,
    relaunchUpdate,
    downloadUpdate,
    applyDownloadedUpdate,
  } = useAppSettings();
  const snapshot = useDocumentSnapshot();
  const { t, i18n } = useTranslation();
  const { getRendererPorts, jumpToMarkdownFragment } = useEditorUiActions();
  const setDocumentEditLocked = useDocumentEditLock(getRendererPorts, showToast);

  // 用户主动发起的本地推理失败时按结构化错误码处理：缺少/损坏/不兼容运行时引导到 AI 设置页卡片，
  // 绝不自动下载运行时；错误提示与设置页导航按需加载，避免压入首屏启动包。
  const showAiRequestError = useCallback(
    (error: unknown, fallbackMessage = "AI 请求失败。") => {
      const translate = (key: string) => (t as unknown as (key: string) => string)(key);
      import("../ai/local-ai-request-error")
        .then(({ presentAiRequestError }) =>
          presentAiRequestError(error, { translate, showToast, openSettings }, fallbackMessage),
        )
        .catch((loadError: unknown) => {
          console.debug("[ai] load local ai request error presenter failed:", loadError);
          showToast(fallbackMessage);
        });
    },
    [openSettings, showToast, t],
  );

  const requestConfirmation = useConfirmationStore((state) => state.requestConfirmation);
  const hasPendingConfirmation = useConfirmationStore((state) => state.hasPendingConfirmation);
  const setHasActiveDocument = useDocumentUiStore((state) => state.setHasActiveDocument);
  const setOpenedAsset = useDocumentUiStore((state) => state.setOpenedAsset);
  const openAssetPath = useDocumentUiStore((state) => state.openAssetPath);
  const runFileAction = useFileActionStore((state) => state.runFileAction);
  const refreshFolderForDocumentPathWithService = useFileTreeStore(
    (state) => state.refreshFolderForDocumentPath,
  );
  const refreshFolderForDocumentPath = useCallback(
    (documentPath: string, proof?: WorkspaceFolderRefreshProof) =>
      refreshFolderForDocumentPathWithService(fileService, documentPath, proof),
    [fileService, refreshFolderForDocumentPathWithService],
  );
  const docActions = useDocumentActionsController({
    enableMarkdownLint: settings.editor?.enableMarkdownLint,
    fileService,
    getRendererPorts,
    refreshFolderForDocumentPath,
    requestConfirmation,
    runFileAction,
    setHasActiveDocument,
    setOpenedAsset,
    showToast,
  });
  const {
    checkLinks,
    createNewDocument,
    ensureDiscardAllowed,
    openDocument,
    openDocumentFromTree,
    openFolder,
    openRecentDocument,
    openRecentFile,
    openWorkspaceDocumentAtPath,
    replaceDocument,
    saveDocument,
    saveForImageInsertion,
    switchMode: switchDocumentMode,
  } = docActions;

  const switchMode = useCallback(
    async (mode: EditorMode): Promise<boolean> => {
      const access = getRendererPorts();
      if (access.status !== "available") {
        await switchDocumentMode(mode);
        return false;
      }
      if (runtime.document.getSnapshot().mode === mode) {
        return true;
      }
      await switchDocumentMode(mode);
      return runtime.document.getSnapshot().mode === mode;
    },
    [getRendererPorts, switchDocumentMode],
  );

  const manualAiRequestController = useMemo(() => createAiSuggestionRequestController(), []);

  // 组件卸载时中止并作废在途的 AI 请求，防止异步响应再向旧编辑器注入建议。
  useEffect(() => () => manualAiRequestController.cancelActive(), [manualAiRequestController]);

  const isManualAiRequestCurrent = useCallback(
    (request: AiSuggestionRequest, editSignal: AbortSignal | undefined): boolean => {
      if (editSignal?.aborted || runtime.document.getEditSignal?.() !== editSignal) return false;
      const access = getRendererPorts();
      const currentPorts = access.status === "available" ? access.ports : null;
      return manualAiRequestController.isCurrent(
        request,
        currentPorts,
        runtime.document.getSnapshot(),
      );
    },
    [getRendererPorts, manualAiRequestController],
  );

  const toggleSourceMode = useCallback(async (): Promise<boolean> => {
    const currentMode = runtime.document.getSnapshot().mode;
    return switchMode(currentMode === "source" ? "wysiwyg" : "source");
  }, [switchMode]);

  // --- openAbout ---
  // 命令面板与设置入口共用同一条窗口路径与同一份 i18n 提示。
  const openAbout = useCallback(async () => {
    await openAboutWindowWithToast(showToast);
  }, [showToast]);

  // --- dispatchCommand ---
  // 命令处理器对象：只在依赖变化时重建 —— 每个处理器都闭包住当前文档快照、设置、
  // 渲染器端口与 AI 取消态。域内动作走 core 的契约，宿主自有动作（文件、设置、关于、
  // 侧栏、AI 写作）走应用层的契约；两份契约在同一份对象上并存。
  // `Required<...>`：接线的宿主必须实现全部宿主动作，命令注册了却没有实现会变成静默 no-op。
  const openBlockInsertion = useCallback(
    (source: PendingBlockInsertion["source"]) => {
      const access = getRendererPorts();
      if (access.status !== "available") {
        showToast(t("toasts.editorNotReady"));
        return false;
      }
      const { ports } = access;
      const readOnlyNotice = getBlockInsertionReadOnlyNotice(i18n, ports);
      if (readOnlyNotice) {
        showToast(readOnlyNotice);
        return false;
      }
      if (!ports.isComposing() && !runtime.document.isMutationBusy?.()) ports.flushPendingEdits();
      useDocumentUiStore
        .getState()
        .openBlockInsertion({ source, target: ports.getSelectionSnapshot() });
      return true;
    },
    [getRendererPorts, i18n, showToast, t],
  );

  const commandActions = useMemo<EditorActionHandlers & Required<HostCommandActionHandlers>>(
    () => ({
      newDocument: createNewDocument,
      openDocument,
      openRecentDocument,
      openFolder,
      saveDocument: async () => {
        await saveDocument(false);
      },
      saveDocumentAs: async () => {
        await saveDocument(true);
      },
      openDocumentHistory: () => {
        useDocumentUiStore.getState().openHistoryDrawer();
      },
      exportHtml: async () => {
        const activeDocSnapshot = runtime.document.getSnapshot();
        const styling = resolveExportStyling(settings);
        const result = await exportDocumentAsHtml(
          activeDocSnapshot.filePath,
          activeDocSnapshot.markdown,
          styling,
        );
        if (result.success) {
          showToast(
            result.filePath
              ? t("toasts.exportToPath", { path: result.filePath })
              : t("toasts.exportHtmlSuccess"),
          );
        } else if (result.message && result.message !== "已取消导出") {
          showToast(t("toasts.exportFailed", { message: result.message }));
        }
        return result.success;
      },
      exportPdf: async () => {
        const activeDocSnapshot = runtime.document.getSnapshot();
        const styling = resolveExportStyling(settings);
        const result = await exportDocumentAsPdf(
          activeDocSnapshot.filePath,
          activeDocSnapshot.markdown,
          { pageSize: "A4", orientation: "portrait", margin: "15mm 20mm", ...styling },
        );
        if (result.success) {
          if (result.filePath) {
            showToast(t("toasts.exportToPath", { path: result.filePath }));
          } else if (result.message) {
            showToast(result.message);
          } else {
            showToast(t("toasts.exportPdfSuccess"));
          }
        } else if (result.message && result.message !== "已取消导出") {
          showToast(t("toasts.exportFailed", { message: result.message }));
        }
        return result.success;
      },
      copyAsHtml: async () => {
        const activeDocSnapshot = runtime.document.getSnapshot();
        const styling = resolveExportStyling(settings);
        const ok = await copyDocumentAsHtml(activeDocSnapshot.markdown, styling);
        if (ok) {
          showToast(t("toasts.copyHtmlSuccess"));
        } else {
          showToast(t("toasts.copyFailed"));
        }
        return ok;
      },
      checkLinks,
      runMarkdownLint: async () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        const res = portsAccess.ports.runMarkdownLint();
        if (res.toggledOff) {
          showToast(t("toasts.lintExited"));
        } else if (res.total === 0) {
          showToast(t("toasts.lintPassed"));
        } else {
          showToast(t("toasts.lintCompletedWithIssues", { count: res.total }));
        }
        return true;
      },
      fixAllMarkdownLint: async () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        const res = portsAccess.ports.fixAllMarkdownLint();
        if (res.appliedCount > 0) {
          if (res.remainingCount > 0) {
            showToast(
              t("toasts.lintFixAllPartial", {
                applied: res.appliedCount,
                remaining: res.remainingCount,
              }),
            );
          } else {
            showToast(t("toasts.lintFixAllSuccess", { applied: res.appliedCount }));
          }
        } else if (res.remainingCount > 0) {
          showToast(t("toasts.lintFixAllUnfixable", { remaining: res.remainingCount }));
        } else {
          showToast(t("toasts.lintNoIssues"));
        }
        return true;
      },
      clearMarkdownLint: async () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        portsAccess.ports.clearMarkdownLint();
        showToast(t("toasts.lintExited"));
        return true;
      },
      openSettings,
      openAbout,
      // D-3 块操作：host→renderer 接线（view 在 renderer 侧，故经 ports 回调）。
      // ports 不可用时静默 no-op，与本文件既有 `flushPendingEdits` 同款 fail-closed 语义。
      // LOW 处置：ports 返回的 boolean **不再静默丢弃** —— false（目标不可操作，
      // 如已在文档边界）与成功可区分，toast 告知而非无声吞掉。
      moveBlockUp: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        if (!portsAccess.ports.moveBlockUp()) {
          showToast("块移动未执行（可能已在文档边界）。");
          return false;
        }
        return true;
      },
      moveBlockDown: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        if (!portsAccess.ports.moveBlockDown()) {
          showToast("块移动未执行（可能已在文档边界）。");
          return false;
        }
        return true;
      },
      duplicateBlock: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        if (!portsAccess.ports.duplicateBlock()) {
          showToast("块复制未执行。");
          return false;
        }
        return true;
      },
      deleteBlock: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        if (!portsAccess.ports.deleteBlock()) {
          showToast("块删除未执行。");
          return false;
        }
        return true;
      },
      executeFormatting: (commandId) => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        return portsAccess.ports.executeFormatting(commandId);
      },
      openFind: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        return portsAccess.ports.openFind();
      },
      openReplace: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          return false;
        }
        return portsAccess.ports.openReplace();
      },
      openMdxComponentMenu: async () => {
        if (mdxComponents.listInsertable().length === 0) {
          showToast("当前暂无可插入的 MDX 组件。");
          return false;
        }
        return openBlockInsertion("mdx");
      },
      insertMermaidFlowchart: () => {
        const access = getRendererPorts();
        return (
          access.status === "available" &&
          dispatchDiagramCommand("insert.mermaid.flowchart", access.ports)
        );
      },
      insertMermaidSequence: () => {
        const access = getRendererPorts();
        return (
          access.status === "available" &&
          dispatchDiagramCommand("insert.mermaid.sequence", access.ports)
        );
      },
      openInsertTableDialog: async () => openBlockInsertion("table"),
      // 中文排版规范化：先向编辑器要计划（受保护范围由语法侧判定），再由对话框展示 diff。
      // 这里不直接改文档：确认走 `applyCjkTypography`，过期预览不会落地。
      openCjkTypography: async () => {
        const portsAccess = getRendererPorts();
        const request = requestCjkTypographyPreview(
          portsAccess.status === "available" ? portsAccess.ports : null,
        );
        if (request.kind === "ready") {
          useCjkTypographyStore.getState().showPlan(request.plan);
          return true;
        }
        showToast(t(cjkTypographyNoticeKey(request.notice)));
        return false;
      },
      continueAiWriting: async () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          showToast("当前编辑器未就绪。");
          return false;
        }
        const readiness = desktopAiService.checkReadiness(settings.ai, "continuation");
        if (readiness) {
          showToast(readiness);
          return false;
        }
        const requestDocument = runtime.document.getSnapshot();
        const editSignal = runtime.document.getEditSignal?.();
        const request = manualAiRequestController.begin(portsAccess.ports, requestDocument);
        const selection = request.selection;
        const markdown = requestDocument.markdown;
        // 续写插入点始终在选区末尾（无选区时即为光标位置），保证续写内容作为幽灵文本追加渲染
        const insertPosition = selection.to;
        const before = markdown.slice(0, insertPosition);
        const after = markdown.slice(insertPosition);
        const selectedText = selection.text;

        const docKey = requestDocument.filePath || "untitled";
        const docContext = desktopAiService.documentContext.getOrExtract(docKey, markdown);

        try {
          // 写作偏好：云端首次使用需手动授权；是否附带由服务内闸门决定。
          const profile = getStyleProfileForRequest(settings.ai);
          const requestSettings = await ensureStyleCloudConsent(settings, profile);
          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }
          showToast("AI 续写思考中...");
          const suggestion = await desktopAiService.continueWriting(
            requestSettings.ai,
            {
              before,
              after,
              selectedText,
              mode: snapshot.mode,
              document: {
                filePath: snapshot.filePath,
              },
              documentContext: docContext,
            },
            { isGhostText: false, signal: request.signal, profile },
          );

          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }

          if (import.meta.env.DEV) {
            console.debug("[AI Desktop] 手动续写结果 (ai.continueWriting):", suggestion);
          }

          if (suggestion.continuation) {
            showHostContinuationSuggestion(
              portsAccess.ports,
              { from: insertPosition, to: insertPosition, text: suggestion.continuation },
              { idPrefix: "manual-continuation", cursorAnchor: insertPosition },
            );
            showToast("AI 续写建议已就绪，按 Tab 采纳，按 Esc 放弃。");
            return true;
          }
          showToast("未能生成有效续写建议。");
          return false;
        } catch (error) {
          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }
          if (import.meta.env.DEV) {
            console.error("AI 续写请求失败:", error);
          }
          showAiRequestError(error);
          return false;
        }
      },
      fixAiGrammar: async () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          showToast("当前编辑器未就绪。");
          return false;
        }
        const readiness = desktopAiService.checkReadiness(settings.ai, "editing");
        if (readiness) {
          showToast(readiness);
          return false;
        }
        const requestDocument = runtime.document.getSnapshot();
        const editSignal = runtime.document.getEditSignal?.();
        const request = manualAiRequestController.begin(portsAccess.ports, requestDocument);
        const selection = request.selection;
        const markdown = requestDocument.markdown;
        const cursorAnchor = selection.from;
        let targetFrom = selection.from;
        let targetTo = selection.to;
        let selectedText = selection.text;

        // 若未选中文本，则自动选取光标所在的当前句子/整行进行分析
        if (targetFrom === targetTo) {
          const lineStart = markdown.lastIndexOf("\n", targetFrom - 1) + 1;
          const lineEndIndex = markdown.indexOf("\n", targetFrom);
          const lineEnd = lineEndIndex === -1 ? markdown.length : lineEndIndex;
          if (lineEnd > lineStart) {
            targetFrom = lineStart;
            targetTo = lineEnd;
            selectedText = markdown.slice(lineStart, lineEnd);
          }
        }

        const before = markdown.slice(0, targetFrom);
        const after = markdown.slice(targetTo);
        const docKey = requestDocument.filePath || "untitled";
        const docContext = desktopAiService.documentContext.getOrExtract(docKey, markdown);

        try {
          // 与手动续写一致：云端首次使用写作偏好需要授权。
          const gecProfile = getStyleProfileForRequest(settings.ai);
          const gecSettings = await ensureStyleCloudConsent(settings, gecProfile);
          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }
          showToast("AI 语法修复分析中...");
          const suggestion = await desktopAiService.fixGrammar(
            gecSettings.ai,
            {
              before,
              after,
              selectedText,
              mode: snapshot.mode,
              document: {
                filePath: snapshot.filePath,
              },
              documentContext: docContext,
            },
            {
              signal: request.signal,
              // 写作偏好：避免把用户习惯判为错误，并给出风格统一建议（闸门在服务内）。
              profile: gecProfile,
            },
          );

          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }

          if (import.meta.env.DEV) {
            console.debug("[AI Manual Fix] 审校结果:", suggestion);
          }

          // 每处修改都成为一个建议项；写作偏好的风格建议带“风格”标记，与修正分开。
          const items = toGrammarSuggestionItems(
            suggestion,
            { from: targetFrom, to: targetTo, text: selectedText, markdown },
            {
              badges: {
                fix: t("editor.suggestion.kindFix"),
                style: t("editor.suggestion.kindStyle"),
              },
            },
          );
          if (items.length === 0) {
            showToast("未发现明显语法、错别字或标点问题。");
            return false;
          }
          showHostSuggestion(portsAccess.ports, { items, activeIndex: 0, cursorAnchor });
          showToast(
            suggestion.edit?.reason
              ? `AI 建议：${suggestion.edit.reason}（Tab 接受 · Esc 取消）`
              : "AI 修复建议已就绪，按 Tab 接受，Esc 取消。",
          );
          return true;
        } catch (error) {
          if (!isManualAiRequestCurrent(request, editSignal)) {
            return false;
          }
          if (import.meta.env.DEV) {
            console.error("AI 语法修复请求失败:", error);
          }
          showAiRequestError(error);
          return false;
        }
      },
      toggleSourceMode,
      showWysiwygMode: () => switchMode("wysiwyg"),
      // D-2 视图模式：host→renderer 接线（mode 存于 renderer StateField，经 ports），
      // 并把权威状态镜像到 macOS View 菜单勾选项（Rust 侧按状态重建菜单）。
      toggleFocusMode: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          // LOW-3：菜单点击已自旋勾选，但 renderer 不可用无法写镜像 →
          // 重建菜单读回镜像，让原生勾选回退到真实状态（不误导用户）。
          if (isTauri()) {
            void invoke("reapply_app_menu").catch((error: unknown) => {
              console.warn("reapply_app_menu failed:", error);
            });
          }
          return false;
        }
        const next = portsAccess.ports.toggleFocusMode();
        // S1(b)：**勾选态请求的记录与 Tauri 可用性无关** —— 浏览器内 E2E 必须能断言
        // 「两条切换路径都请求了同一个勾选态」；真实 `invoke` 仍仅在 Tauri 下执行。
        recordModeMenuChecked("focus", next);
        if (isTauri()) {
          void invoke("set_mode_menu_checked", { mode: "focus", checked: next }).catch(
            (error: unknown) => {
              // 尽力镜像（renderer 单一事实源，勾选滞后会在下次切换自愈），
              // 但失败必须留痕 —— 不静默吞（ai-slop-cleaner Pass 3）。
              console.warn("set_mode_menu_checked(focus) failed:", error);
              // 轮2 architect WATCH② 全闭：state 未写入 → 重建菜单读回旧镜像，
              // 让自旋勾选立即回真值（不再悬置到下次切换）；兑底失败同样留痕。
              void invoke("reapply_app_menu").catch((reapplyError: unknown) => {
                console.warn("reapply_app_menu fallback failed:", reapplyError);
              });
            },
          );
        }
        return true;
      },
      toggleTypewriterMode: () => {
        const portsAccess = getRendererPorts();
        if (portsAccess.status !== "available") {
          // LOW-3：同 toggleFocusMode —— 重建菜单回读镜像（失败留痕，不静默）
          if (isTauri()) {
            void invoke("reapply_app_menu").catch((error: unknown) => {
              console.warn("reapply_app_menu failed:", error);
            });
          }
          return false;
        }
        const next = portsAccess.ports.toggleTypewriterMode();
        // S1(b)：同上 —— 记录与 Tauri 可用性无关
        recordModeMenuChecked("typewriter", next);
        if (isTauri()) {
          void invoke("set_mode_menu_checked", { mode: "typewriter", checked: next }).catch(
            (error: unknown) => {
              // 同上：best-effort 镜像 + 失败留痕（ai-slop-cleaner Pass 3）
              console.warn("set_mode_menu_checked(typewriter) failed:", error);
              // 轮2 architect WATCH② 全闭：同 focus 分支 —— 失败即重建回读镜像
              void invoke("reapply_app_menu").catch((reapplyError: unknown) => {
                console.warn("reapply_app_menu fallback failed:", reapplyError);
              });
            },
          );
        }
        return true;
      },
      // 快捷键 / 命令面板 / 原生菜单都从这里收起（§5.2.1）。
      toggleSidebarPrimary: () => toggleSidebarVisible("shortcut"),
    }),
    [
      checkLinks,
      createNewDocument,
      getRendererPorts,
      manualAiRequestController,
      openBlockInsertion,
      openAbout,
      openDocument,
      openFolder,
      openRecentDocument,
      openSettings,
      saveDocument,
      settings,
      isManualAiRequestCurrent,
      showAiRequestError,
      showToast,
      snapshot,
      switchMode,
      t,
      toggleSourceMode,
    ],
  );

  // 宿主命令描述符只注册一次，处理器随这次 dispatch 的 context 一起传下去 ——
  // 命令永远用发起分发的这一份，而不是模块里「最后发布的那一份」。
  const getCommandContext = useCallback<() => CommandContext>(
    () =>
      withDocumentLockCommands(
        runtime.document,
        commandActions,
        getRendererPorts(),
        setDocumentEditLocked,
      ),
    [commandActions, getRendererPorts, setDocumentEditLocked],
  );

  const dispatchCommand = useCallback(
    async (id: string) => {
      if (hasPendingConfirmation()) return;
      const access = getRendererPorts();
      if (access.status === "available" && id !== LOCK_DOCUMENT && id !== UNLOCK_DOCUMENT) {
        access.ports.flushPendingEdits?.();
      }
      const dispatched = await runtime.commands.dispatch(id, getCommandContext());
      // `dispatch` 返回 false 表示未注册/当前不可用/处理器未处理或明确返回 false；
      // 命令描述符由各 feature 注册，开发期留痕，便于第一时间发现。返回值只表示 handled，
      // 不代表文档事务已经提交。
      if (!dispatched && import.meta.env.DEV) {
        console.warn(`[dispatchCommand] command was not handled: ${id}`);
      }
    },
    [getCommandContext, getRendererPorts, hasPendingConfirmation],
  );

  // --- runEditorUpdateAction ---
  const runEditorUpdateAction = useCallback(async () => {
    if (!shouldShowEditorUpdateAction(updateStatus) || isUpdateActionBusy(updateStatus)) {
      return;
    }

    let nextStatus = updateStatus;

    const ensureSavedBeforeApply = async () => {
      const current = runtime.document.getSnapshot();
      if (!isDiscardProtectionRequired(current)) {
        return true;
      }
      await requestConfirmation({
        title:
          current.persistenceStatus.kind === "verification-required"
            ? "保存结果仍需确认"
            : "请先保存文档",
        description:
          current.persistenceStatus.kind === "verification-required"
            ? "上一次保存结果无法确认。请再次保存并确认成功，再继续更新 App。"
            : "当前文档还有未保存的更改。请先保存，再继续更新 App。",
        confirmLabel: "知道了",
      });
      return false;
    };

    if (nextStatus.state === "available") {
      // 点击标题栏更新按钮本身就是下载意图：不再叠加一层确认弹窗。
      // 失败反馈由 downloadUpdate 统一给出（toast），这里只需停止。
      const result = await downloadUpdate();
      if (result.state !== "downloaded") return;
      nextStatus = result;
    }

    if (!(await ensureSavedBeforeApply())) return;

    if (nextStatus.state === "installed") {
      const choice = await requestConfirmation({
        title: "重启 App",
        description: "更新已安装。重启 App 后，新版本会生效。",
        confirmLabel: "重启 App",
      });
      if (choice === "confirm") await relaunchUpdate();
      return;
    }

    const choice = await requestConfirmation({
      title: "退出并更新",
      description: `${APP_DISPLAY_NAME} ${nextStatus.latestVersion ?? "新版本"} 已准备好。继续后会退出 App 并进行更新。`,
      confirmLabel: "退出并更新",
    });
    if (choice !== "confirm") return;

    const result = await applyDownloadedUpdate();
    if (result.state === "installed") await relaunchUpdate();
  }, [applyDownloadedUpdate, downloadUpdate, relaunchUpdate, requestConfirmation, updateStatus]);

  // --- openWysiwygLink ---
  // 所见即所得模式下 Cmd/Ctrl+点击（或 Mod+Enter）的唯一链接入口：
  // 文档内锚点 `#fragment` 交给 app-ui 解析并滚动；本地目标先用共享的
  // resolveReferenceTarget 解析（工作区根、query、百分号解码），再交给 Rust 的
  // inspect_resolved_path 做存在性与资产授权，Rust 不再截断或二次解码。
  const openWysiwygLink = useCallback(
    async (href: string) => {
      const parts = splitLinkHref(href);
      if (parts.path === "" && parts.fragment !== null) {
        const anchorIntent = beginWorkspaceNavigation();
        if (!ownsWorkspaceNavigation(anchorIntent)) return;
        endWorkspaceNavigation(anchorIntent);
        if (parts.fragment) {
          jumpToMarkdownFragment(runtime.document.getSnapshot().markdown, parts.fragment);
          return;
        }
        // 空片段（`[回到顶部](#)`）：按浏览器语义滚到文档顶部。
        const access = getRendererPorts();
        if (access.status === "available") {
          access.ports.scrollToLine(1);
        }
        return;
      }

      if (
        isHttpLink(href) ||
        (isExternalSchemeLink(href) && !href.trim().toLowerCase().startsWith("file:"))
      ) {
        await runFileAction("正在打开链接", async () => {
          await openExternalTarget(href);
        });
        return;
      }

      const current = runtime.document.getSnapshot();
      if (!current.filePath) {
        showToast("请先保存当前文档，再打开相对链接。");
        return;
      }

      const intent = beginWorkspaceNavigation();
      const userNavigationVersion = getWorkspaceUserNavigationVersion();
      try {
        if (!ownsWorkspaceNavigation(intent)) return;
        const linked = await inspectLocalLinkTarget(
          current.filePath!,
          href,
          useFileTreeStore.getState().folder?.rootPath ?? null,
        );
        const latest = runtime.document.getSnapshot();
        if (
          !ownsWorkspaceNavigation(intent) ||
          latest.documentGeneration !== current.documentGeneration ||
          latest.filePath !== current.filePath ||
          latest.contentRevision !== current.contentRevision
        )
          return;
        if (!linked) {
          showToast("无法解析链接目标。");
          return;
        }

        if (linked.kind === "asset") {
          openAssetPath(linked.path);
          return;
        }

        if (linked.kind === "markdown") {
          const opened = await openWorkspaceDocumentAtPath(linked.path, { intent });
          const displayed = runtime.document.getSnapshot();
          if (
            opened &&
            getWorkspaceUserNavigationVersion() === userNavigationVersion &&
            useDocumentUiStore.getState().openedAsset === null &&
            parts.fragment &&
            opened.filePath === displayed.filePath &&
            opened.documentGeneration === displayed.documentGeneration &&
            opened.contentRevision === displayed.contentRevision
          ) {
            jumpToMarkdownFragment(opened.markdown, parts.fragment);
          }
          return;
        }

        await openExternalTarget(linked.path);
      } catch (error) {
        if (ownsWorkspaceNavigation(intent)) {
          await runFileAction("正在打开链接", () => {
            throw error;
          });
        }
      } finally {
        endWorkspaceNavigation(intent);
      }
    },
    [
      getRendererPorts,
      jumpToMarkdownFragment,
      openAssetPath,
      openWorkspaceDocumentAtPath,
      runFileAction,
      showToast,
    ],
  );

  // --- lifecycle bindings ---
  // Keep the OS listener stable across renders, including while an unsaved-file
  // confirmation is pending. Opening uses the existing protected document action.
  const systemFileOpenRef = useRef({ openRecentFile, showToast });
  systemFileOpenRef.current = { openRecentFile, showToast };
  useEffect(
    () =>
      listenToDesktopFileOpens(
        (path) => systemFileOpenRef.current.openRecentFile(path),
        (error) =>
          systemFileOpenRef.current.showToast(
            error instanceof Error ? error.message : String(error),
          ),
      ),
    [],
  );
  useEffect(
    () => bindRuntimeKeyboardShortcuts(dispatchCommand, settings),
    [dispatchCommand, settings],
  );
  useEffect(() => bindDesktopMenuCommands(dispatchCommand), [dispatchCommand]);
  // Hot Exit 写入侧：退出前读一次光标，让草稿恢复能回到原位置。
  // 端口未挂载时返回 null，会话层据此回退默认值而不是伪造位置。
  //
  // 用 `head` 而不是 `from`：反向选中一段文字时（anchor 在后、head 在前），
  // `from` 是选区起点而非用户实际的光标落点，恢复后会跳到选区开头。
  const readCursorOffset = useCallback((): number | null => {
    const access = getRendererPorts();
    if (access.status !== "available") {
      return null;
    }
    return access.ports.getSelectionSnapshot().head;
  }, [getRendererPorts]);

  useEffect(() => bindBrowserDirtyDocumentGuard(readCursorOffset), [readCursorOffset]);
  useEffect(() => {
    // 启动时检查初始文档是否存在未保存草稿（做法 2：提示用户恢复）
    void checkPendingDraft(runtime.document.getSnapshot().filePath).then((draft) => {
      useDocumentUiStore.getState().setPendingDraft(draft);
    });
  }, []);
  useEffect(
    () =>
      bindTauriCloseGuard(
        () => ensureDiscardAllowed("关闭应用前，你可以保存当前文档，或放弃尚未保存的更改。"),
        readCursorOffset,
      ),
    [ensureDiscardAllowed, readCursorOffset],
  );

  useEffect(
    () =>
      bindRecentFileMenuEvents({
        store: recentFilesStore,
        openRecentFile,
        onError: showToast,
      }),
    [openRecentFile, showToast],
  );

  // 设置窗口的「安装并重启」转交这里：主窗口才持有更新包，也只有这里能确认未保存文档。
  // 先把主窗口带到前台，确认弹窗才不会藏在设置窗口后面。
  // runEditorUpdateAction 随下载进度频繁变化，经 ref 读取最新版本，订阅只建立一次，
  // 避免重订阅的异步间隙里丢掉 apply 命令。
  const runEditorUpdateActionRef = useRef(runEditorUpdateAction);
  runEditorUpdateActionRef.current = runEditorUpdateAction;
  useEffect(
    () =>
      listenUpdateCommands((command) => {
        if (command !== "apply") return;
        const window = getCurrentWindow();
        void window
          .show()
          .then(() => window.setFocus())
          .catch((error: unknown) => console.warn("主窗口前置失败", error));
        void runEditorUpdateActionRef.current();
      }),
    [],
  );

  useEffect(
    () =>
      bindFolderWatchReactions(fileService, (notice) => {
        showToast(
          t(notice === "folder-missing" ? "toasts.folderMissing" : "toasts.folderRefreshFailed"),
        );
      }),
    [fileService, showToast, t],
  );

  useEffect(() => {
    const media = window.matchMedia(NARROW_SIDEBAR_MEDIA_QUERY);
    const collapse = (event: MediaQueryListEvent) => {
      // 窗口缩到 <960px：布局自己切成抽屉模式，同样从唯一入口收起（§5.2.1）。
      if (event.matches) setSidebarVisible(false, "viewport");
    };
    media.addEventListener("change", collapse);
    return () => media.removeEventListener("change", collapse);
  }, []);

  // S1(b)/MED-4（architect 终审驱动项 ②）：**文档边界后从 renderer 端口回读真实视图轴状态并重建镜像**。
  //
  // 镜像（mode-menu-store）只记「最近一次请求」，一旦边界事件改变了真实状态（历史上会归默认值）
  // 就会与镜像发散。这里让宿主以 renderer 为**单一事实源**自愈；浏览器内（无原生菜单）可由
  // E2E 断言「镜像 === DOM 真实状态」验证，不再只是「只写不读」。
  //
  // 原生菜单校正需要**两步**（architect 复审判定此处曾是不完整的自愈：只重建菜单等于读旧状态）：
  // 1) `set_mode_menu_checked` —— Rust 侧 `ModeMenuState` **只由**它写入；
  // 2) `reapply_app_menu` —— 重建菜单时 `build_app_menu` 才读这个状态。
  useEffect(() => {
    const access = getRendererPorts();
    if (access.status !== "available") {
      return;
    }
    const truth = access.ports.getViewModeState();
    recordModeMenuChecked("focus", truth.focus);
    recordModeMenuChecked("typewriter", truth.typewriter);
    if (isTauri()) {
      void invoke("set_mode_menu_checked", { mode: "focus", checked: truth.focus }).catch(
        (error: unknown) => {
          console.warn("set_mode_menu_checked(focus, view-axis sync) failed:", error);
        },
      );
      void invoke("set_mode_menu_checked", { mode: "typewriter", checked: truth.typewriter }).catch(
        (error: unknown) => {
          console.warn("set_mode_menu_checked(typewriter, view-axis sync) failed:", error);
        },
      );
      void invoke("reapply_app_menu").catch((error: unknown) => {
        console.warn("reapply_app_menu(view-axis sync) failed:", error);
      });
    }
  }, [snapshot.documentGeneration, getRendererPorts]);

  const insertBlock = useCallback(
    (request: PendingBlockInsertion, markdown: string): boolean => {
      // A reopened dialog may have the same source and even the same selection.
      const { pendingBlockInsertion, blockInsertionSequence } = useDocumentUiStore.getState();
      if (pendingBlockInsertion !== request) return false;
      if (request.source === "mdx" && (typeof markdown !== "string" || !markdown.trim())) {
        // MDX 组件菜单里没有插入模板的插件仍会传入空片段：保留其专用提示，
        // 不要落到通用的 blockInsertionFailed。
        showToast("该 MDX 组件没有可插入模板。");
        return false;
      }
      const access = getRendererPorts();
      if (access.status !== "available") {
        showToast(t("toasts.editorNotReady"));
        return false;
      }
      const { ports } = access;
      const readOnlyNotice = getBlockInsertionReadOnlyNotice(i18n, ports, request.target);
      if (readOnlyNotice) {
        showToast(readOnlyNotice);
        return false;
      }
      const result = ports.insertBlock(markdown, request.target);
      switch (result.status) {
        case "applied":
          setHasActiveDocument(true);
          setOpenedAsset(null);
          showToast(null);
          requestAnimationFrame(() => {
            const current = getRendererPorts();
            const dialog = useDocumentUiStore.getState();
            if (
              current.status === "available" &&
              current.ports === ports &&
              dialog.pendingBlockInsertion === null &&
              dialog.blockInsertionSequence === blockInsertionSequence &&
              ports.getSelectionSnapshot().documentGeneration === request.target.documentGeneration
            ) {
              ports.focus();
            }
          });
          return true;
        case "composing":
          showToast(t("cjkTypography.composing"));
          return false;
        case "stale":
          showToast(t("toasts.blockInsertionStale"));
          return false;
        case "noop":
          return true;
        default:
          showToast(t("toasts.blockInsertionFailed"));
          return false;
      }
    },
    [getRendererPorts, i18n, setHasActiveDocument, setOpenedAsset, showToast, t],
  );

  // --- applyCjkTypography ---
  // 预览对话框「应用」的唯一入口。过期校验用**当前**文档版本与选区原文：任一项不符就只提示、
  // 不改文档（端口内部还会再校验一次做二次防御）。
  const applyCjkTypography = useCallback(() => {
    const plan = useCjkTypographyStore.getState().plan;
    if (!plan) return;
    useCjkTypographyStore.getState().clearPlan();
    const portsAccess = getRendererPorts();
    const ports = portsAccess.status === "available" ? portsAccess.ports : null;
    const current = runtime.document.getSnapshot();
    const selection = ports?.getSelectionSnapshot() ?? null;
    const result = confirmCjkTypographyPreview(ports, plan, {
      documentGeneration: current.documentGeneration,
      contentRevision: current.contentRevision,
      selection: selection && { from: selection.from, to: selection.to, text: selection.text },
    });
    if (result.kind === "applied") {
      ports?.focus();
      showToast(t("cjkTypography.applied", { count: result.appliedCount }));
      return;
    }
    showToast(t(cjkTypographyNoticeKey(result.notice)));
  }, [getRendererPorts, showToast, t]);

  // --- 外部磁盘变更：监听当前文档并落地三向裁决 ---
  //
  // 原生的 watch 切换、监听回调与「读不出磁盘内容」的轻提示都收敛在
  // `useDocumentWatcher`：它们共享同一套生命周期与身份校验。
  useDocumentWatcher({
    filePath: snapshot.filePath,
    getRendererPorts,
    showToast,
    unreadableNotice: t("toasts.externalChangeUnreadable"),
  });

  // --- resolveExternalConflict ---
  // 审阅属于发起它的那篇文档：文档边界之后的窗口已无作用对象，身份一变就关窗。
  useEffect(() => {
    closeInvalidatedConflictReview(desktopDiskSyncPorts);
  }, [snapshot.filePath, snapshot.documentGeneration]);

  // 差异审阅窗口的三个动作。全部作用于文档状态机与原生落盘，UI 不直接改文档。
  const resolveExternalConflict = useCallback(
    async (choice: "load-disk" | "keep-draft" | "save-as") => {
      const review = useExternalConflictStore.getState().review;
      useExternalConflictStore.getState().closeReview();
      if (!review) return;
      // 派发时独立复核：旧弹窗（换文件、或同一路径的新会话）的回调绝不能作用于当前文档。
      if (!conflictReviewTargetsDocument(review, runtime.document.getSnapshot())) {
        showToast(t("toasts.externalChangeReviewExpired"));
        return;
      }

      if (choice === "load-disk") {
        // 载入目标就是这份审阅绑定的文档；`loadDiskVersion` 会再校验一次身份。
        const result = await loadDiskVersion(desktopDiskSyncPorts, review);
        if (result.kind !== "refreshed") {
          showToast(t("toasts.externalChangeLoadFailed"));
        }
        return;
      }
      if (choice === "save-as") {
        await saveDocument(true);
        return;
      }
      // 保留草稿：审阅窗口已经在上面关掉了，这里不写盘、不改文档。基线也没有前进，
      // 所以下一次保存仍会被原生守卫拦住并重新弹出审阅，继不静默覆盖磁盘上的新内容。
    },
    [saveDocument, showToast, t],
  );

  const prepareImageRefresh = useCallback(
    (path: string) => prepareWorkspaceImageRefresh(fileService, path),
    [fileService],
  );

  // 引用位置跳转：打开 + 定位的组合动作在独立 hook 里（见 use-document-source-navigation）。
  const openDocumentAtSourceLine = useDocumentSourceNavigation({
    openWorkspaceDocumentAtPath,
    getRendererPorts,
    getSnapshot: runtime.document.getSnapshot,
    arePathsEquivalent: areDocumentPathsEquivalent,
  });

  return {
    dispatchCommand,
    saveForImageInsertion,
    getCommandContext,
    openDocumentFromTree,
    openDocumentAtSourceLine,
    openRecentFile,
    openWysiwygLink,
    runEditorUpdateAction,
    insertBlock,
    applyCjkTypography,
    refreshFolderForDocumentPath,
    prepareWorkspaceImageRefresh: prepareImageRefresh,
    openAbout,
    resolveExternalConflict,
  };
}
