import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AppEditor,
  ensureWebFontsForFontStacks,
  resolveCodeFontStack,
  resolveProseFontStack,
} from "@md-editor/app-ui";
import { useMarkdownLintEngine } from "@md-editor/app-ui/markdownlint";

import { useExternalSyntaxRegistration } from "./editor/use-external-syntax-registration.ts";
import {
  type SuggestionAcceptedEvent,
  type SuggestionItem,
  type CodeMirrorEditorPorts,
} from "@md-editor/editor";
import { prepareDesktopImageInsertion } from "@md-editor/editor/internals";
import { createBuiltInKeymaps, resolveKeymaps } from "@md-editor/core";
import { useTranslation } from "@md-editor/i18n";
import {
  containerDirectivePlugin,
  highlightPlugin,
  mathPlugin,
  mermaidPlugin,
} from "@md-editor/syntax-plugins";
import { useAcceptedAiTextRecorder } from "../app/ai/style-learning/use-accepted-ai-text";
import type { desktopAiService } from "../app/ai/desktop-ai-service";

let cachedDesktopAiService: typeof desktopAiService | null = null;
async function loadDesktopAiService(): Promise<typeof desktopAiService> {
  if (cachedDesktopAiService) return cachedDesktopAiService;
  const { desktopAiService } = await import("../app/ai/desktop-ai-service");
  cachedDesktopAiService = desktopAiService;
  return desktopAiService;
}
function loadAutomaticAiModules() {
  return Promise.all([
    loadDesktopAiService(),
    import("@md-editor/ai"),
    import("../app/ai/style-learning/style-profile-request"),
  ]);
}

import {
  clearSuggestionOrigins,
  consumeAcceptedAiSuggestion,
  nextSuggestionId,
  pruneSuggestionOrigins,
  showHostSuggestion,
} from "../app/ai/suggestion-origins";
import { mdxComponents, runtime } from "../app/runtime/editor-runtime";
import { useAppSettings } from "../app/settings-context";
import { useDocumentSnapshot } from "../app/document-store";
import { useDesktopEditorActions } from "../app/context/DesktopEditorActionsContext";
import { resolvePreviewImageSrc } from "../lib/markdown-preview";
import { resolveMdxDocumentModePolicy } from "../lib/mdx-document-mode";
import { bindDropImageListener } from "../app/events/drop-image-listener";
import { bindPasteImageListener } from "../app/events/paste-image-listener";
import type { PasteImageRuntime } from "../lib/paste-image";
import { useConfirmationStore } from "../app/stores/confirmation-store";
import {
  SIDEBAR_FOCUS_VACATES_SELECTOR,
  SIDEBAR_SURFACE_SELECTOR,
} from "./AppSidebar/sidebar-focus";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import type { AppSettings } from "../app/settings/app-settings";

export interface DesktopCodeMirrorEditorProps {
  readonly hidden?: boolean;
  readonly externalPlugins?: readonly MarkdownSyntaxPlugin[];
  readonly onRendererPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
  readonly showToast: (message: string | null) => void;
}

const DESKTOP_SYNTAX_PLUGINS = [
  highlightPlugin,
  containerDirectivePlugin,
  mathPlugin,
  mermaidPlugin,
];

