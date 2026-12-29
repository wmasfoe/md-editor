import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  createDocumentState,
  switchEditorModeSafely,
  type DocumentState,
  type EditorMode,
} from "@md-editor/core";
import {
  AppEditor,
  EditorUiProvider,
  useEditorUiActions,
  type EditorUiActionsContextValue,
} from "@md-editor/app-ui";
import {
  type CodeMirrorEditorExternalEditResult,
  type CodeMirrorEditorPorts,
  type CodeMirrorEditorSyncError,
  type SuggestionInput,
} from "@md-editor/editor";
import { CodeMirrorEditor } from "@md-editor/editor/react";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { calloutPlugin } from "@md-editor/mdx-plugins";

interface SubscriptionDiagnostics {
  snapshotActive: number;
  snapshotSubscribed: number;
  snapshotUnsubscribed: number;
  snapshotInvalidations: number;
  transitionActive: number;
  transitionSubscribed: number;
  transitionUnsubscribed: number;
  transitionDeliveries: number;
}

interface HarnessControls {
  readonly setEditorMounted: (mounted: boolean) => void;
  /** M-5/E-0c：切换主题基底；null = 不传 theme。 */
  readonly setThemeBase: (base: "light" | "dark" | null) => void;
  readonly setFontSize: (fontSize: number | null) => void;
  readonly setCodeBlockLineNumbers: (enabled: boolean) => void;
  readonly setInlineStyleMarkers: (enabled: boolean) => void;
  readonly setPreviewVisible: (visible: boolean) => void;
  readonly rerender: () => void;
}

export interface CodeMirrorEditorHarnessDiagnostics {
  readonly cmEditorCount: number;
  readonly rendererAccess: "available" | "unavailable";
  readonly renderer: ReturnType<typeof inspectCodeMirrorEditorForTesting> | null;
  readonly rendererLifecycles: readonly ReturnType<typeof inspectCodeMirrorEditorForTesting>[];
  readonly copiedText: readonly string[];
  readonly subscriptions: Readonly<SubscriptionDiagnostics>;
  readonly syncErrorCount: number;
  readonly queuedResultCount: number;
}

export interface CodeMirrorEditorHarnessBridge {
  readonly version: 1;
  getDiagnostics(): CodeMirrorEditorHarnessDiagnostics;
  rerender(): void;
  setMode(
    mode: EditorMode,
  ): ReturnType<typeof switchEditorModeSafely> | { readonly status: "unavailable" };
  /** 传 null 表示“不传排版 props”，用于断言 CSS 继承基线。 */
  setFontSize(fontSize: number | null): void;
  setCodeBlockLineNumbers(enabled: boolean): void;
  setInlineStyleMarkers(enabled: boolean): void;
  setPreviewVisible(visible: boolean): void;
  applyExternalEdit(
    markdown: string,
  ): CodeMirrorEditorExternalEditResult | { readonly status: "unavailable" };
  /** 直接设置编辑器选区(跨平台可靠;from === to 为光标) */
  setSelection(from: number, to: number): void;
  /** 当前选区快照(renderer 标准端口) —— M9/T2 表格腿注入建议需要光标坐标 */
  getSelectionSnapshot(): { readonly from: number; readonly to: number; readonly head: number };
  /** 测试专用：注入建议队列(M9/T2 表格腿 E18) */
  showSuggestion(suggestion: SuggestionInput): void;
  /** 测试专用：当前建议项的宿主展示徽标列表（E-3 断言徽标种类） */
  getSuggestionBadges(): readonly (string | undefined)[];
  /** 测试专用：读取当前建议状态(断言是否被接受) */
  getSuggestion(): unknown | null;
  /** 测试专用：合成 IME 组合期(E19/表格 DOM 腿 composition 门控) */
  setCompositionActive(active: boolean): void;
  setCompetingEditLock(active: boolean): void;
  replaceDocument(markdown: string, mode?: EditorMode): void;
  getCopiedText(): readonly string[];
  clearCopiedText(): void;
  /** 链接打开回调收到的 URL 列表(E2E 断言点击/Mod-Enter 打开行为) */
  getOpenedLinks(): readonly string[];
  failNextClipboardWrite(message?: string): void;
  unmountEditor(): void;
  mountEditor(): void;
  /** B-4：打开查找面板（真实 @codemirror/search，只有真 EditorView 才有 plugin）。 */
  openFind(): boolean;
  /** B-4：打开替换面板。 */
  openReplace(): boolean;
  /** B-4：当前是否存在搜索面板 DOM，以及焦点是否在面板内。 */
  getSearchPanelState(): { readonly open: boolean; readonly focusedInside: boolean };
  /** M-5/E-0c：切换主题基底（light/dark），不重建编辑器。 */
  setThemeBase(base: "light" | "dark" | null): void;
  /** M-5：撤销栈深度（主题切换前后应保持不变）。 */
  getUndoDepth(): number;
  /** harness 完全就绪(React 挂载完成,controls 可用);E2E 轮询避免初始化竞态 */
  isReady(): boolean;
}

