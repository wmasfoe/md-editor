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
import type {
  GraphicalCodeBlockEditorRequest,
  MarkdownSyntaxPlugin,
  SyntaxPluginHostPorts,
} from "@md-editor/plugin-sdk/syntax";
import type { SuggestionInput, SuggestionLabels } from "../wysiwyg/view/suggestion-model.ts";
import type {
  EditorSelectionSnapshot,
  SelectionReplacementRequest,
} from "./controller/selection-replacement.ts";
import { applySelectionReplacement, insertBlock } from "./controller/selection-replacement.ts";
import type { CjkTypographyPlan } from "../typography/cjk-typography.ts";
import { applyCjkTypography, planCjkTypography } from "./controller/typography-ports.ts";
import {
  executeViewHistory,
  readSelectionClientRect,
  readSelectionRangeCount,
  readSelectionSnapshot,
} from "./controller/view-operations.ts";
import { getDocumentMetrics } from "./controller/document-protocol.ts";
import { CodeMirrorRendererController } from "./controller.ts";
import { DomRendererViewAdapter, controllerByRenderer } from "./view-adapter.ts";
import type {
  CodeMirrorRenderer,
  CodeMirrorRendererControllerOptions,
  CodeMirrorRendererOptions,
  MdxModePolicy,
  ExternalEditRequest,
  RendererViewFactory,
  RendererTestingProbeInternal,
  DocumentLinterOptions,
  MarkdownLintTarget,
} from "./types.ts";

export type {
  EditorSelectionSnapshot,
  InsertBlockResult,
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
  MdxModePolicy,
  ExternalEditRequest,
  ExternalEditResult,
  RendererViewAdapter,
  RendererViewFactory,
  RendererViewFactoryInput,
  RendererTestingProbeInternal,
  SelectionClientRect,
} from "./types.ts";

function createRendererFacade(controller: CodeMirrorRendererController): CodeMirrorRenderer {
  const protocol = controller.portContext();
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
    showSuggestion: (suggestion: SuggestionInput) => controller.showSuggestion(suggestion),
    setSuggestionLabels: (labels: SuggestionLabels | undefined) =>
      controller.setSuggestionLabels(labels),
    acceptSuggestion: () => controller.acceptSuggestion(),
    moveBlockUp: () => controller.moveBlockUp(),
    moveBlockDown: () => controller.moveBlockDown(),
    duplicateBlock: () => controller.duplicateBlock(),
    deleteBlock: () => controller.deleteBlock(),
    executeFormatting: (commandId: string) => controller.executeFormatting(commandId),
    openGraphicalCodeBlockEditor: (request: GraphicalCodeBlockEditorRequest) =>
      controller.openGraphicalCodeBlockEditor(request),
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
    ) => getDocumentMetrics(protocol, snapshot),
    getSelectionSnapshot: () => {
      return Object.freeze({
        ...(protocol.destroyed
          ? { from: 0, to: 0, text: "", head: 0, anchor: 0 }
          : readSelectionSnapshot(protocol.view)),
        clientId: protocol.clientId,
        documentGeneration: protocol.documentGeneration,
        contentRevision: protocol.contentRevision,
      });
    },
    getSelectionRangeCount: () => (protocol.destroyed ? 0 : readSelectionRangeCount(protocol.view)),
    getSelectionClientRect: () =>
      protocol.destroyed ? null : readSelectionClientRect(protocol.view),
    insertBlock: (markdown: string, snapshot: EditorSelectionSnapshot) =>
      insertBlock(protocol, markdown, snapshot),
    applySelectionReplacement: (request: SelectionReplacementRequest) =>
      applySelectionReplacement(protocol, request),
    planCjkTypography: () => planCjkTypography(protocol),
    applyCjkTypographyPlan: (plan: CjkTypographyPlan) => applyCjkTypography(protocol, plan),
    undo: () => executeViewHistory(protocol, "undo"),
    redo: () => executeViewHistory(protocol, "redo"),
    get isComposing(): boolean {
      return controller.isComposing;
    },
    focus: () => controller.focus(),
    setSelection: (from: number, to: number, options?: { readonly scrollIntoView?: boolean }) =>
      controller.setSelection(from, to, options?.scrollIntoView),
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

/** React coordinates its dynamic MDX policy without exposing it on renderer facades. */
export function configureRendererMdxMode(renderer: CodeMirrorRenderer, policy: MdxModePolicy) {
  const controller = controllerByRenderer.get(renderer);
  if (!controller) throw new Error("Renderer was not created by this package instance.");
  return controller.setMdxMode(policy);
}

/** @internal React reconfigures host ports without extending the renderer facade. */
export function configureRendererSyntaxPluginHostPorts(
  renderer: CodeMirrorRenderer,
  ports: SyntaxPluginHostPorts | undefined,
): void {
  const controller = controllerByRenderer.get(renderer);
  if (!controller) throw new Error("Renderer was not created by this package instance.");
  controller.setSyntaxPluginHostPorts(ports);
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
