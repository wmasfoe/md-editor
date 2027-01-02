import type { DocumentMetrics } from "./markdown/document-metrics.ts";
import { controllerByRenderer } from "./renderer/view-adapter.ts";
import {
  cancelPendingExternalEdit,
  refreshDocumentEditPolicy,
} from "./renderer/controller/document-protocol.ts";
import {
  switchEditorModeSafely,
  synchronizeRendererEvent,
  type DocumentMutationResult,
  type DocumentState,
  type DocumentSnapshot,
  type EditorMode,
  type ExternalEditFinalizeReceipt,
  type ExternalEditReservationResult,
  type ModeRendererPort,
  type ModeSwitchResult,
  type MutationBusyResult,
  type MutationRejectedResult,
  type RendererSyncDeliveryResult,
} from "@md-editor/core";
import {
  createCodeMirrorRenderer,
  configureRendererMdxMode,
  configureRendererSyntaxPluginHostPorts,
  type CodeMirrorRendererOptions,
  type CodeBlockLineNumberPortResult,
  type InlineStyleMarkerPortResult,
  type MarkdownLintPortResult,
  type MarkdownLintTarget,
  type MarkdownLintTargetState,
  type CodeMirrorRenderer,
  type ExternalEditRequest,
  type ExternalEditResult,
  type MdxModePolicy,
  type SelectionClientRect,
} from "./renderer/index.ts";
import type {
  SuggestionInput,
  SuggestionLabels,
  SuggestionAcceptedEvent,
} from "./wysiwyg/view/suggestion-model.ts";
import type {
  EditorSelectionSnapshot,
  InsertBlockResult,
  SelectionReplacementRequest,
  SelectionReplacementResult,
} from "./renderer/controller/selection-replacement.ts";
import type {
  CjkTypographyApplyResult,
  CjkTypographyPlan,
  CjkTypographyPlanResult,
} from "./typography/cjk-typography.ts";
import type {
  EditorMessageTranslator,
  MarkdownSyntaxPlugin,
  GraphicalCodeBlockEditorRequest,
  SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";
import type { Disposable } from "@md-editor/plugin-sdk";
import type { MarkdownLintRunResult, MarkdownLintFixAllResult } from "./lint/commands.ts";
import type { MarkdownLintEngine } from "./lint/engine.ts";
import type { Diagnostic } from "@codemirror/lint";
import type { DocumentLinterOptions } from "./lint/types.ts";
import {
  prepareImageInsertion,
  type ImageInsertionOptions,
  type PreparedImageInsertion,
} from "./image-insertion.ts";
import type { MdxComponentsLookup } from "./wysiwyg/projections/mdx-projection.ts";
export type { MdxComponentsLookup } from "./wysiwyg/projections/mdx-projection.ts";

export type CodeMirrorEditorClipboardWriter = (text: string) => Promise<void>;

export type CodeMirrorEditorExternalEditSettlement = { readonly operationId: string } & (
  | { readonly status: "applied"; readonly receipt: ExternalEditFinalizeReceipt }
  | Exclude<ExternalEditResult, { readonly status: "applied" | "queued-composition" }>
  | MutationBusyResult
  | MutationRejectedResult
);

export type CodeMirrorEditorExternalEditResult =
  | CodeMirrorEditorExternalEditSettlement
  | {
      readonly status: "queued-composition";
      readonly operationId: string;
      readonly settled: Promise<CodeMirrorEditorExternalEditSettlement>;
    };

export interface CodeMirrorEditorPorts {
  readonly clientId: string;
  readonly mode: ModeRendererPort;
  applyExternalEdit(request: ExternalEditRequest): CodeMirrorEditorExternalEditResult;
  /** Capture the selection before storing an image, then inject the resolved image address. */
  prepareImageInsertion(options?: ImageInsertionOptions): PreparedImageInsertion;
  setCodeBlockLineNumbers(enabled: boolean): CodeBlockLineNumberPortResult;
  setInlineStyleMarkers(enabled: boolean): InlineStyleMarkerPortResult;
  setMarkdownLint(enabled: boolean): MarkdownLintPortResult;
  /** Atomically configure the lint engine and enabled state. */
  configureMarkdownLint(target: MarkdownLintTarget): MarkdownLintPortResult;
  /** 当前 lint 配置快照（测试与宿主自检用）。 */
  getMarkdownLintState(): MarkdownLintTargetState;
  /**
   * 运行期注入/替换 lint 引擎。
   *
   * 引擎改走动态 import 后，它通常比视图晚到；这条通道让宿主在引擎就绪时补上，
   * 而不必重建视图（重建会丢选区、撤销栈与 IME 状态）。
   */
  setMarkdownLintEngine(engine: MarkdownLintEngine | undefined): MarkdownLintPortResult;
  recomputeMarkdownLint(): MarkdownLintPortResult;
  setLanguage(language: string | undefined): MarkdownLintPortResult;
  /** Coordinate editor visibility and restore its scroll position when shown. */
  setHostVisibility(hidden: boolean): void;
  showSuggestion(suggestion: SuggestionInput): void;
  setSuggestionLabels(labels: SuggestionLabels | undefined): void;
  acceptSuggestion(): boolean;
  dismissSuggestion(): boolean;
  getSuggestion(): SuggestionInput | null;
  /** Read cached counters only when the renderer represents this exact snapshot. */
  getDocumentMetrics?(
    snapshot: Pick<DocumentSnapshot, "documentGeneration" | "contentRevision">,
  ): DocumentMetrics | null;
  getSelectionSnapshot(): EditorSelectionSnapshot;
  /** Insert Markdown at the captured selection, as one undoable edit. */
  insertBlock(markdown: string, snapshot: EditorSelectionSnapshot): InsertBlockResult;
  /**
   * Optional read-only metadata for hosts that guard multi-cursor edits.
   * Existing third-party port objects remain valid without implementing it.
   */
  getSelectionRangeCount?(): number;
  /**
   * Optional read-only client-space caret rect for overlay positioning;
   * callers must fall back gracefully when a port implementation omits it.
   */
  getSelectionClientRect?(): SelectionClientRect | null;
  /**
   * 落地宿主已获用户授权的选区替换（AI 建议、外部桥接）。
   *
   * 版本/范围/原文任一不符即 `stale`，组合输入中为 `composing`，两者都不改文档；
   * 成功时单事务 + 独立历史，用户一次撤销即可整体回退。
   */
  applySelectionReplacement(request: SelectionReplacementRequest): SelectionReplacementResult;
  /**
   * 中文排版规范化：用编辑器自己的语法覆盖度 + 当前选区产出可预览的编辑计划。
   *
   * 受保护范围（代码、链接目标、裸 URL、YAML、HTML、MDX 属性）由语法侧判定，
   * 宿主不需要也不应该重复解析 Markdown。返回的 plan 自带文档版本与原文，
   * 展示 diff 后经 {@link applyCjkTypographyPlan} 确认落地。
   */
  planCjkTypography(): CjkTypographyPlanResult;
  /** 确认应用：版本/选区/原文任一不符即 `stale`（不改文档），否则单事务写入并可一次撤销。 */
  applyCjkTypographyPlan(plan: CjkTypographyPlan): CjkTypographyApplyResult;
  undo(): boolean;
  redo(): boolean;
  /** D-3 块操作：上移块 */
  moveBlockUp(): boolean;
  /** D-3 块操作：下移块 */
  moveBlockDown(): boolean;
  /** D-3 块操作：复制块 */
  duplicateBlock(): boolean;
  /** D-3 块操作：删除块 */
  deleteBlock(): boolean;
  /** 执行 Markdown 常用格式化命令 */
  executeFormatting(commandId: string): boolean;
  openGraphicalCodeBlockEditor(request: GraphicalCodeBlockEditorRequest): boolean;
  /** 打开文档内查找面板 */
  openFind(): boolean;
  /** 打开文档内替换面板 */
  openReplace(): boolean;
  /** 替换编辑器键位整表（含图形编辑）；缺项即解绑，未调用时沿用默认值。 */
  setKeymaps(customKeymaps: ReadonlyMap<string, string>): void;
  /** D-2 视图模式：切换专注模式，返回切换后状态 */
  toggleFocusMode(): boolean;
  /** D-2 视图模式：切换打字机模式，返回切换后状态 */
  toggleTypewriterMode(): boolean;
  /**
   * D-2/S1(b) 视图模式：**回读**视图轴（专注/打字机）真实开关态。
   *
   * 渲染层的 `focusModeField` / `typewriterModeField` 是单一事实源；
   * 宿主菜单镜像记的是「最近一次已知勾选态」，文档边界等事件后必须用它校对并**重同步**（MED-4）。
   */
  getViewModeState(): { readonly focus: boolean; readonly typewriter: boolean };
  focus(): void;
  /** Set the selection. Pass `scrollIntoView: false` to leave the viewport in place. */
  setSelection(from: number, to: number, options?: { readonly scrollIntoView?: boolean }): void;
  scrollToLine(
    line: number,
    options?: { readonly select?: boolean; readonly focus?: boolean },
  ): boolean;
  requestMeasure(): void;
  /**
   * 组合输入（IME）是否进行中：宿主据此推迟视口重排与桥接上报，
   * 避免 iOS WebKit 在组合期把 pre-edit（拼音）当作普通文本提交。
   */
  isComposing(): boolean;
  /** 将当前未提交的投影控件/表单（例如 WYSIWYG 表格单元格）同步刷新到底层文档 */
  flushPendingEdits(): boolean;
  /** Flushes widget drafts before protection is applied. False leaves the draft editable. */
  settlePendingEdits?(): boolean;
  /** Cancels a write queued behind IME without disturbing the composition. */
  cancelPendingExternalEdit?(): void;
  /** Updates the view in place after the host changes its document edit signal. */
  refreshDocumentEditPolicy?(): void;
  /** Effective read-only state, including restrictions from other extensions. */
  isReadOnly?(): boolean;
  /** 全量替换声明式插件集合（不清除 `addSyntaxPlugin` 的注册）。 */
  setSyntaxPlugins(plugins: readonly MarkdownSyntaxPlugin[]): void;
  /** 增量安装一个插件，返回可卸载句柄（与 `plugin-sdk` 的 register 同语义）。 */
  addSyntaxPlugin(plugin: MarkdownSyntaxPlugin): Disposable;
  /** 执行文档 MarkdownLint 与链接检查，将诊断结果同步分发至视口 */
  runDocumentLint(options?: DocumentLinterOptions): Promise<readonly Diagnostic[]>;
  /** 运行或切换 Markdown 规范检查，分发诊断并打开问题面板（若已开启则 Toggle Off 关闭） */
  runMarkdownLint(config?: Record<string, unknown>): MarkdownLintRunResult;
  /** 一键自动修复所有支持自动修复的 Markdown 规范问题 */
  fixAllMarkdownLint(config?: Record<string, unknown>): MarkdownLintFixAllResult;
  /** 清除 Markdown 规范检查状态（波浪线与底部面板） */
  clearMarkdownLint(): void;
}

export type CodeMirrorEditorSyncError =
  | {
      readonly kind: "renderer-sync";
      readonly delivery: Extract<RendererSyncDeliveryResult, { readonly status: "sync-error" }>;
    }
  | {
      readonly kind: "local-change-rejected";
      readonly result: Exclude<DocumentMutationResult, { readonly status: "applied" | "noop" }>;
    }
  | {
      /** 内置 `Mod-/` 的两阶段模式切换失败（渲染器拒绝或核心 CAS 失败）。 */
      readonly kind: "mode-switch";
      readonly result: Extract<ModeSwitchResult, { readonly ok: false }>;
    };

export interface CodeMirrorEditorBridgeOptions {
  readonly parent: HTMLElement;
  /**
   * 是否自动注入编辑器自带样式（默认 true）。
   * 只在创建时读取：运行时改它需要重建编辑器。
   */
  readonly injectStyles?: boolean;
  /** CSP nonce，透传给自动注入的 `<style nonce>`。只在创建时读取。 */
  readonly styleNonce?: string;
  /**
   * 语法插件宿主端口（媒体查看器、callout widget 等）。
   * 缺省用渲染器自带实现；传 `{}` 可让插件优雅降级。
   */
  readonly syntaxPluginHostPorts?: SyntaxPluginHostPorts;
  /** 专注模式遮罩强度（0.30–0.50，越界会被夹紧）。 */
  readonly focusDimOpacity?: number;
  /** Per-editor lint language; omitted values follow the host document. */
  readonly language?: string;
  readonly translateEditorMessage?: EditorMessageTranslator | undefined;
  readonly document: DocumentState;
  readonly resolveImageSrc?: (source: string) => string;
  readonly writeClipboardText?: CodeMirrorEditorClipboardWriter;
  /** MDX 模式策略(透传给 renderer) */
  readonly mdxMode?: MdxModePolicy;
  /** MDX 组件白名单(透传给 renderer;纯 metadata) */
  readonly mdxComponents?: MdxComponentsLookup;
  /** 链接打开回调(透传给 renderer;宿主决策内部文件 vs 外部链接) */
  readonly openLinkTarget?: (url: string) => void;
  /** Set false if the host reserves Mod+Enter for its own action. */
  readonly footnoteNavigationShortcut?: boolean;
  readonly onCursorLineChange?: (line: number) => void;
  /** 是否开启实时 Markdown 规范检查（默认 false） */
  readonly enableMarkdownLint?: boolean;
  /** 宿主注入的 lint 引擎（`{ lint }` 来自 `markdownlint/sync`）。 */
  readonly markdownlint?: MarkdownLintEngine;
  /** 可选语法扩展插件列表（声明式） */
  readonly plugins?: readonly MarkdownSyntaxPlugin[];
  readonly suggestionLabels?: SuggestionLabels;
  readonly onSuggestionAccepted?: (event: SuggestionAcceptedEvent) => void;
  readonly onSyncError: (error: CodeMirrorEditorSyncError) => void;
  readonly onQueuedExternalEditResult: (result: CodeMirrorEditorExternalEditSettlement) => void;
}

export interface CodeMirrorEditorBridge {
  readonly ports: CodeMirrorEditorPorts;
  destroy(): void;
}

/**
 * Instance-bound private channel used by AppEditor to ask this mounted editor
 * to re-read host translations after real i18n resource mutations. Kept off the
 * public port contract and never exported from the package entrypoints.
 */
const INTERNAL_REFRESH_EDITOR_MESSAGES = Symbol.for(
  "@md-editor/editor/internal:refresh-editor-messages",
);

const rendererByPorts = new WeakMap<
  CodeMirrorEditorPorts,
  {
    readonly renderer: CodeMirrorRenderer;
    readonly document: DocumentState;
    readonly isDestroyed: () => boolean;
  }
>();

function defaultWriteClipboardText(text: string): Promise<void> {
  const writeText = globalThis.navigator?.clipboard?.writeText;
  if (typeof writeText !== "function") {
    return Promise.reject(
      new Error("Clipboard write is unavailable: navigator.clipboard.writeText is not available."),
    );
  }
  return writeText.call(globalThis.navigator.clipboard, text);
}

function releaseReservation(
  document: DocumentState,
  reservation: Extract<
    ExternalEditReservationResult,
    { readonly status: "reserved" }
  >["reservation"],
  reason: Parameters<DocumentState["releaseExternalEdit"]>[1],
): void {
  document.releaseExternalEdit(reservation, reason);
}

/**
 * Module-scoped counter for opaque edit-access tokens so snapshots stay serializable
 * (`structuredClone` / `postMessage` / IPC) and never collide across bridge instances.
 */
let nextEditAccessTokenId = 0;

export function createCodeMirrorEditorBridge(
  options: CodeMirrorEditorBridgeOptions,
): CodeMirrorEditorBridge {
  let destroyed = false;

  const reportSyncError = (error: CodeMirrorEditorSyncError) => {
    try {
      options.onSyncError(error);
    } catch {
      // Consumer diagnostics must not interrupt CM6 transaction delivery.
    }
  };

  const queuedSettlements = new Map<
    string,
    (result: CodeMirrorEditorExternalEditSettlement) => void
  >();
  const settleQueued = (result: CodeMirrorEditorExternalEditSettlement): void => {
    const resolve = queuedSettlements.get(result.operationId);
    if (!resolve) return;
    queuedSettlements.delete(result.operationId);
    const settlement = Object.freeze(result);
    resolve(settlement);
    try {
      options.onQueuedExternalEditResult(settlement);
    } catch (error) {
      console.error("[queued external edit callback failed]", error);
    }
  };

  function submitExternalEdit(
    request: ExternalEditRequest,
  ):
    | CodeMirrorEditorExternalEditSettlement
    | Extract<ExternalEditResult, { status: "queued-composition" }> {
    const { operationId } = request;
    if (destroyed) return { status: "cancelled", operationId, reason: "destroyed" };
    if (request.signal?.aborted) return { status: "cancelled", operationId, reason: "aborted" };
    const result = options.document.reserveExternalEdit(request);
    if (result.status !== "reserved") return { ...result, operationId };

    // Queue admission does not mutate core. Release before renderer callbacks can reenter.
    if (renderer.isComposing) {
      releaseReservation(options.document, result.reservation, "composition-deferred");
      const admission = renderer.applyReservedExternalEdit(request);
      if (admission.status === "applied") {
        // Defensive recovery: composition admission must queue, never apply a write.
        // If a custom or future renderer breaks that invariant, restore the view to the
        // core snapshot and settle as reconcile-required instead of throwing at the host.
        renderer.reconcile(options.document.getSnapshot());
        return { status: "reconcile-required", operationId };
      }
      return { ...admission, operationId };
    }

    let rendered: ExternalEditResult;
    try {
      rendered = renderer.applyReservedExternalEdit(request);
    } catch (error) {
      releaseReservation(options.document, result.reservation, "renderer-failed");
      throw error;
    }
    if (rendered.status === "applied") {
      const receipt = options.document.finalizeExternalEdit(result.reservation, rendered.receipt);
      return { status: "applied", operationId, receipt };
    }
    releaseReservation(
      options.document,
      result.reservation,
      rendered.status === "noop" ? "renderer-noop" : "renderer-failed",
    );
    return { ...rendered, operationId };
  }

  function createQueuedSettlement(
    operationId: string,
  ): Promise<CodeMirrorEditorExternalEditSettlement> {
    return new Promise<CodeMirrorEditorExternalEditSettlement>((resolve) => {
      queuedSettlements.set(operationId, resolve);
    });
  }

  function applyExternalEdit(request: ExternalEditRequest): CodeMirrorEditorExternalEditResult {
    const { operationId } = request;
    if (queuedSettlements.has(operationId)) return { status: "reconcile-required", operationId };
    // Register before admission: a custom renderer may report readiness synchronously from
    // inside the call, and settling into a missing resolver would leave the promise pending.
    const settled = createQueuedSettlement(operationId);
    try {
      const result = submitExternalEdit(request);
      if (result.status === "queued-composition") return { ...result, settled };
      queuedSettlements.delete(operationId);
      return result;
    } catch (error) {
      queuedSettlements.delete(operationId);
      throw error;
    }
  }

  // 内置 view.toggleSource：实现定义在 renderer 创建之后（它需要 renderer 与 mode 端口），
  // 用可回填的引用持有，避免先有鸡还是先有蛋。
  const toggleSourceMode = { current: (): boolean => false };

  const rendererOptions: CodeMirrorRendererOptions = {
    parent: options.parent,
    injectStyles: options.injectStyles,
    styleNonce: options.styleNonce,
    syntaxPluginHostPorts: options.syntaxPluginHostPorts,
    focusDimOpacity: options.focusDimOpacity,
    markdownlint: options.markdownlint,
    language: options.language,
    translateEditorMessage: options.translateEditorMessage,
    initialSnapshot: options.document.getSnapshot(),
    getEditSignal: () => options.document.getEditSignal?.(),
    // Older custom states remain valid, but cannot authorize guarded graphical edits.
    isDocumentBusy: () => options.document.isMutationBusy?.() ?? true,
    commitLocalEdit(request, originalMarkdown, install) {
      if (destroyed || options.document.getSnapshot().markdown !== originalMarkdown) return false;
      const result = options.document.reserveExternalEdit(request);
      if (result.status !== "reserved") return false;
      let receipt: ReturnType<typeof install> = null;
      try {
        receipt = install();
      } finally {
        if (!receipt) releaseReservation(options.document, result.reservation, "renderer-failed");
      }
      if (!receipt) return false;
      options.document.finalizeExternalEdit(result.reservation, receipt);
      return true;
    },
    resolveImagePreview: ({ source }) => options.resolveImageSrc?.(source) ?? source,
    writeClipboardText: options.writeClipboardText ?? defaultWriteClipboardText,
    mdxMode: options.mdxMode ?? false,
    mdxComponents: options.mdxComponents,
    openLinkTarget: options.openLinkTarget,
    footnoteNavigationShortcut: options.footnoteNavigationShortcut,
    onCursorLineChange: options.onCursorLineChange,
    plugins: options.plugins,
    suggestionLabels: options.suggestionLabels,
    onSuggestionAccepted: options.onSuggestionAccepted,
    enableMarkdownLint: options.enableMarkdownLint,
    onEditorChange(change) {
      const result = options.document.applyEditorChange(change.markdown, change.origin);
      if (result.status !== "applied" && result.status !== "noop") {
        renderer.reconcile(options.document.getSnapshot());
        reportSyncError({ kind: "local-change-rejected", result });
      }
    },
    onQueuedExternalEditReady(request) {
      try {
        const result = submitExternalEdit(request);
        if (result.status !== "queued-composition") settleQueued(result);
      } catch (error) {
        settleQueued({ status: "reconcile-required", operationId: request.operationId });
        throw error;
      }
    },
    onQueuedExternalEditCancelled(result) {
      settleQueued(result);
    },
    // 编辑器自己完成"切换源码/所见即所得"：这是内置键位，宿主不需要再绑 ⌘/。
    onToggleSourceMode: () => toggleSourceMode.current(),
  };
  const renderer = createCodeMirrorRenderer(rendererOptions);
  const protocol = controllerByRenderer.get(renderer)?.portContext();
  const editAccessTokens = new WeakMap<AbortSignal, string>();
  const typographySignals = new WeakMap<CjkTypographyPlan, AbortSignal>();
  const editSignal = () => options.document.getEditSignal?.();
  const editAccessTokenFor = (signal: AbortSignal | undefined): string | undefined => {
    if (!signal) return undefined;
    let token = editAccessTokens.get(signal);
    if (!token) {
      token = `edit-access-${++nextEditAccessTokenId}`;
      editAccessTokens.set(signal, token);
    }
    return token;
  };
  const isEditAccessStale = (token: string | undefined): boolean => {
    const currentSignal = editSignal();
    if (!currentSignal) return false;
    if (currentSignal.aborted) return true;
    // Fail closed when the host enables document edit protection: missing or mismatched
    // tokens cannot bypass lock/unlock invalidation via manual field-by-field requests.
    return token !== editAccessTokenFor(currentSignal);
  };
  const refreshEditPolicy = () => {
    if (protocol && refreshDocumentEditPolicy(protocol, editSignal())) renderer.dismissSuggestion();
  };

  const unsubscribeTransitions = options.document.subscribeTransitions((event) => {
    const delivery = synchronizeRendererEvent(options.document, renderer, event);
    if (delivery.status === "sync-error") {
      reportSyncError({ kind: "renderer-sync", delivery });
    }
    // File identity can change on Save As or rename without rebuilding the view.
    if (event.transition.kind === "metadata" || event.transition.kind === "save-settled") {
      refreshEditPolicy();
    }
  });

  const mode: ModeRendererPort = Object.freeze({
    applyMode: renderer.applyMode,
    rollbackMode: renderer.rollbackMode,
  });

  // 两阶段切换：渲染器先应用 → 核心做 CAS 提交 → 失败自动回滚。
  // 宿主自己绑这个键时也得走同一条路径，所以把它内置在这里更安全。
  toggleSourceMode.current = () => {
    if (destroyed) return false;
    const snapshot = options.document.getSnapshot();
    const nextMode: EditorMode = snapshot.mode === "wysiwyg" ? "source" : "wysiwyg";
    // 先把渲染器里尚未提交的输入刷给核心，避免切换时丢字
    renderer.flushPendingEdits();
    const result = switchEditorModeSafely(options.document, nextMode, {
      operationId: `bridge:mode:${Date.now()}`,
      renderer: mode,
      origin: { kind: "command", commandId: "view.toggleSource" },
    });
    if (!result.ok) {
      // 不再静默失败：宿主可以通过既有的 onSyncError 通道提示用户。
      reportSyncError({ kind: "mode-switch", result });
    }
    return result.ok;
  };
  const ports = Object.freeze({
    clientId: renderer.clientId,
    mode,
    applyExternalEdit,
    prepareImageInsertion: (insertionOptions?: ImageInsertionOptions) =>
      prepareImageInsertion(
        options.document,
        renderer,
        (request) => {
          if (destroyed)
            return { status: "cancelled", operationId: request.operationId, reason: "destroyed" };
          const result = applyExternalEdit(request);
          if (result.status === "applied") renderer.focus();
          return result;
        },
        insertionOptions,
      ),
    // The frozen renderer facade binds its methods to its controller.
    moveBlockUp: renderer.moveBlockUp,
    moveBlockDown: renderer.moveBlockDown,
    duplicateBlock: renderer.duplicateBlock,
    deleteBlock: renderer.deleteBlock,
    executeFormatting: renderer.executeFormatting,
    openGraphicalCodeBlockEditor: renderer.openGraphicalCodeBlockEditor,
    openFind: renderer.openFind,
    openReplace: renderer.openReplace,
    setKeymaps: renderer.setKeymaps,
    toggleFocusMode: renderer.toggleFocusMode,
    toggleTypewriterMode: renderer.toggleTypewriterMode,
    getViewModeState: renderer.getViewModeState,
    setCodeBlockLineNumbers: renderer.setCodeBlockLineNumbers,
    setInlineStyleMarkers: renderer.setInlineStyleMarkers,
    setMarkdownLint: renderer.setMarkdownLint,
    configureMarkdownLint: renderer.configureMarkdownLint,
    getMarkdownLintState: renderer.getMarkdownLintState,
    setMarkdownLintEngine: renderer.setMarkdownLintEngine,
    recomputeMarkdownLint: renderer.recomputeMarkdownLint,
    setLanguage: renderer.setLanguage,
    setHostVisibility: renderer.setHostVisibility,
    showSuggestion: (suggestion: SuggestionInput) => {
      if (!protocol?.view.state.readOnly) renderer.showSuggestion(suggestion);
    },
    setSuggestionLabels: renderer.setSuggestionLabels,
    acceptSuggestion: renderer.acceptSuggestion,
    dismissSuggestion: renderer.dismissSuggestion,
    getSuggestion: renderer.getSuggestion,
    getDocumentMetrics: (
      snapshot: Pick<DocumentSnapshot, "documentGeneration" | "contentRevision">,
    ) => renderer.getDocumentMetrics?.(snapshot) ?? null,
    getSelectionSnapshot: () => {
      const selection = renderer.getSelectionSnapshot();
      const token = editAccessTokenFor(editSignal());
      return token ? Object.freeze({ ...selection, editAccessToken: token }) : selection;
    },
    insertBlock: (markdown: string, selection: EditorSelectionSnapshot) => {
      if (isEditAccessStale(selection.editAccessToken)) {
        return { status: "stale" as const, reason: "document" as const };
      }
      return renderer.insertBlock(markdown, selection);
    },
    getSelectionRangeCount: () => renderer.getSelectionRangeCount?.() ?? 1,
    getSelectionClientRect: () => renderer.getSelectionClientRect?.() ?? null,
    applySelectionReplacement: (request: SelectionReplacementRequest) => {
      if (isEditAccessStale(request.editAccessToken)) {
        return { status: "stale" as const, reason: "document" as const };
      }
      return renderer.applySelectionReplacement(request);
    },
    planCjkTypography: () => {
      const result = renderer.planCjkTypography();
      const signal = editSignal();
      if (signal && result.status === "planned") typographySignals.set(result.plan, signal);
      return result;
    },
    applyCjkTypographyPlan: (plan: CjkTypographyPlan) => {
      const signal = typographySignals.get(plan);
      if (signal?.aborted || (signal && signal !== editSignal())) {
        return { status: "stale" as const, reason: "document" as const };
      }
      return renderer.applyCjkTypographyPlan(plan);
    },
    undo: renderer.undo,
    redo: renderer.redo,
    focus: renderer.focus,
    setSelection: renderer.setSelection,
    scrollToLine: renderer.scrollToLine,
    requestMeasure: renderer.requestMeasure,
    isComposing: () => renderer.isComposing,
    flushPendingEdits: renderer.flushPendingEdits,
    settlePendingEdits: () =>
      !destroyed && !renderer.isComposing && (protocol?.view.settlePendingEdits?.() ?? false),
    cancelPendingExternalEdit: () => {
      if (protocol) cancelPendingExternalEdit(protocol);
    },
    refreshDocumentEditPolicy: refreshEditPolicy,
    isReadOnly: () => protocol?.view.state.readOnly ?? false,
    setSyntaxPlugins: renderer.setSyntaxPlugins,
    addSyntaxPlugin: renderer.addSyntaxPlugin,
    runDocumentLint: renderer.runDocumentLint,
    runMarkdownLint: renderer.runMarkdownLintCommand,
    fixAllMarkdownLint: renderer.fixAllMarkdownLint,
    clearMarkdownLint: renderer.clearMarkdownLint,
    [INTERNAL_REFRESH_EDITOR_MESSAGES]: () => {
      if (destroyed) return;
      controllerByRenderer.get(renderer)?.refreshEditorMessages();
    },
  }) as CodeMirrorEditorPorts;
  rendererByPorts.set(ports, {
    renderer,
    document: options.document,
    isDestroyed: () => destroyed,
  });

  return Object.freeze({
    ports,
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;
      // Settle anything still queued so hosts awaiting `settled` never hang after teardown.
      // Deleting the current entry while iterating a Map's keys is well-defined.
      for (const operationId of queuedSettlements.keys()) {
        settleQueued({ status: "cancelled", operationId, reason: "destroyed" });
      }
      unsubscribeTransitions();
      renderer.destroy();
    },
  });
}