export function DesktopCodeMirrorEditor({
  hidden = false,
  externalPlugins = [],
  onRendererPortsChange,
  showToast,
}: DesktopCodeMirrorEditorProps) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const snapshot = useDocumentSnapshot();
  const { openWysiwygLink, saveForImageInsertion, prepareWorkspaceImageRefresh } =
    useDesktopEditorActions();
  const [ports, setPorts] = useState<CodeMirrorEditorPorts | null>(null);
  const editorRootRef = useRef<HTMLDivElement>(null);

  const suggestionLabels = useMemo(
    () => ({
      accept: t("editor.suggestion.accept"),
      dismiss: t("editor.suggestion.dismiss"),
      viewportAbove: t("editor.suggestion.viewportAbove"),
      viewportBelow: t("editor.suggestion.viewportBelow"),
      viewportLocate: t("editor.suggestion.viewportLocate"),
    }),
    [t],
  );
  const recordAcceptedAiText = useAcceptedAiTextRecorder();
  const portsRef = useRef<CodeMirrorEditorPorts | null>(null);

  const handlePortsChange = (newPorts: CodeMirrorEditorPorts | null) => {
    const previousPorts = portsRef.current;
    if (previousPorts && previousPorts !== newPorts) clearSuggestionOrigins(previousPorts);
    portsRef.current = newPorts;
    setPorts(newPorts);
    onRendererPortsChange?.(newPorts);
  };

  useEffect(() => {
    return () => {
      clearSuggestionOrigins(portsRef.current);
    };
  }, []);

  const handleSuggestionAccepted = useCallback(
    (event: SuggestionAcceptedEvent) => {
      const currentPorts = portsRef.current;
      if (!currentPorts) return;
      if (!consumeAcceptedAiSuggestion(currentPorts, event.id)) return;
      recordAcceptedAiText(event);
    },
    [recordAcceptedAiText],
  );

  // 同步用户在设置中自定义的快捷键至 CodeMirror 格式化按键扩展。
  //
  // 端口约定：传进去的是**权威表**（没列出的 id = 已解绑），所以这里用
  // `resolveKeymaps()` 把 core 的默认值与该用户的覆盖合并成完整表 ——
  // 两个端（设置面板、编辑器 keymap）从此共用同一套合并规则。
  useEffect(() => {
    if (!ports) {
      return;
    }
    const overrides = Object.fromEntries(settings.shortcuts.map((s) => [s.id, s.key]));
    const effective = resolveKeymaps(
      createBuiltInKeymaps().filter((keymap) => keymap.owner === "editor"),
      overrides,
    );
    ports.setKeymaps(effective);
  }, [ports, settings.shortcuts]);

  useAutomaticAiEditing({ ports, settings });

  useEffect(() => {
    const editorRoot = editorRootRef.current;
    if (!editorRoot) return;

    // Sidebar controls and toast actions may retain a selection in the unfocused body.
    const suppressUnfocusedBodyEdit = (event: Event) => {
      const target = event.target as Element | null;
      const input = target?.closest?.("input, textarea, select, [contenteditable]");
      if (!input?.matches(".cm-content") || !editorRoot.contains(input)) return;

      const focused = editorRoot.ownerDocument.activeElement;
      const isSidebarControl =
        focused?.matches("button, [role='treeitem'], [role='menuitem']") &&
        focused.closest(`${SIDEBAR_SURFACE_SELECTOR}, ${SIDEBAR_FOCUS_VACATES_SELECTOR}`);
      if (!isSidebarControl && !focused?.matches("[data-toast] button")) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onBeforeInput = (event: InputEvent) => {
      if (
        event.cancelable &&
        !event.isComposing &&
        event.inputType.startsWith("delete") &&
        event.inputType !== "deleteByDrag"
      ) {
        suppressUnfocusedBodyEdit(event);
      }
    };
    editorRoot.addEventListener("cut", suppressUnfocusedBodyEdit, true);
    editorRoot.addEventListener("beforeinput", onBeforeInput, true);
    return () => {
      editorRoot.removeEventListener("cut", suppressUnfocusedBodyEdit, true);
      editorRoot.removeEventListener("beforeinput", onBeforeInput, true);
    };
  }, []);

  // 绑定图片粘贴与拖拽导入监听器
  useEffect(() => {
    const pasteRuntime: PasteImageRuntime = {
      ...(ports ? { editor: ports } : {}),
      isEditorCurrent: () => portsRef.current === ports,
      ensureDocumentSaved: saveForImageInsertion,
      runFileAction: async (_label, action) => {
        try {
          await action();
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error));
        }
      },
      prepareImageInsertion: (input) =>
        ports
          ? prepareDesktopImageInsertion(ports, input)
          : { status: "unavailable", reason: "stale" },
      assetsDirectory: settings.assetsDirectory,
      requestConfirmation: (state) => useConfirmationStore.getState().requestConfirmation(state),
      prepareWorkspaceRefresh: prepareWorkspaceImageRefresh,
    };

    const cleanupDrop = bindDropImageListener(pasteRuntime);
    const cleanupPaste = bindPasteImageListener(pasteRuntime, () =>
      ports && portsRef.current === ports
        ? editorRootRef.current?.querySelector<HTMLElement>(".cm-content")
        : null,
    );

    return () => {
      cleanupDrop();
      cleanupPaste();
    };
  }, [
    settings.assetsDirectory,
    saveForImageInsertion,
    ports,
    prepareWorkspaceImageRefresh,
    showToast,
  ]);

  // 链接打开:内部文档 / 锚点 / 资产 / 外部 URL 的判定全部收敛在 controller
  // (`openWysiwygLink`)，渲染层只把通过协议白名单的 URL 交回宿主。
  // 锚点链接(`#fragment`)由 controller 交给 app-ui 解析并滚动定位。
  const handleOpenLink = (url: string): void => {
    void openWysiwygLink(url);
  };

  // `.mdx` 与未命名草稿显式开启 MDX；`.md` 交给编辑器的 `"auto"` 策略。
  // 这里只看路径、不扫 `snapshot.markdown`，常规打字不再经过 React 全文扫描。
  const isMdxDocument = useMemo(
    () => resolveMdxDocumentModePolicy(snapshot.filePath),
    [snapshot.filePath],
  );

  // 声明式命名空间只放内置插件；外部插件经 useExternalSyntaxRegistration 走命令式通道
  // （`ports.addSyntaxPlugin`），这样切换内置插件开关时的全量替换不会静默注销外部插件。
  const markdownlint = useMarkdownLintEngine();

  const activePlugins = useMemo(
    () => DESKTOP_SYNTAX_PLUGINS.filter((plugin) => settings.plugins.enabled[plugin.id] ?? true),
    [settings.plugins],
  );

  useExternalSyntaxRegistration(ports, externalPlugins);

  // 字体设置落 DOM 的两条链：
  // 1. 解析后的栈经 `resolveProseFontStack` / `resolveCodeFontStack` 注入 `--theme-font`
  //    / `--theme-mono-font`，由 AppEditor 内联到编辑器根节点；
  // 2. 本 effect 把同一份解析结果再交给 WebFont 加载器按需挂 `@font-face`。
  // 第 2 步不可省：用户手选的字体（如「霞鹜文楷」）不会被任何非宣纸主题的 CSS 声明，
  // 主题注入路径扫不到它，字体就会静默回退到苹方。空串（跟随主题默认）交给主题路径。
  const proseFontFamily = useMemo(
    () => resolveProseFontStack(settings.editor.proseFontFamily),
    [settings.editor.proseFontFamily],
  );
  const codeFontFamily = useMemo(
    () => resolveCodeFontStack(settings.editor.codeFontFamily),
    [settings.editor.codeFontFamily],
  );

  // 用 layout effect：规则要在首帧绘制前就位，否则先按回退字体量一次版再换字体。
  useLayoutEffect(() => {
    ensureWebFontsForFontStacks([proseFontFamily, codeFontFamily]);
  }, [proseFontFamily, codeFontFamily]);

  return (
    <div
      ref={editorRootRef}
      data-desktop-editor-root
      data-dictation-editor-root
      className="flex min-h-0 flex-1 flex-col"
    >
      <AppEditor
        document={runtime.document}
        plugins={activePlugins}
        markdownlint={markdownlint}
        className="min-h-0 flex-1"
        theme={{
          typography: {
            fontSize: settings.editor.wysiwygFontSize,
            proseFontFamily,
            codeFontFamily,
          },
        }}
        hidden={hidden}
        codeBlockLineNumbers={settings.editor.showCodeBlockLineNumbers}
        showInlineStyleMarkers={settings.editor.showInlineStyleMarkers}
        enableMarkdownLint={Boolean(markdownlint) && settings.editor.enableMarkdownLint}
        ariaLabel={t("sidebar.editorAria")}
        suggestionLabels={suggestionLabels}
        onSuggestionAccepted={handleSuggestionAccepted}
        mdxMode={isMdxDocument}
        mdxComponents={mdxComponents}
        resolveImageSrc={(source) =>
          resolvePreviewImageSrc(runtime.document.getSnapshot().filePath, source)
        }
        openLinkTarget={handleOpenLink}
        onRendererPortsChange={handlePortsChange}
        onQueuedExternalEditResult={(result) => {
          if (result.status === "applied" || result.status === "noop") return;
          if (result.status === "cancelled" && result.reason === "superseded") return;
          showToast(t("toasts.delayedEditFailed", { status: result.status }));
        }}
        onSyncError={(error) => {
          const detail =
            error.kind === "renderer-sync"
              ? error.delivery.status
              : error.kind === "mode-switch"
                ? error.result.error
                : error.result.status;
          showToast(t("toasts.editorSyncFailed", { detail }));
        }}
      />
    </div>
  );
}