declare global {
  interface Window {
    __CODEMIRROR_EDITOR_E2E__?: CodeMirrorEditorHarnessBridge;
  }
}

function createScrollDocument(): string {
  return Array.from({ length: 320 }, (_, index) => `Line ${String(index + 1).padStart(3, "0")}`)
    .join("\n")
    .concat("\n");
}

function createInstrumentedDocument(): {
  readonly document: DocumentState;
  readonly diagnostics: SubscriptionDiagnostics;
} {
  const core = createDocumentState({ markdown: createScrollDocument() });
  const diagnostics: SubscriptionDiagnostics = {
    snapshotActive: 0,
    snapshotSubscribed: 0,
    snapshotUnsubscribed: 0,
    snapshotInvalidations: 0,
    transitionActive: 0,
    transitionSubscribed: 0,
    transitionUnsubscribed: 0,
    transitionDeliveries: 0,
  };

  const document: DocumentState = Object.freeze({
    ...core,
    subscribeSnapshot(listener: Parameters<DocumentState["subscribeSnapshot"]>[0]) {
      diagnostics.snapshotActive += 1;
      diagnostics.snapshotSubscribed += 1;
      const unsubscribe = core.subscribeSnapshot(() => {
        diagnostics.snapshotInvalidations += 1;
        listener();
      });
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        diagnostics.snapshotActive -= 1;
        diagnostics.snapshotUnsubscribed += 1;
        unsubscribe();
      };
    },
    subscribeTransitions(listener: Parameters<DocumentState["subscribeTransitions"]>[0]) {
      diagnostics.transitionActive += 1;
      diagnostics.transitionSubscribed += 1;
      const unsubscribe = core.subscribeTransitions((event) => {
        diagnostics.transitionDeliveries += 1;
        listener(event);
      });
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        diagnostics.transitionActive -= 1;
        diagnostics.transitionUnsubscribed += 1;
        unsubscribe();
      };
    },
  });

  return { document, diagnostics };
}