function requireRendererForPorts(ports: CodeMirrorEditorPorts): CodeMirrorRenderer {
  const binding = rendererByPorts.get(ports);
  if (!binding) {
    throw new Error("The editor ports were not created by this package instance.");
  }
  return binding.renderer;
}

/** @internal Package-private binding for the desktop asset adapter. */
export function getDesktopImageContext(ports: CodeMirrorEditorPorts) {
  const binding = rendererByPorts.get(ports);
  if (!binding || binding.isDestroyed()) return null;
  const view = controllerByRenderer.get(binding.renderer)?.portContext().view.editorView;
  return view ? { ...binding, view } : null;
}

/**
 * **包内私有**：按端口重配 MDX 模式配置槽。
 *
 * 不放进 `CodeMirrorEditorPorts`（那是公开 API）：React 层拿到 ports 后经这个
 * 包内函数驱动，只有布尔值真正变化时才生效。端口不是本包创建的会抛错，
 * 与 `getRendererForTesting` 同一道校验。
 */
export function setPortsMdxMode(
  ports: CodeMirrorEditorPorts,
  enabled: MdxModePolicy,
): { readonly status: "applied" | "noop" | "destroyed" } {
  return configureRendererMdxMode(requireRendererForPorts(ports), enabled);
}

/** @internal Package-private host port reconfiguration for the React adapter. */
export function setPortsSyntaxPluginHostPorts(
  ports: CodeMirrorEditorPorts,
  hostPorts: SyntaxPluginHostPorts | undefined,
): void {
  configureRendererSyntaxPluginHostPorts(requireRendererForPorts(ports), hostPorts);
}

/** @internal Used only by the package's testing entrypoint. */
export function getRendererForTesting(ports: CodeMirrorEditorPorts): CodeMirrorRenderer {
  return requireRendererForPorts(ports);
}
