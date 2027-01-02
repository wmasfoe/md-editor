import { lintLanguageField } from "../lint/markdown-lint-i18n.ts";
/**
 * @file controller.ts
 * @description CodeMirror 渲染器控制器：持有协议状态、编排视图与投影扩展，并驱动端口语义。
 *
 * 本模块只保留"状态持有 + 编排"残余；可独立成簇的行为已抽为接收显式上下文的协作器：
 * - 模式切换视口/光标记忆 → `controller/mode-viewport.ts`
 * - 语法插件注册/替换 → `controller/plugin-management.ts`
 * - 选区钳制 → `controller/selection.ts`
 * - 文档协议与本地事务发布 → `controller/document-protocol.ts`
 * - 根扩展装配 → `controller/root-extensions.ts`
 *
 * 对外门面（`CodeMirrorRenderer`）由 `renderer/index.ts` 在控制器之后装配，避免 TDZ。
 */
import {
  commitIsolatedViewEdit,
  commitViewTransaction,
} from "./controller/isolated-edit-commit.ts";
import { Compartment, EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import type { ViewUpdate } from "@codemirror/view";
import { injectEditorStyles } from "../styles/index.ts";
import { MarkdownLintController } from "./controller/markdown-lint.ts";
import { applyMdxMode, currentMdxMode, type MdxModePortResult } from "./controller/mdx-mode.ts";
import { attachOptionalModuleRefresh } from "./controller/optional-modules.ts";
import type {
  DocumentSnapshot,
  DocumentStateEvent,
  EditorMode,
  ModePortResult,
  ModeReceipt,
  ModeRequest,
  RendererSyncResult,
} from "@md-editor/core";
import { WysiwygDiagnostics } from "../diagnostics.ts";
import type { RendererTransactionOrigin } from "../origin.ts";
import {
  syntaxPluginHostPortsFacet,
  syntaxPluginTranslatorFacet,
  SyntaxPluginRegistry,
  type GraphicalCodeBlockEditorRequest,
  type MarkdownSyntaxPlugin,
  type SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";
import type { Disposable } from "@md-editor/plugin-sdk";
import { setViewSyntaxPluginHostPorts } from "../plugins/syntax-plugin-ports.ts";
import {
  suggestionLabelsFacet,
  type SuggestionInput,
  type SuggestionLabels,
} from "../wysiwyg/view/suggestion-model.ts";
import {
  dispatchModeChangeWithMemory,
  type ModeViewportContext,
} from "./controller/mode-viewport.ts";
import {
  createImperativeSyntaxRegistration,
  replaceSyntaxPlugins,
  type SyntaxPluginContext,
} from "./controller/plugin-management.ts";
import { clampSelection } from "./controller/selection.ts";
import { TransactionLedger } from "./controller/transaction-ledger.ts";
import {
  acceptViewSuggestion,
  clearViewMarkdownLint,
  deleteViewBlock,
  dismissViewSuggestion,
  EditorMessageRefresh,
  duplicateViewBlock,
  executeViewFormatting,
  executeViewHistory,
  fixAllViewMarkdownLint,
  flushPendingViewEdits,
  moveViewBlockDown,
  moveViewBlockUp,
  openViewFind,
  openViewReplace,
  readViewSuggestion,
  readViewModeState,
  runViewMarkdownLint,
  scrollViewToLine,
  applyEditorKeymapOverrides,
  type editorKeymapOverrideEffects,
  readCurrentMode,
  setViewInlineStyleMarkers,
  setViewCodeBlockLineNumbers,
  setViewSelection,
  setViewLanguage,
  showViewSuggestion,
  toggleViewFocusMode,
  toggleViewTypewriterMode,
} from "./controller/view-operations.ts";
import type {
  CodeBlockLineNumberPortResult,
  InlineStyleMarkerPortResult,
  MarkdownLintPortResult,
  MdxModePolicy,
  CodeMirrorRendererControllerOptions,
  CodeMirrorRendererOptions,
  ExternalEditCancellationReason,
  ExternalEditRequest,
  ExternalEditResult,
  RendererViewAdapter,
  RendererViewFactory,
  RendererTestingProbeInternal,
  ViewAxisState,
} from "./types.ts";
import {
  handleViewUpdate,
  sync,
  reconcile,
  applyReservedExternalEdit,
  applyMode,
  rollbackMode,
  notifyExternalEditCancellation,
  type DocumentProtocolContext,
} from "./controller/document-protocol.ts";
import { createInitialEditorState, createRootExtensions } from "./controller/root-extensions.ts";
import {
  GraphicalCodeEditorCoordinator,
  isGraphicalCodeEditorBusy,
} from "./graphical-code-editor.ts";
import { createRendererProbe } from "./controller/probe.ts";
import { setHostVisibility } from "./controller/host-visibility.ts";
import { disposeInsertionHighlight } from "./controller/selection-replacement.ts";
import { createCompositionBindings, ExternalEditSlot } from "./controller/composition.ts";
import { cancelDocumentLint } from "../lint/pending-document-lint.ts";
import {
  executeDocumentLint,
  type DocumentLinterOptions,
  type MarkdownLintRunResult,
  type MarkdownLintFixAllResult,
} from "../lint/index.ts";
import { type Diagnostic } from "@codemirror/lint";
let nextRendererId = 1;
export class CodeMirrorRendererController {
  readonly clientId: string;
  readonly #viewId: string;
  readonly #rootExtensionId: string;
  readonly #options: CodeMirrorRendererOptions;
  readonly #controllerOptions: CodeMirrorRendererControllerOptions;
  readonly #modeCompartment = new Compartment();
  readonly #markdownLanguageCompartment = new Compartment();
  readonly #syntaxRegistryCompartment = new Compartment();
  readonly #suggestionLabelsCompartment = new Compartment();
  readonly #formattingKeymapCompartment = new Compartment();
  readonly #editorKeymapCompartment = new Compartment();
  readonly #syntaxRegistry: SyntaxPluginRegistry;
  readonly #rootExtensions: readonly Extension[];
  readonly #view: RendererViewAdapter;
  readonly #wysiwygDiagnostics = new WysiwygDiagnostics();
  #stateEpochSequence = 1;
  #stateEpochId: string;
  #documentGeneration: number;
  #stateRevision: number;
  #contentRevision: number;
  #persistenceStatus: DocumentSnapshot["persistenceStatus"]["kind"];
  #codeBlockLineNumbers = false;
  #inlineStyleMarkers = false;
  #keymapEffects: ReturnType<typeof editorKeymapOverrideEffects> | undefined;
  readonly #markdownLint: MarkdownLintController;
  #suggestionLabels: SuggestionLabels | undefined;
  #compositionActive = false;
  readonly #messageRefresh = new EditorMessageRefresh(
    () => this.#view,
    () => this.isComposing,
  );
  readonly refreshEditorMessages = this.#messageRefresh.request;
  readonly #queuedExternalEdit = new ExternalEditSlot((id) =>
    this.#notifyCancellation(id, "aborted"),
  );
  #pendingExternalEdit: Pick<ExternalEditRequest, "operationId"> | null = null;
  #pendingModeReceipt: ModeReceipt | null = null;
  #pendingLocalSequences: number[] = [];
  #highestPublishedRendererSequence = 0;
  #lastAcknowledgedRendererSequence = 0;
  #viewDestructionCount = 0;
  #explicitStateCreationCount = 0;
  #stateReplacementCount = 0;
  readonly #ledger = new TransactionLedger();
  #graphicalCodeEditors!: GraphicalCodeEditorCoordinator;
  #lastSyncStatus: RendererSyncResult["status"] | null = null;
  #lastErrorCode: string | null = null;
  #hiddenViewState: { readonly focused: boolean; readonly scrollTop: number } | null = null;
  #visibilityRestoreSequence = 0;
  #modeScrollRestoreSequence = 0;
  /** S7：快照重装载后的滚动恢复序列（防过期回调覆盖用户滚动） */
  #reconcileScrollRestoreSequence = 0;
  readonly #modeScrollTopsByMode = new Map<EditorMode, number>();
  readonly #modeCursorPosByMode = new Map<EditorMode, number>();
  #destroyed = false;
  /** 可选重依赖（HTML 消毒 / MDX 解析 / 粘贴转换）的预加载与就绪重算接线。 */
  #optionalModules = attachOptionalModuleRefresh(() => this.#view);
  constructor(
    options: CodeMirrorRendererOptions,
    viewFactory: RendererViewFactory,
    controllerOptions: CodeMirrorRendererControllerOptions,
  ) {
    const rendererId = nextRendererId++;
    this.clientId = `cm-client-${rendererId}`;
    this.#viewId = `cm-view-${rendererId}`;
    this.#rootExtensionId = `cm-root-${rendererId}`;
    this.#stateEpochId = `cm-state-${rendererId}-${this.#stateEpochSequence}`;
    this.#options = options;
    this.#controllerOptions = controllerOptions;
    this.#suggestionLabels = options.suggestionLabels;

    // 渲染器自持样式：默认注入（幂等，按固定 id），宿主零配置即得正确外观。
    if (options.injectStyles !== false)
      injectEditorStyles({ document: options.parent.ownerDocument, nonce: options.styleNonce });

    const initialSnapshot = options.initialSnapshot;
    this.#documentGeneration = initialSnapshot.documentGeneration;
    this.#stateRevision = initialSnapshot.stateRevision;
    this.#contentRevision = initialSnapshot.contentRevision;
    this.#persistenceStatus = initialSnapshot.persistenceStatus.kind;
    this.#markdownLint = new MarkdownLintController({
      initialSnapshot,
      enabled: options.enableMarkdownLint ?? false,
      engine: options.markdownlint,
      getView: () => this.#view,
      isDestroyed: () => this.#destroyed,
    });
    this.#syntaxRegistry = new SyntaxPluginRegistry(options.plugins ?? []);
    this.#graphicalCodeEditors = new GraphicalCodeEditorCoordinator({
      view: () => this.#view,
      registry: this.#syntaxRegistry,
      parent: options.parent,
      defaultTranslateEditorMessage: options.translateEditorMessage,
      translateEditorMessage: (key, fallback) =>
        this.#view.state.facet(syntaxPluginTranslatorFacet)?.(key, fallback) ?? fallback,
      getDocumentState: () => ({
        documentGeneration: this.#documentGeneration,
        contentRevision: this.#contentRevision,
        stateRevision: this.#stateRevision,
        editSignal: options.getEditSignal?.(),
      }),
      isBusy: () => this.#isGraphicalEditBusy(),
      isComposing: () => this.isComposing,
      isDestroyed: () => this.#destroyed,
    });
    const composition = createCompositionBindings(() => this.#documentProtocolContext());
    this.#rootExtensions = createRootExtensions({
      language: () => (this.#view ? this.#view.state.field(lintLanguageField) : options.language),
      finishComposition: composition.onCompositionEnd,
      commitIsolatedEdit: (spec) => this.#documentProtocolContext().commitIsolatedEdit(spec),
      runPropertyHistory: (direction) =>
        executeViewHistory(this.#documentProtocolContext(), direction),
      editGraphicalCodeBlock: () => this.#graphicalCodeEditors.openShortcut(),
      formattingKeymapCompartment: this.#formattingKeymapCompartment,
      editorKeymapCompartment: this.#editorKeymapCompartment,
      handleViewUpdate: (update) => this.#handleViewUpdate(update),
      options,
      startComposition: composition.onCompositionStart,
      syntaxRegistry: this.#syntaxRegistry,
      syntaxRegistryCompartment: this.#syntaxRegistryCompartment,
      wysiwygDiagnostics: this.#wysiwygDiagnostics,
    });

    // 会话初始：尚无「上一次视图轴状态」⇒ 两开关均关（宿主持久化偏好不属本批范围）
    const initialState = this.#createState(initialSnapshot, { focus: false, typewriter: false });
    this.#view = viewFactory({ ...composition, parent: options.parent, state: initialState });
  }

  /**
   * 组合输入（IME）是否进行中。`#compositionActive` 是本渲染器的投影守卫标记，
   * `#view.isComposing` 是 CodeMirror 视图/DOM 层事实，两者取或即"用户正在拼字"。
   * 宿主（移动端壳子）用它决定是否推迟视口重排与桥接上报：iOS WebKit 在组合期
   * 重排/让原生 UI 重建时会把 pre-edit（拼音）当作普通文本提前提交。
   */
  get isComposing(): boolean {
    return this.#compositionActive || this.#view.isComposing;
  }

  get probe(): RendererTestingProbeInternal {
    return createRendererProbe(this.#view, this.#wysiwygDiagnostics, this.#ledger, {
      clientId: this.clientId,
      viewId: this.#viewId,
      stateEpochId: this.#stateEpochId,
      rootExtensionId: this.#rootExtensionId,
      documentGeneration: this.#documentGeneration,
      stateRevision: this.#stateRevision,
      contentRevision: this.#contentRevision,
      codeBlockLineNumbers: this.#codeBlockLineNumbers,
      inlineStyleMarkers: this.#inlineStyleMarkers,
      viewDestructionCount: this.#viewDestructionCount,
      explicitStateCreationCount: this.#explicitStateCreationCount,
      stateReplacementCount: this.#stateReplacementCount,
      highestPublishedRendererSequence: this.#highestPublishedRendererSequence,
      lastAcknowledgedRendererSequence: this.#lastAcknowledgedRendererSequence,
      queuedExternalEditOperationId: this.#queuedExternalEdit.request?.operationId ?? null,
      pendingExternalEditOperationId: this.#pendingExternalEdit?.operationId ?? null,
      pendingModeOperationId: this.#pendingModeReceipt?.operationId ?? null,
      persistenceStatus: this.#persistenceStatus,
      lastSyncStatus: this.#lastSyncStatus,
      lastErrorCode: this.#lastErrorCode,
      destroyed: this.#destroyed,
    });
  }

  sync(event: DocumentStateEvent): RendererSyncResult {
    return sync(this.#documentProtocolContext(), event);
  }
  reconcile(snapshot: DocumentSnapshot): RendererSyncResult {
    return reconcile(this.#documentProtocolContext(), snapshot);
  }
  applyReservedExternalEdit(request: ExternalEditRequest): ExternalEditResult {
    return applyReservedExternalEdit(this.#documentProtocolContext(), request);
  }
  applyMode(request: ModeRequest): ModePortResult {
    return applyMode(this.#documentProtocolContext(), request);
  }
  rollbackMode(receipt: ModeReceipt): void {
    rollbackMode(this.#documentProtocolContext(), receipt);
  }
  setInlineStyleMarkers(enabled: boolean): InlineStyleMarkerPortResult {
    if (this.#destroyed) {
      return { status: "destroyed" };
    }
    if (enabled === this.#inlineStyleMarkers) {
      return { status: "noop" };
    }
    setViewInlineStyleMarkers(this.#view, enabled);
    this.#inlineStyleMarkers = enabled;
    return { status: "applied" };
  }

  /** lint 端口（开关 / 引擎注入 / 重算）由协作者自持。 */
  get markdownLintPorts(): MarkdownLintController {
    return this.#markdownLint;
  }

  setMdxMode(enabled: MdxModePolicy): MdxModePortResult {
    return applyMdxMode(this.#view, enabled, this.#destroyed);
  }

  setSyntaxPluginHostPorts(ports: SyntaxPluginHostPorts | undefined): void {
    if (!this.#destroyed)
      setViewSyntaxPluginHostPorts(this.#view, this.#graphicalCodeEditors.hostPorts(ports));
  }

  setLanguage(language: string | undefined): MarkdownLintPortResult {
    return setViewLanguage(this.#view, language, this.#markdownLint.enabled, this.#destroyed);
  }

  setCodeBlockLineNumbers(enabled: boolean): CodeBlockLineNumberPortResult {
    if (this.#destroyed) {
      return { status: "destroyed" };
    }
    if (enabled === this.#codeBlockLineNumbers) {
      return { status: "noop" };
    }
    setViewCodeBlockLineNumbers(this.#view, enabled);
    this.#codeBlockLineNumbers = enabled;
    this.#wysiwygDiagnostics.recordCodeBlockLineNumbersToggle();
    return { status: "applied" };
  }

  setHostVisibility(hidden: boolean): void {
    setHostVisibility(this.#documentProtocolContext(), hidden);
  }

  showSuggestion(suggestion: SuggestionInput): void {
    if (!this.#destroyed) showViewSuggestion(this.#view, suggestion);
  }

  setSuggestionLabels(labels: SuggestionLabels | undefined): void {
    if (this.#destroyed) return;
    this.#suggestionLabels = labels;
    this.#view.dispatch({
      effects: this.#suggestionLabelsCompartment.reconfigure(suggestionLabelsFacet.of(labels)),
    });
  }

  acceptSuggestion(): boolean {
    return !this.#destroyed && acceptViewSuggestion(this.#view);
  }

  moveBlockUp(): boolean {
    return !this.#destroyed && moveViewBlockUp(this.#view);
  }

  moveBlockDown(): boolean {
    return !this.#destroyed && moveViewBlockDown(this.#view);
  }

  toggleFocusMode(): boolean {
    return !this.#destroyed && toggleViewFocusMode(this.#view);
  }

  toggleTypewriterMode(): boolean {
    return !this.#destroyed && toggleViewTypewriterMode(this.#view);
  }

  getViewModeState(): { readonly focus: boolean; readonly typewriter: boolean } {
    return readViewModeState(this.#view);
  }

  duplicateBlock(): boolean {
    return !this.#destroyed && duplicateViewBlock(this.#view);
  }

  deleteBlock(): boolean {
    return !this.#destroyed && deleteViewBlock(this.#view);
  }

  executeFormatting(commandId: string): boolean {
    if (this.#destroyed) return false;
    return executeViewFormatting(this.#documentProtocolContext(), commandId);
  }

  openGraphicalCodeBlockEditor(request: GraphicalCodeBlockEditorRequest): boolean {
    return this.#graphicalCodeEditors.open(request);
  }

  #isGraphicalEditBusy(): boolean {
    return isGraphicalCodeEditorBusy({
      destroyed: this.#destroyed,
      documentBusy: this.#options.isDocumentBusy?.() ?? false,
      hasPendingExternalEdit: this.#pendingExternalEdit !== null,
      hasQueuedExternalEdit: this.#queuedExternalEdit.request !== null,
      hasPendingModeChange: this.#pendingModeReceipt !== null,
      requiresReconcile: this.#lastSyncStatus === "reconcile-required",
    });
  }

  openFind(): boolean {
    return !this.#destroyed && openViewFind(this.#view);
  }
  openReplace(): boolean {
    return !this.#destroyed && openViewReplace(this.#view);
  }
  setKeymaps(customKeymaps: ReadonlyMap<string, string>): void {
    if (this.#destroyed) return;
    this.#keymapEffects = applyEditorKeymapOverrides(
      this.#view,
      [this.#formattingKeymapCompartment, this.#editorKeymapCompartment],
      () => this.#graphicalCodeEditors.openShortcut(),
      this.#options.onToggleSourceMode,
      customKeymaps,
      () => this.openFind(),
      () => this.openReplace(),
    );
  }
  dismissSuggestion(): boolean {
    return !this.#destroyed && dismissViewSuggestion(this.#view);
  }
  getSuggestion(): SuggestionInput | null {
    return this.#destroyed ? null : readViewSuggestion(this.#view);
  }
  focus(): void {
    if (!this.#destroyed) this.#view.focus();
  }

  /**
   * 设置编辑器选区(编辑器标准能力,供宿主定位/测试)。
   * from === to 时为光标;范围按文档长度钳制。
   */
  setSelection(from: number, to: number, scrollIntoView?: boolean): void {
    if (!this.#destroyed) {
      setViewSelection(this.#view, from, to, scrollIntoView);
    }
  }

  scrollToLine(
    line: number,
    options?: { readonly select?: boolean; readonly focus?: boolean },
  ): boolean {
    return this.#destroyed ? false : scrollViewToLine(this.#view, line, options);
  }

  requestMeasure(): void {
    if (!this.#destroyed) this.#requestMeasure();
  }

  flushPendingEdits(): boolean {
    return flushPendingViewEdits(this.#view, this.#destroyed);
  }

  async runDocumentLint(options?: DocumentLinterOptions): Promise<readonly Diagnostic[]> {
    return this.#destroyed ? [] : executeDocumentLint(this.#view, options);
  }

  runMarkdownLintCommand(config?: Record<string, unknown>): MarkdownLintRunResult {
    return this.#destroyed
      ? { total: 0, errors: 0, warnings: 0 }
      : runViewMarkdownLint(this.#view, config);
  }

  fixAllMarkdownLint(config?: Record<string, unknown>): MarkdownLintFixAllResult {
    return this.#destroyed
      ? { appliedCount: 0, remainingCount: 0 }
      : fixAllViewMarkdownLint(this.#view, config);
  }

  clearMarkdownLint(): void {
    if (!this.#destroyed) clearViewMarkdownLint(this.#view);
  }

  destroy(): void {
    if (this.#destroyed) return;
    const queued = this.#queuedExternalEdit.request;
    this.#queuedExternalEdit.replace(null);
    this.#compositionActive = false;
    this.#messageRefresh.dispose();
    this.#hiddenViewState = null;
    this.#visibilityRestoreSequence += 1;
    this.#modeScrollTopsByMode.clear();
    this.#modeCursorPosByMode.clear();
    this.#destroyed = true;
    cancelDocumentLint(this.#view, "all");
    this.#optionalModules();
    disposeInsertionHighlight(this.#view.state);
    this.#graphicalCodeEditors.destroy();
    this.#view.destroy();
    this.#viewDestructionCount += 1;
    this.#pendingExternalEdit = null;
    this.#pendingModeReceipt = null;
    this.#pendingLocalSequences = [];
    if (queued) {
      this.#notifyCancellation(queued.operationId, "destroyed");
    }
  }

  #requestMeasure(afterMeasure?: () => void): void {
    this.#ledger.countMeasure();
    this.#view.requestMeasure(afterMeasure);
  }

  #createState(
    snapshot: DocumentSnapshot,
    viewAxisAlignment: ViewAxisState,
    selection: EditorSelection = EditorSelection.single(0),
  ): EditorState {
    this.#explicitStateCreationCount += 1;
    const state = createInitialEditorState({
      snapshot,
      viewAxis: viewAxisAlignment,
      selection,
      rootExtensions: this.#rootExtensions,
      editSignal: this.#options.getEditSignal?.(),
      codeBlockLineNumbers: this.#codeBlockLineNumbers,
      inlineStyleMarkers: this.#inlineStyleMarkers,
      modeCompartment: this.#modeCompartment,
      markdownLintCompartment: this.#markdownLint.compartment,
      markdownLintEngineCompartment: this.#markdownLint.engineCompartment,
      markdownLintEngine: this.#markdownLint.engine,
      markdownLintEnabled: this.#markdownLint.enabled,
      markdownLanguageCompartment: this.#markdownLanguageCompartment,
      syntaxRegistry: this.#syntaxRegistry,
      syntaxPluginHostPorts: this.#graphicalCodeEditors.hostPorts(
        this.#view?.state.facet(syntaxPluginHostPortsFacet) ?? this.#options.syntaxPluginHostPorts,
      ),
      useNativeCodeLanguages: this.#controllerOptions.useNativeCodeLanguages,
      wysiwygDiagnostics: this.#wysiwygDiagnostics,
      suggestionLabelsCompartment: this.#suggestionLabelsCompartment,
      suggestionLabels: this.#suggestionLabels,
      mdxMode: currentMdxMode(this.#view, this.#options.mdxMode ?? false),
    });
    return this.#keymapEffects ? state.update({ effects: this.#keymapEffects }).state : state;
  }

  #handlingViewUpdate = false;
  #handleViewUpdate(update: ViewUpdate): void {
    this.#handlingViewUpdate = true;
    try {
      handleViewUpdate(this.#documentProtocolContext(), update);
    } finally {
      this.#handlingViewUpdate = false;
    }
    this.#messageRefresh.onViewUpdate(update);
  }

  #performModeChange(mode: EditorMode, origin: RendererTransactionOrigin): void {
    dispatchModeChangeWithMemory(this.#modeViewportContext(), mode, origin);
  }

  /** 控制器持有的模式记忆状态以显式上下文交给协作器读写（避免反向运行期依赖）。 */
  #modeViewportContext(): ModeViewportContext {
    return {
      view: this.#view,
      modeCompartment: this.#modeCompartment,
      scrollTopsByMode: this.#modeScrollTopsByMode,
      cursorPosByMode: this.#modeCursorPosByMode,
      currentMode: () => readCurrentMode(this.#view),
      documentGeneration: () => this.#documentGeneration,
      isDestroyed: () => this.#destroyed,
      beginRestoreSequence: () => ++this.#modeScrollRestoreSequence,
      isCurrentRestore: (sequence) => this.#modeScrollRestoreSequence === sequence,
      requestMeasure: (afterMeasure) => this.#requestMeasure(afterMeasure),
    };
  }

  portContext(): DocumentProtocolContext {
    return this.#documentProtocolContext();
  }

  /** Helpers receive only protocol inputs; all mutable storage stays in this controller. */
  #documentProtocolContext(): DocumentProtocolContext {
    // Object accessors require a stable lexical owner to read live private state.
    // oxlint-disable-next-line typescript/no-this-alias
    const owner = this;
    const context: DocumentProtocolContext = {
      options: this.#options,
      clientId: this.clientId,
      commitIsolatedEdit: (spec) =>
        commitIsolatedViewEdit(context, spec, owner.#options.onSuggestionAccepted),
      commitViewTransaction: (transaction) =>
        !owner.#isGraphicalEditBusy() &&
        !owner.isComposing &&
        !owner.#handlingViewUpdate &&
        commitViewTransaction(context, transaction, owner.#options.commitLocalEdit),
      acceptSnapshotBookkeeping: (snapshot) => owner.#acceptSnapshotBookkeeping(snapshot),
      clampedSelection: (length) => clampSelection(owner.#view.state.selection, length),
      clearPendingProtocolState: () => owner.#clearPendingProtocolState(),
      get compositionActive() {
        return owner.#compositionActive;
      },
      set compositionActive(value) {
        owner.#compositionActive = value;
      },
      get contentRevision() {
        return owner.#contentRevision;
      },
      createState: (snapshot, alignment, selection) =>
        owner.#createState(snapshot, alignment, selection),
      currentMode: () => readCurrentMode(owner.#view),
      get destroyed() {
        return owner.#destroyed;
      },
      get documentGeneration() {
        return owner.#documentGeneration;
      },
      get hiddenViewState() {
        return owner.#hiddenViewState;
      },
      set hiddenViewState(value) {
        owner.#hiddenViewState = value;
      },
      get highestPublishedRendererSequence() {
        return owner.#highestPublishedRendererSequence;
      },
      set highestPublishedRendererSequence(value) {
        owner.#highestPublishedRendererSequence = value;
      },
      get lastAcknowledgedRendererSequence() {
        return owner.#lastAcknowledgedRendererSequence;
      },
      set lastAcknowledgedRendererSequence(value) {
        owner.#lastAcknowledgedRendererSequence = value;
      },
      get lastSyncStatus() {
        return owner.#lastSyncStatus;
      },
      get lastErrorCode() {
        return owner.#lastErrorCode;
      },
      set lastErrorCode(value) {
        owner.#lastErrorCode = value;
      },
      ledger: this.#ledger,
      modeCompartment: this.#modeCompartment,
      modeCursorPosByMode: this.#modeCursorPosByMode,
      modeScrollTopsByMode: this.#modeScrollTopsByMode,
      notifyCancellation: (operationId, reason) => owner.#notifyCancellation(operationId, reason),
      get pendingExternalEdit() {
        return owner.#pendingExternalEdit;
      },
      set pendingExternalEdit(value) {
        owner.#pendingExternalEdit = value;
      },
      get pendingLocalSequences() {
        return owner.#pendingLocalSequences;
      },
      get pendingModeReceipt() {
        return owner.#pendingModeReceipt;
      },
      set pendingModeReceipt(value) {
        owner.#pendingModeReceipt = value;
      },
      performModeChange: (mode, origin) => owner.#performModeChange(mode, origin),
      get queuedExternalEdit() {
        return owner.#queuedExternalEdit.request;
      },
      set queuedExternalEdit(value) {
        owner.#queuedExternalEdit.replace(value);
      },
      reconcileRequired: (revision) => owner.#reconcileRequired(revision),
      get reconcileScrollRestoreSequence() {
        return owner.#reconcileScrollRestoreSequence;
      },
      set reconcileScrollRestoreSequence(value) {
        owner.#reconcileScrollRestoreSequence = value;
      },
      recordSyncResult: (result) => owner.#recordSyncResult(result),
      requestMeasure: (afterMeasure) => owner.#requestMeasure(afterMeasure),
      get stateEpochId() {
        return owner.#stateEpochId;
      },
      set stateEpochId(value) {
        owner.#stateEpochId = value;
      },
      get stateEpochSequence() {
        return owner.#stateEpochSequence;
      },
      set stateEpochSequence(value) {
        owner.#stateEpochSequence = value;
      },
      get stateReplacementCount() {
        return owner.#stateReplacementCount;
      },
      set stateReplacementCount(value) {
        owner.#stateReplacementCount = value;
      },
      get stateRevision() {
        return owner.#stateRevision;
      },
      view: this.#view,
      viewId: this.#viewId,
      get visibilityRestoreSequence() {
        return owner.#visibilityRestoreSequence;
      },
      set visibilityRestoreSequence(value) {
        owner.#visibilityRestoreSequence = value;
      },
    };
    return context;
  }

  #clearPendingProtocolState(): void {
    this.#pendingExternalEdit = null;
    this.#pendingModeReceipt = null;
    this.#pendingLocalSequences = [];
    this.#lastAcknowledgedRendererSequence = this.#highestPublishedRendererSequence;
  }

  #acceptSnapshotBookkeeping(snapshot: DocumentSnapshot): void {
    this.#markdownLint.acceptSnapshot(snapshot);
    this.#documentGeneration = snapshot.documentGeneration;
    this.#stateRevision = snapshot.stateRevision;
    this.#contentRevision = snapshot.contentRevision;
    this.#persistenceStatus = snapshot.persistenceStatus.kind;
  }

  #reconcileRequired(receivedStateRevision: number): RendererSyncResult {
    this.#lastErrorCode = "RECONCILE_REQUIRED";
    return this.#recordSyncResult({
      status: "reconcile-required",
      expectedStateRevision: this.#stateRevision + 1,
      receivedStateRevision,
    });
  }

  #recordSyncResult<T extends RendererSyncResult>(result: T): T {
    this.#lastSyncStatus = result.status;
    if (result.status !== "reconcile-required" && this.#lastErrorCode === "RECONCILE_REQUIRED") {
      this.#lastErrorCode = null;
    }
    return result;
  }

  #notifyCancellation(operationId: string, reason: ExternalEditCancellationReason): void {
    notifyExternalEditCancellation(
      this.#options.onQueuedExternalEditCancelled,
      operationId,
      reason,
      () => {
        this.#lastErrorCode = "QUEUED_CANCELLATION_CALLBACK_FAILED";
      },
    );
  }

  addSyntaxPlugin(plugin: MarkdownSyntaxPlugin): Disposable {
    if (this.#destroyed)
      throw new Error("Cannot addSyntaxPlugin after the renderer was destroyed.");
    return createImperativeSyntaxRegistration(
      this.#syntaxPluginContext(),
      plugin,
      () => this.#destroyed,
    );
  }

  setSyntaxPlugins(plugins: readonly MarkdownSyntaxPlugin[]): this {
    if (this.#destroyed)
      throw new Error("Cannot setSyntaxPlugins after the renderer was destroyed.");
    replaceSyntaxPlugins(this.#syntaxPluginContext(), plugins);
    return this;
  }

  /** 控制器持有的插件注册表/Compartment 以显式上下文交给协作器读写。 */
  #syntaxPluginContext(): SyntaxPluginContext {
    return {
      view: this.#view,
      registry: this.#syntaxRegistry,
      syntaxRegistryCompartment: this.#syntaxRegistryCompartment,
      markdownLanguageCompartment: this.#markdownLanguageCompartment,
      useNativeCodeLanguages: this.#controllerOptions.useNativeCodeLanguages,
      diagnostics: this.#wysiwygDiagnostics,
    };
  }
}