export function installCodeMirrorEditorHarness(
  rootElement: HTMLElement,
  strictMode: boolean,
  mdxMode = false,
): void {
  const runtime = createInstrumentedDocument();
  const standalone = new URLSearchParams(window.location.search).has("standalone");
  let standalonePorts: CodeMirrorEditorPorts | null = null;
  // MDX E2E 白名单:官方 Callout 组件(纯 metadata,不执行组件代码)
  const mdxRegistry = createBuiltInMdxRegistry([calloutPlugin]);
  // 链接打开回调的收集器(E2E 断言点击/Mod-Enter 触发)
  const openedLinks: string[] = [];
  const rendererLifecycles: CodeMirrorEditorPorts[] = [];
  const syncErrors: CodeMirrorEditorSyncError[] = [];
  const queuedResults: CodeMirrorEditorExternalEditResult[] = [];
  const copiedText: string[] = [];
  let actions: EditorUiActionsContextValue | null = null;
  let controls: HarnessControls | null = null;
  let externalSequence = 0;
  let releaseCompetingEdit: (() => void) | undefined;
  let nextClipboardFailure: Error | null = null;

  function requireControls(): HarnessControls {
    if (!controls) throw new Error("The CodeMirror editor harness is not ready.");
    return controls;
  }

  function getRendererAccess() {
    return (
      (standalone && standalonePorts
        ? { status: "available" as const, ports: standalonePorts }
        : actions?.getRendererPorts()) ?? {
        status: "unavailable" as const,
        reason: "editor-not-mounted" as const,
      }
    );
  }

  const bridge: CodeMirrorEditorHarnessBridge = Object.freeze({
    version: 1,
    getDiagnostics() {
      const access = getRendererAccess();
      return Object.freeze({
        cmEditorCount: rootElement.querySelectorAll(".cm-editor").length,
        rendererAccess: access.status,
        renderer:
          access.status === "available" ? inspectCodeMirrorEditorForTesting(access.ports) : null,
        rendererLifecycles: Object.freeze(
          rendererLifecycles.map((ports) => inspectCodeMirrorEditorForTesting(ports)),
        ),
        copiedText: Object.freeze([...copiedText]),
        subscriptions: Object.freeze({ ...runtime.diagnostics }),
        syncErrorCount: syncErrors.length,
        queuedResultCount: queuedResults.length,
      });
    },
    rerender() {
      requireControls().rerender();
    },
    setMode(mode: EditorMode) {
      const access = getRendererAccess();
      if (access.status !== "available") return { status: "unavailable" as const };
      return switchEditorModeSafely(runtime.document, mode, {
        operationId: `browser:mode:${mode}:${runtime.document.getSnapshot().stateRevision}`,
        renderer: access.ports.mode,
      });
    },
    setFontSize(fontSize: number | null) {
      requireControls().setFontSize(fontSize);
    },
    setCodeBlockLineNumbers(enabled: boolean) {
      requireControls().setCodeBlockLineNumbers(enabled);
    },
    setInlineStyleMarkers(enabled: boolean) {
      requireControls().setInlineStyleMarkers(enabled);
    },
    setPreviewVisible(visible: boolean) {
      requireControls().setPreviewVisible(visible);
    },
    applyExternalEdit(markdown: string) {
      const access = getRendererAccess();
      if (access.status !== "available") return { status: "unavailable" as const };
      const snapshot = runtime.document.getSnapshot();
      externalSequence += 1;
      return access.ports.applyExternalEdit({
        operationId: `browser:external:${externalSequence}`,
        markdown,
        expectedGeneration: snapshot.documentGeneration,
        expectedContentRevision: snapshot.contentRevision,
        selection: "preserve-offset-clamped",
      });
    },
    openFind() {
      const access = getRendererAccess();
      return access.status === "available" ? access.ports.openFind() : false;
    },
    openReplace() {
      const access = getRendererAccess();
      return access.status === "available" ? access.ports.openReplace() : false;
    },
    getSearchPanelState() {
      const panel = document.querySelector(".cm-search-liquid-panel");
      const active = document.activeElement;
      return {
        open: panel !== null,
        focusedInside: panel !== null && active !== null && panel.contains(active),
      };
    },
    setThemeBase(base: "light" | "dark" | null) {
      requireControls().setThemeBase(base);
    },
    getUndoDepth() {
      // 复用已有 probe（`undoDepth` 已在 RendererTestingProbe 上），不新增端口。
      // 不用 `this`：bridge 是 Object.freeze 字面量，方法里的 `this` 在严格模式下不可靠。
      const access = getRendererAccess();
      if (access.status !== "available") return 0;
      return inspectCodeMirrorEditorForTesting(access.ports).undoDepth;
    },
    setSelection(from: number, to: number) {
      const access = getRendererAccess();
      if (access.status === "available") {
        access.ports.focus();
        access.ports.setSelection(from, to);
      }
    },
    getSelectionSnapshot() {
      const access = getRendererAccess();
      if (access.status !== "available") {
        return { from: 0, to: 0, head: 0 };
      }
      return access.ports.getSelectionSnapshot();
    },
    showSuggestion(suggestion: SuggestionInput) {
      const access = getRendererAccess();
      if (access.status === "available") {
        access.ports.showSuggestion(suggestion);
      }
    },
    getSuggestionBadges() {
      const access = getRendererAccess();
      if (access.status !== "available") return [];
      const suggestion = access.ports.getSuggestion();
      return (suggestion?.items ?? []).map((item) => item.badge);
    },
    getSuggestion() {
      const access = getRendererAccess();
      return access.status === "available" ? access.ports.getSuggestion() : null;
    },
    setCompositionActive(active: boolean) {
      // 与 EditorE2eBridge 同款实现（e2e-bridge.ts:152-160）：
      // 派发 compositionstart/compositionend 驱动 CM6 的 `view.composing`。
      const content = document.querySelector<HTMLElement>(".cm-content");
      if (!content) {
        throw new Error("CodeMirror content is not mounted.");
      }
      content.dispatchEvent(
        new CompositionEvent(active ? "compositionstart" : "compositionend", { bubbles: true }),
      );
    },
    setCompetingEditLock(active: boolean) {
      if (!active) {
        releaseCompetingEdit?.();
        releaseCompetingEdit = undefined;
        return;
      }
      if (releaseCompetingEdit) return;
      const snapshot = runtime.document.getSnapshot();
      const result = runtime.document.reserveExternalEdit({
        operationId: "browser:competing-edit",
        expectedGeneration: snapshot.documentGeneration,
        expectedContentRevision: snapshot.contentRevision,
      });
      if (result.status !== "reserved") throw new Error("Could not reserve the competing edit.");
      releaseCompetingEdit = () =>
        runtime.document.releaseExternalEdit(result.reservation, "cancelled");
    },
    replaceDocument(markdown: string, mode?: EditorMode) {
      runtime.document.replaceDocument(
        { markdown, savedMarkdown: markdown, mode },
        { kind: "command", commandId: "file.open" },
      );
    },
    getCopiedText() {
      return Object.freeze([...copiedText]);
    },
    clearCopiedText() {
      copiedText.length = 0;
    },
    getOpenedLinks() {
      return Object.freeze([...openedLinks]);
    },
    failNextClipboardWrite(message = "Harness clipboard write failed.") {
      nextClipboardFailure = new Error(message);
    },
    unmountEditor() {
      requireControls().setEditorMounted(false);
    },
    mountEditor() {
      requireControls().setEditorMounted(true);
    },
    isReady() {
      return controls !== null;
    },
  });

  function HarnessApp() {
    const [editorMounted, setEditorMounted] = useState(true);
    const [fontSize, setFontSize] = useState<number | null>(16);
    const [themeBase, setThemeBase] = useState<"light" | "dark" | null>(null);
    const [codeBlockLineNumbers, setCodeBlockLineNumbers] = useState(false);
    // E-7 冷启动：由 URL 参数决定首帧的开关值（不经过任何 toggle 事务）。
    const [inlineStyleMarkers, setInlineStyleMarkers] = useState(
      new URLSearchParams(window.location.search).get("inlineStyleMarkers") === "1",
    );
    const [previewVisible, setPreviewVisible] = useState(false);
    const [, setRenderSequence] = useState(0);

    controls = {
      setEditorMounted,
      setFontSize,
      setThemeBase,
      setCodeBlockLineNumbers,
      setInlineStyleMarkers,
      setPreviewVisible,
      rerender: () => setRenderSequence((sequence) => sequence + 1),
    };

    // Exercise the community component without application providers as well as AppEditor.
    const EditorComponent = standalone ? CodeMirrorEditor : AppEditor;
    const content = (
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          height: 360,
          width: 720,
        }}
      >
        {editorMounted ? (
          <EditorComponent
            document={runtime.document}
            theme={
              fontSize === null && themeBase === null
                ? undefined
                : {
                    ...(themeBase === null ? {} : { base: themeBase }),
                    ...(fontSize === null ? {} : { typography: { fontSize } }),
                  }
            }
            codeBlockLineNumbers={codeBlockLineNumbers}
            showInlineStyleMarkers={inlineStyleMarkers}
            hidden={previewVisible}
            writeClipboardText={async (text) => {
              if (nextClipboardFailure) {
                const error = nextClipboardFailure;
                nextClipboardFailure = null;
                throw error;
              }
              copiedText.push(text);
            }}
            onSyncError={(error) => syncErrors.push(error)}
            onQueuedExternalEditResult={(result) => queuedResults.push(result)}
            mdxMode={mdxMode}
            mdxComponents={mdxRegistry}
            openLinkTarget={(url) => openedLinks.push(url)}
            onRendererPortsChange={(ports) => {
              standalonePorts = ports;
              if (ports && rendererLifecycles.at(-1) !== ports) {
                rendererLifecycles.push(ports);
              }
            }}
          />
        ) : null}
        {previewVisible ? (
          <div
            data-testid="asset-preview"
            style={{ position: "absolute", inset: 0, background: "white" }}
          />
        ) : null}
      </div>
    );
    return standalone ? (
      content
    ) : (
      <EditorUiProvider markdown={runtime.document.getSnapshot().markdown} showToast={() => {}}>
        <ActionCapture onActions={(value) => (actions = value)} />
        {content}
      </EditorUiProvider>
    );
  }

  const app = <HarnessApp />;
  createRoot(rootElement).render(strictMode ? <StrictMode>{app}</StrictMode> : app);
  window.__CODEMIRROR_EDITOR_E2E__ = bridge;
}

function ActionCapture({
  onActions,
}: {
  readonly onActions: (actions: EditorUiActionsContextValue) => void;
}) {
  onActions(useEditorUiActions());
  return null;
}
