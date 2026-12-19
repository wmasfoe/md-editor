/**
 * @file index.ts
 * @description `renderer/` 子模块的装配边界：冻结门面、工厂函数与测试探针。
 *
 * 本模块只在控制器之后求值（`controller` → `view-adapter` → 本模块），
 * 因此不存在 const/class 求值环。
 */

import type { MarkdownLintEngine } from "../lint/engine.ts";
import type {
  DocumentSnapshot,
  DocumentStateEvent,
  ModeReceipt,
  ModeRequest,
} from "@md-editor/core";
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import type { AiSuggestionInput, AiSuggestionLabels } from "../wysiwyg/view/suggestion-model.ts";
import type { SelectionReplacementRequest } from "./controller/selection-replacement.ts";
import { applySelectionReplacement } from "./controller/selection-replacement.ts";
import type { CjkTypographyPlan } from "../typography/cjk-typography.ts";
import { applyCjkTypography, planCjkTypography } from "./controller/typography-ports.ts";
import { readSelectionMetadata } from "./controller/view-operations.ts";
import { CodeMirrorRendererController } from "./controller.ts";
import { DomRendererViewAdapter, controllerByRenderer } from "./view-adapter.ts";
import type {
  CodeMirrorRenderer,
  CodeMirrorRendererControllerOptions,
  CodeMirrorRendererOptions,
  ExternalEditRequest,
  RendererViewFactory,
  RendererTestingProbeInternal,
  DocumentLinterOptions,
  MarkdownLintTarget,
} from "./types.ts";

export type {
  SelectionReplacementRequest,
  SelectionReplacementResult,
} from "./controller/selection-replacement.ts";

export type {
  CodeBlockLineNumberPortResult,
  InlineStyleMarkerPortResult,
  MarkdownLintPortResult,
  MarkdownLintTarget,
  MarkdownLintTargetState,
  CodeMirrorRenderer,
  CodeMirrorRendererControllerOptions,
  CodeMirrorRendererOptions,
  ExternalEditRequest,
  ExternalEditResult,
  RendererViewAdapter,
  RendererViewFactory,
  RendererViewFactoryInput,
  RendererTestingProbeInternal,
} from "./types.ts";