function useAutomaticAiEditing({
  ports,
  settings,
}: {
  readonly ports: CodeMirrorEditorPorts | null;
  readonly settings: AppSettings;
}) {
  const abortControllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const distillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const portsRef = useRef<CodeMirrorEditorPorts | null>(ports);
  const lastAnalyzedTextRef = useRef<string>("");
  const recentlyAcceptedRef = useRef<Map<string, number>>(new Map());
  portsRef.current = ports;

  const criticalAiConfigKey = useMemo(() => {
    const endpoint = settings.ai.endpoints[settings.ai.provider];
    return [
      settings.ai.cloudEnabled,
      settings.ai.localModel.enabled,
      settings.ai.localModel.modelId,
      settings.ai.localModel.status,
      settings.ai.provider,
      endpoint?.baseUrl ?? "",
      endpoint?.model ?? "",
      endpoint?.apiKey ?? "",
      settings.ai.features.editing,
      settings.ai.features.continuation,
      settings.ai.features.backgroundProcessing,
      settings.ai.styleLearning.enabled,
      settings.ai.styleLearning.cloudConsent?.provider ?? "",
      settings.ai.styleLearning.cloudConsent?.origin ?? "",
    ].join("|");
  }, [settings.ai]);
  const previousCriticalAiConfigKeyRef = useRef(criticalAiConfigKey);

  useEffect(() => {
    // 当在设置中关闭全部引擎或关闭续写时，立刻撤销当前可能残留的续写建议
    const anyEngineEnabled = settings.ai.cloudEnabled || settings.ai.localModel.enabled;
    if (!anyEngineEnabled || !settings.ai.features.continuation) {
      portsRef.current?.dismissSuggestion();
      pruneSuggestionOrigins(portsRef.current);
    }
  }, [settings.ai.cloudEnabled, settings.ai.features.continuation, settings.ai.localModel.enabled]);

  useEffect(() => {
    // 设置变更（关闭 AI、切换端点、撤回写作偏好授权等）时及时中断在途请求并撤销残留建议。
    if (previousCriticalAiConfigKeyRef.current === criticalAiConfigKey) return;
    previousCriticalAiConfigKeyRef.current = criticalAiConfigKey;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    cachedDesktopAiService?.abort();
    portsRef.current?.dismissSuggestion();
    pruneSuggestionOrigins(portsRef.current);
  }, [criticalAiConfigKey]);

  const [autoModules, setAutoModules] =
    useState<Awaited<ReturnType<typeof loadAutomaticAiModules>>>();
  const anyEngineEnabled = settings.ai.cloudEnabled || settings.ai.localModel.enabled;
  useEffect(() => {
    if (!anyEngineEnabled || autoModules) return;
    let cancelled = false;
    void loadAutomaticAiModules().then(
      (modules) => {
        if (!cancelled) setAutoModules(modules);
      },
      (error: unknown) => {
        if (!cancelled) console.error("[AI Auto] 无法加载自动建议", error);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [anyEngineEnabled, autoModules]);

  useEffect(() => {
    if (!anyEngineEnabled || !autoModules) return;
    const [
      desktopAiService,
      { resolveTaskRoute, shouldSkipAutoGec },
      { getStyleProfileForRequest },
    ] = autoModules;
    // 防止已排入事件队列的回调在关闭开关后继续调度后台工作。
    let active = true;
    const autoSuggestRoute = resolveTaskRoute(settings.ai, {
      task: "unified-edit",
      trigger: "automatic",
      allowLocal: true,
    });
    const distillRoute = resolveTaskRoute(settings.ai, {
      task: "distill",
      trigger: "automatic",
      allowLocal: true,
    });
    const autoSuggestEnabled = autoSuggestRoute.ok;
    const distillEnabled = distillRoute.ok;
    if (!autoSuggestEnabled && !distillEnabled) {
      if (import.meta.env.DEV) {
        console.debug("[AI Auto] 当前路由未允许自动建议或后台提炼，跳过自动检测。");
      }
      return;
    }

    const autoSuggestDelayMs =
      autoSuggestRoute.ok && autoSuggestRoute.target === "local" ? 400 : 600;

    if (import.meta.env.DEV) {
      console.debug(
        "[AI Auto] 成功注册输入完成自动建议流水线 (优先语法润色 -> 无误触发续写, route:",
        autoSuggestRoute.ok ? autoSuggestRoute.target : "blocked",
        ")",
      );
    }

    const triggerDistillationIfEligible = (markdown: string, filePath?: string | null) => {
      if (!active || markdown.trim().length < 50) return;
      const route = resolveTaskRoute(settings.ai, {
        task: "distill",
        trigger: "automatic",
        allowLocal: true,
      });
      if (!route.ok) return;
      const docKey = filePath || "untitled";
      void desktopAiService
        .scheduleDistillation(docKey, markdown, {
          settings: settings.ai,
          onUpdate: (ctx) => {
            if (active && import.meta.env.DEV) {
              console.debug("[AI DocContext] 后台大模型文档提炼已完成:", ctx);
            }
          },
        })
        .catch(() => {});
    };

    // 组件挂载时先预热基础大纲，若文档达到长度，延迟 3 秒后在后台低优先级调度大模型宏观提炼
    const initialSnap = runtime.document.getSnapshot();
    if (distillEnabled && initialSnap.markdown.trim()) {
      desktopAiService.documentContext.getOrExtract(
        initialSnap.filePath || "untitled",
        initialSnap.markdown,
      );
      if (initialSnap.markdown.trim().length >= 50) {
        distillTimerRef.current = setTimeout(() => {
          const snap = runtime.document.getSnapshot();
          triggerDistillationIfEligible(snap.markdown, snap.filePath);
        }, 3000);
      }
    }

    const unsubscribe = runtime.document.subscribeTransitions((event) => {
      if (!active) return;
      // 换文档或重置文档时清除缓存、中断正在进行的推理，并在空闲后调度大模型提炼
      if (event.transition.kind === "document-replace") {
        lastAnalyzedTextRef.current = "";
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (distillTimerRef.current) {
          clearTimeout(distillTimerRef.current);
          distillTimerRef.current = null;
        }
        if (abortControllerRef.current) {
          abortControllerRef.current.abort();
          abortControllerRef.current = null;
        }
        cachedDesktopAiService?.abort(undefined);
        const snap = runtime.document.getSnapshot();
        const docKey = snap.filePath || "untitled";
        if (distillEnabled && snap.markdown.trim()) {
          desktopAiService.documentContext.getOrExtract(docKey, snap.markdown);
          if (snap.markdown.trim().length >= 50) {
            distillTimerRef.current = setTimeout(() => {
              const currentSnap = runtime.document.getSnapshot();
              triggerDistillationIfEligible(currentSnap.markdown, currentSnap.filePath);
            }, 3000);
          }
        }
        return;
      }

      // 模式切换时：立即取消未触发的自动续写定时器并中断在途的网络/本地模型推理请求
      if (event.transition.kind === "mode") {
        if (abortControllerRef.current) {
          abortControllerRef.current.abort();
          abortControllerRef.current = null;
        }
        cachedDesktopAiService?.abort(undefined);
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (distillTimerRef.current) {
          clearTimeout(distillTimerRef.current);
          distillTimerRef.current = null;
        }
        lastAnalyzedTextRef.current = "";
        return;
      }

      // 仅响应编辑器直接输入变更
      if (event.transition.kind !== "content" || event.transition.origin.kind !== "renderer") {
        return;
      }

      // 清除上一次未触发的定时器与未完成的请求
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      const snap = runtime.document.getSnapshot();
      cachedDesktopAiService?.abort(snap.filePath || "untitled", "completion");
      cachedDesktopAiService?.abort(snap.filePath || "untitled", "gec");

      // 用户打字时，清除旧提炼定时器；当用户完全停止打字 8 秒后（处于思考停顿状态），低优先级在后台触发大模型提炼
      if (distillTimerRef.current) {
        clearTimeout(distillTimerRef.current);
        distillTimerRef.current = null;
      }
      if (distillEnabled) {
        distillTimerRef.current = setTimeout(() => {
          const latestDocSnap = runtime.document.getSnapshot();
          triggerDistillationIfEligible(latestDocSnap.markdown, latestDocSnap.filePath);
        }, 8000);
      }

      if (!autoSuggestEnabled) {
        return;
      }

      const currentPorts = portsRef.current;
      if (!currentPorts) {
        return;
      }

      // 若当前已有建议展示（如连续按 Tab 正在消费本地多段建议队列），绝不发起新网络请求打断队列
      if (currentPorts.getSuggestion() !== null) {
        return;
      }

      // 用户停止输入后防抖 650ms (本地) / 1000ms (云端) 触发流水线
      const editSignal = runtime.document.getEditSignal?.();
      const canEdit = () =>
        !editSignal?.aborted && runtime.document.getEditSignal?.() === editSignal;
      timerRef.current = setTimeout(async () => {
        if (!active || !canEdit()) return;
        const activePorts = portsRef.current;
        if (!activePorts) {
          return;
        }
        // 如果当前已有建议展示，暂不覆盖
        if (activePorts.getSuggestion() !== null) {
          if (import.meta.env.DEV) {
            console.debug("[AI Auto] 当前已有展示中的建议，跳过本次自动检测。");
          }
          return;
        }

        const selection = activePorts.getSelectionSnapshot();
        // 仅在光标处于单点（无手动选区）时进行背景智能诊断
        if (selection.from !== selection.to) {
          return;
        }

        const snapshot = runtime.document.getSnapshot();
        const markdown = snapshot.markdown;
        const initialDocumentGeneration = snapshot.documentGeneration;
        const initialContentRevision = snapshot.contentRevision;
        const cursorPos = selection.from;

        // 获取光标前后的上下文
        const before = markdown.slice(0, cursorPos);
        const after = markdown.slice(cursorPos);

        // 定位光标所在的当前行/当前待审校句子
        const lineStart = markdown.lastIndexOf("\n", cursorPos - 1) + 1;
        const lineEndIndex = markdown.indexOf("\n", cursorPos);
        const lineEnd = lineEndIndex === -1 ? markdown.length : lineEndIndex;
        const rawLine = markdown.slice(lineStart, lineEnd);
        const currentLineText = rawLine.trim();

        // 忽略完全空白、过短前文，或处于代码块/公式块内部
        if (before.trim().length < 2 || shouldSkipAutoGec(currentLineText, before)) {
          return;
        }

        // 去重：若当前输入位置与前文完全相同则跳过
        const cacheKey = `${cursorPos}:${before}`;
        if (lastAnalyzedTextRef.current === cacheKey) {
          return;
        }

        const docKey = snapshot.filePath || "untitled";
        const abortController = new AbortController();
        abortControllerRef.current = abortController;

        // CAS 护栏：锁定发起推理时的文档版本快照
        const initialMarkdown = markdown;

        try {
          const docContext = desktopAiService.documentContext.getOrExtract(docKey, markdown);
          if (import.meta.env.DEV) {
            console.debug(
              `[AI Cursor Tab] ▶ 统一单次前向推理 (Single-Pass)... (provider: ${settings.ai.provider})`,
              { cursorPos, markdownLength: markdown.length },
            );
          }

          // 单次前向推理：模型直接决断是进行 Diff 错词修复还是 Ghost Text 行内续写
          const decision = await desktopAiService.predictUnifiedEdit(
            settings.ai,
            {
              before,
              after,
              selectedText: "",
              mode: snapshot.mode,
              document: {
                filePath: snapshot.filePath,
              },
              documentContext: docContext,
            },
            {
              isGhostText: true,
              trigger: "automatic",
              signal: abortController.signal,
              // 自动建议从不弹出授权；未授权时服务内闸门不会附带写作偏好。
              profile: getStyleProfileForRequest(settings.ai),
            },
          );

          if (
            !active ||
            !canEdit() ||
            abortControllerRef.current !== abortController ||
            abortController.signal.aborted
          ) {
            return;
          }

          // CAS 护栏校验：若文档在异步推理期间被用户打字更改，丢弃旧预测防止坐标漂移
          const latestSnap = runtime.document.getSnapshot();
          if (latestSnap.markdown !== initialMarkdown) {
            if (import.meta.env.DEV) {
              console.debug(
                "[AI Cursor Tab] ⚠️ 文档在推理期间已被用户编辑修改 (CAS mismatch)，丢弃过时建议。",
              );
            }
            return;
          }
          if (
            latestSnap.documentGeneration !== initialDocumentGeneration ||
            latestSnap.contentRevision !== initialContentRevision ||
            portsRef.current !== activePorts
          ) {
            return;
          }
          const currentSelection = activePorts.getSelectionSnapshot();
          if (
            currentSelection.clientId !== selection.clientId ||
            currentSelection.documentGeneration !== selection.documentGeneration ||
            currentSelection.contentRevision !== selection.contentRevision
          ) {
            return;
          }

          // 确认光标依然没有展示中的建议
          if (activePorts.getSuggestion() !== null) {
            return;
          }

          if (decision.action === "none" || decision.items.length === 0) {
            if (import.meta.env.DEV) {
              console.debug("[AI Cursor Tab] ⏩ 推理决策为无需修改/续写 (action: none)。");
            }
            lastAnalyzedTextRef.current = cacheKey;
            return;
          }

          // 计算微观切片在全篇文档中的绝对起始偏移量
          const microPrefixLength = decision.slicePrefixLength ?? Math.min(before.length, 1500);
          const sliceStartInDoc = before.length - microPrefixLength;

          const now = Date.now();
          for (const [key, ts] of recentlyAcceptedRef.current) {
            if (now - ts > 8_000) {
              recentlyAcceptedRef.current.delete(key);
            }
          }

          const items: SuggestionItem[] = [];

          for (const item of decision.items) {
            if (item.action === "continuation") {
              if (!settings.ai.features.continuation) {
                continue;
              }
              // Continuation: 幽灵续写锚定在当前光标处
              items.push({
                id: nextSuggestionId("auto-continuation"),
                from: cursorPos,
                to: cursorPos,
                text: item.text,
              });
            } else if (item.action === "edit") {
              if (!settings.ai.features.editing) {
                continue;
              }
              // Edit: 将相对切片坐标转为全篇绝对坐标
              const absFrom = sliceStartInDoc + item.fromOffset;
              const absTo = sliceStartInDoc + item.toOffset;

              // 循环防护：避免模型反复针对相同区间产生往复 ping-pong 建议
              const fingerprint = `${absFrom}:${absTo}:${item.text}`;
              if (recentlyAcceptedRef.current.has(fingerprint)) {
                if (import.meta.env.DEV) {
                  console.debug("[AI Cursor Tab] 拦截重复往复循环建议:", fingerprint);
                }
                continue;
              }

              // 防御校验：确认文档原字符与建议原字符严格匹配，且修改前后内容不能完全一致
              if (absFrom >= 0 && absTo <= latestSnap.markdown.length && absFrom <= absTo) {
                const docSubstring = latestSnap.markdown.slice(absFrom, absTo);
                // 剔除前后内容完全一致的建议项（无实质变更）
                if (
                  docSubstring === item.text ||
                  (item.originalText !== undefined && item.originalText === item.text)
                ) {
                  if (import.meta.env.DEV) {
                    console.debug(
                      `[AI Cursor Tab] 剔除前后内容完全一致的建议项: "${docSubstring}" === "${item.text}"`,
                    );
                  }
                  continue;
                }
                if (item.originalText && docSubstring !== item.originalText) {
                  if (import.meta.env.DEV) {
                    console.warn(
                      `[AI Cursor Tab] 防御校验丢弃幻觉项: 目标子串 "${docSubstring}" !== 原文期望 "${item.originalText}"`,
                    );
                  }
                  continue;
                }
                recentlyAcceptedRef.current.set(fingerprint, now);
                items.push({
                  id: nextSuggestionId("auto-edit"),
                  from: absFrom,
                  to: absTo,
                  text: item.text,
                  originalText: item.originalText,
                  explanation: item.reason,
                });
              }
            }
          }

          if (items.length > 0) {
            if (import.meta.env.DEV) {
              console.debug(
                `[AI Cursor Tab] ✔ 渲染流式单焦点建议 (${decision.action}, 共 ${items.length} 处预推测):`,
                items[0],
              );
            }

            showHostSuggestion(activePorts, {
              items,
              activeIndex: 0,
              cursorAnchor: cursorPos,
            });
          }

          lastAnalyzedTextRef.current = cacheKey;
        } catch (error) {
          if (import.meta.env.DEV) {
            console.warn("[AI Cursor Tab] 统一单次推理发生异常:", error);
          }
        } finally {
          if (abortControllerRef.current === abortController) {
            abortControllerRef.current = null;
          }
        }
      }, autoSuggestDelayMs);
    });

    return () => {
      active = false;
      unsubscribe();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      if (distillTimerRef.current) {
        clearTimeout(distillTimerRef.current);
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      // 提炼任务可能已进入队列或网络请求；仅取消该类任务，避免影响手动 AI 操作。
      desktopAiService.abort(undefined, "distill");
    };
  }, [anyEngineEnabled, autoModules, settings.ai]);
}