function createRendererFacade(controller: CodeMirrorRendererController): CodeMirrorRenderer {
  // 只读选区元数据（数量 + 光标矩形）：销毁后返回空值，避免触碰已释放的视图布局。
  const selectionMetadata = () => {
    const context = controller.portContext();
    return context.destroyed
      ? { rangeCount: 0, clientRect: null }
      : readSelectionMetadata(context.view);
  };
  const renderer: CodeMirrorRenderer = Object.freeze({
    clientId: controller.clientId,
    sync: (event: DocumentStateEvent) => controller.sync(event),
    reconcile: (snapshot: DocumentSnapshot) => controller.reconcile(snapshot),
    applyReservedExternalEdit: (request: ExternalEditRequest) =>
      controller.applyReservedExternalEdit(request),
    applyMode: (request: ModeRequest) => controller.applyMode(request),
    rollbackMode: (receipt: ModeReceipt) => controller.rollbackMode(receipt),
    setCodeBlockLineNumbers: (enabled: boolean) => controller.setCodeBlockLineNumbers(enabled),
    setInlineStyleMarkers: (enabled: boolean) => controller.setInlineStyleMarkers(enabled),
    setMarkdownLint: (enabled: boolean) => controller.markdownLintPorts.setEnabled(enabled),
    setMarkdownLintEngine: (engine: MarkdownLintEngine | undefined) =>
      controller.markdownLintPorts.setEngine(engine),
    configureMarkdownLint: (target: MarkdownLintTarget) =>
      controller.markdownLintPorts.configure(target),
    getMarkdownLintState: () => {
      const state = controller.markdownLintPorts.state;
      return { enabled: state.enabled, hasEngine: state.engine !== undefined };
    },
    recomputeMarkdownLint: () => controller.markdownLintPorts.recompute(),
    setLanguage: (language: string | undefined) => controller.setLanguage(language),
    setHostVisibility: (hidden: boolean) => controller.setHostVisibility(hidden),
    showSuggestion: (suggestion: AiSuggestionInput) => controller.showSuggestion(suggestion),
    setAiSuggestionLabels: (labels: AiSuggestionLabels) => controller.setAiSuggestionLabels(labels),
    acceptSuggestion: () => controller.acceptSuggestion(),
    moveBlockUp: () => controller.moveBlockUp(),
    moveBlockDown: () => controller.moveBlockDown(),
    duplicateBlock: () => controller.duplicateBlock(),
    deleteBlock: () => controller.deleteBlock(),
    executeFormatting: (commandId: string) => controller.executeFormatting(commandId),
    openFind: () => controller.openFind(),
    openReplace: () => controller.openReplace(),
    setKeymaps: (customKeymaps: ReadonlyMap<string, string>) =>
      controller.setKeymaps(customKeymaps),
    toggleFocusMode: () => controller.toggleFocusMode(),
    getViewModeState: () => controller.getViewModeState(),
    toggleTypewriterMode: () => controller.toggleTypewriterMode(),
    dismissSuggestion: () => controller.dismissSuggestion(),
    getSuggestion: () => controller.getSuggestion(),
    getDocumentMetrics: (
      snapshot: Pick<DocumentSnapshot, "documentGeneration" | "contentRevision">,
    ) => controller.getDocumentMetrics(snapshot),
    getSelectionSnapshot: () => controller.getSelectionSnapshot(),
    getSelectionRangeCount: () => selectionMetadata().rangeCount,
    getSelectionClientRect: () => selectionMetadata().clientRect,
    applySelectionReplacement: (request: SelectionReplacementRequest) =>
      applySelectionReplacement(controller.portContext(), request),
    planCjkTypography: () => planCjkTypography(controller.portContext()),
    applyCjkTypographyPlan: (plan: CjkTypographyPlan) =>
      applyCjkTypography(controller.portContext(), plan),
    undo: () => controller.undo(),
    get isComposing(): boolean {
      return controller.isComposing;
    },
    focus: () => controller.focus(),
    setSelection: (from: number, to: number) => controller.setSelection(from, to),
    scrollToLine: (
      line: number,
      options?: { readonly select?: boolean; readonly focus?: boolean },
    ) => controller.scrollToLine(line, options),
    requestMeasure: () => controller.requestMeasure(),
    flushPendingEdits: () => controller.flushPendingEdits(),
    addSyntaxPlugin: (plugin: MarkdownSyntaxPlugin) => controller.addSyntaxPlugin(plugin),
    setSyntaxPlugins: (plugins: readonly MarkdownSyntaxPlugin[]) => {
      controller.setSyntaxPlugins(plugins);
      return renderer;
    },
    runDocumentLint: (options?: DocumentLinterOptions) => controller.runDocumentLint(options),
    runMarkdownLintCommand: (config?: Record<string, unknown>) =>
      controller.runMarkdownLintCommand(config),
    fixAllMarkdownLint: (config?: Record<string, unknown>) => controller.fixAllMarkdownLint(config),
    clearMarkdownLint: () => controller.clearMarkdownLint(),
    destroy: () => controller.destroy(),
  });
  controllerByRenderer.set(renderer, controller);
  return renderer;
}

/** @internal */
export function createCodeMirrorRenderer(options: CodeMirrorRendererOptions): CodeMirrorRenderer {
  return createCodeMirrorRendererWithFactory(
    options,
    (input) => new DomRendererViewAdapter(input),
    { useNativeCodeLanguages: true },
  );
}

/** @internal Exported only for the package's state-backed protocol test harness. */
/** 启用 lint 却未注入引擎：创建期直接报错，避免运行时静默产出空诊断。 */
function assertLintEngineAvailable(options: CodeMirrorRendererOptions): void {
  if (options.enableMarkdownLint && !options.markdownlint) {
    throw new Error(
      "`enableMarkdownLint` requires a `markdownlint` engine. Install `markdownlint` and pass " +
        "`markdownlint={{ lint }}` (React) or `markdownlint: { lint }` (bridge).",
    );
  }
}

export function createCodeMirrorRendererWithFactory(
  options: CodeMirrorRendererOptions,
  viewFactory: RendererViewFactory,
  controllerOptions: CodeMirrorRendererControllerOptions = { useNativeCodeLanguages: false },
): CodeMirrorRenderer {
  assertLintEngineAvailable(options);
  return createRendererFacade(
    // 引擎只有**一个来源**：`options.markdownlint`，由 root-extensions 写进 facet。
    // 不再往 controllerOptions 里塞第二份，避免两个来源不一致。
    new CodeMirrorRendererController(options, viewFactory, controllerOptions),
  );
}

/** @internal Exported only through `@md-editor/editor/testing`. */
export function inspectRendererForTesting(
  renderer: CodeMirrorRenderer,
): RendererTestingProbeInternal {
  const controller = controllerByRenderer.get(renderer);
  if (!controller) {
    throw new Error("Renderer was not created by this package instance.");
  }
  return controller.probe;
}
