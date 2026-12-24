import { redo, undo } from "@codemirror/commands";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type StateCommand,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { Markdown } from "@md-editor/shared";
import type { ModeRendererPort, RendererSyncPort } from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "./bridge.ts";
import {
  createCodeMirrorRendererWithFactory as createInternalRendererWithFactory,
  inspectRendererForTesting as inspectInternalRenderer,
  type CodeMirrorRenderer,
  type CodeMirrorRendererOptions,
  type RendererTestingProbeInternal,
  type RendererViewAdapter,
  type RendererViewFactoryInput,
  type RendererViewFactory,
  type CodeMirrorRendererControllerOptions,
  type ExternalEditRequest,
  type ExternalEditResult,
} from "./renderer/index.ts";
import {
  codeBlockLineNumberTheme,
  createCodeBlockLineNumberDecorations,
  type CodeBlockLogicalLine,
} from "./wysiwyg/editing/code-block-line-numbers.ts";
import { wysiwygProjectionField } from "./wysiwyg/state/projection-field.ts";

const testScrollSnapshotEffect = StateEffect.define<null>();

class StateBackedViewAdapter implements RendererViewAdapter {
  #state: EditorState;
  #scrollTop = 0;
  #focused = false;
  #composing = false;
  #destroyed = false;
  #clearDomSelectionCount = 0;
  readonly #onCompositionStart: () => void;
  readonly #onCompositionEnd: () => void;

  constructor(input: RendererViewFactoryInput) {
    this.#state = input.state;
    this.#onCompositionStart = input.onCompositionStart;
    this.#onCompositionEnd = input.onCompositionEnd;
  }

  get state(): EditorState {
    return this.#state;
  }

  get isComposing(): boolean {
    return this.#composing;
  }

  dispatch(spec: TransactionSpec): void {
    this.dispatchTransaction(this.#state.update(spec));
  }

  dispatchTransaction(transaction: Transaction): void {
    if (this.#destroyed) {
      throw new Error("The state-backed view is destroyed.");
    }
    if (transaction.startState !== this.#state) {
      throw new Error("Transaction does not start from the current test state.");
    }
    this.#state = transaction.state;
    const update = {
      state: this.#state,
      transactions: [transaction],
      docChanged: transaction.docChanged,
      selectionSet: transaction.selection !== undefined,
    } as unknown as ViewUpdate;
    for (const listener of this.#state.facet(EditorView.updateListener)) {
      listener(update);
    }
  }

  setState(state: EditorState): void {
    this.#state = state;
  }

  scrollSnapshot(): StateEffect<unknown> {
    return testScrollSnapshotEffect.of(null);
  }

  getScrollTop(): number {
    return this.#scrollTop;
  }

  setScrollTop(value: number): void {
    this.#scrollTop = value;
  }

  hasFocus(): boolean {
    return this.#focused;
  }

  focus(): void {
    this.#focused = true;
  }

  requestMeasure(afterMeasure?: () => void): void {
    // State-only tests assert the renderer request count, not browser layout behavior.
    afterMeasure?.();
  }

  get clearDomSelectionCount(): number {
    return this.#clearDomSelectionCount;
  }

  clearDomSelection(): void {
    this.#clearDomSelectionCount += 1;
  }

  destroy(): void {
    if (this.#destroyed) {
      throw new Error("The state-backed view was destroyed twice.");
    }
    this.#destroyed = true;
    this.#focused = false;
  }

  replaceAsUser(markdown: Markdown): void {
    this.dispatch({
      changes: { from: 0, to: this.#state.doc.length, insert: markdown },
      userEvent: "input.type",
    });
  }

  typeAsUser(from: number, to: number, insert: string): void {
    this.dispatch({
      changes: { from, to, insert },
      userEvent: "input.type",
    });
  }

  setSelection(anchor: number, head = anchor): void {
    this.dispatch({
      selection: EditorSelection.single(anchor, head),
      annotations: Transaction.addToHistory.of(false),
    });
  }

  setSelections(ranges: readonly { readonly anchor: number; readonly head: number }[]): void {
    this.dispatch({
      selection: EditorSelection.create(
        ranges.map((range) => EditorSelection.range(range.anchor, range.head)),
      ),
      annotations: Transaction.addToHistory.of(false),
    });
  }

  run(command: StateCommand): boolean {
    return command({
      state: this.#state,
      dispatch: (transaction) => this.dispatchTransaction(transaction),
    });
  }

  startComposition(): void {
    this.#composing = true;
    this.#onCompositionStart();
  }

  endComposition(): void {
    this.#composing = false;
    this.#onCompositionEnd();
  }
}

/** The explicit test surface excludes package-private renderer coordination. */
interface TestRenderer
  extends
    Pick<
      CodeMirrorEditorPorts,
      | "clientId"
      | "setCodeBlockLineNumbers"
      | "setInlineStyleMarkers"
      | "setMarkdownLint"
      | "setMarkdownLintEngine"
      | "configureMarkdownLint"
      | "getMarkdownLintState"
      | "recomputeMarkdownLint"
      | "setLanguage"
      | "setHostVisibility"
      | "showSuggestion"
      | "setSuggestionLabels"
      | "acceptSuggestion"
      | "dismissSuggestion"
      | "getSuggestion"
      | "getDocumentMetrics"
      | "moveBlockUp"
      | "moveBlockDown"
      | "duplicateBlock"
      | "deleteBlock"
      | "executeFormatting"
      | "openFind"
      | "openReplace"
      | "setKeymaps"
      | "toggleFocusMode"
      | "getViewModeState"
      | "toggleTypewriterMode"
      | "getSelectionSnapshot"
      | "getSelectionRangeCount"
      | "getSelectionClientRect"
      | "applySelectionReplacement"
      | "planCjkTypography"
      | "applyCjkTypographyPlan"
      | "undo"
      | "focus"
      | "setSelection"
      | "scrollToLine"
      | "requestMeasure"
      | "flushPendingEdits"
      | "addSyntaxPlugin"
      | "runDocumentLint"
      | "fixAllMarkdownLint"
      | "clearMarkdownLint"
    >,
    RendererSyncPort,
    ModeRendererPort {
  applyReservedExternalEdit(request: ExternalEditRequest): ExternalEditResult;
  readonly isComposing: boolean;
  setSyntaxPlugins: CodeMirrorEditorPorts["setSyntaxPlugins"];
  runMarkdownLintCommand: CodeMirrorEditorPorts["runMarkdownLint"];
  destroy(): void;
}

export interface RendererTestHarness {
  readonly renderer: TestRenderer;
  probe(): RendererTestingProbeInternal;
  replaceAsUser(markdown: Markdown): void;
  /** 在指定范围敲入文本：一次真实的输入事务（进历史，`userEvent: input.type`）。 */
  typeAsUser(from: number, to: number, insert: string): void;
  setSelection(anchor: number, head?: number): void;
  setSelections(ranges: readonly { readonly anchor: number; readonly head: number }[]): void;
  setScrollTop(value: number): void;
  focus(): void;
  requestMeasure(): void;
  undo(): boolean;
  redo(): boolean;
  startComposition(): void;
  endComposition(): void;
  clearDomSelectionCount(): number;
}

export type RendererTestHarnessOptions = Pick<
  CodeMirrorRendererOptions,
  | "initialSnapshot"
  | "onEditorChange"
  | "onQueuedExternalEditReady"
  | "onQueuedExternalEditCancelled"
  | "language"
  | "isDocumentBusy"
  | "injectStyles"
  | "styleNonce"
  | "resolveImagePreview"
  | "writeClipboardText"
  | "mdxMode"
  | "mdxComponents"
  | "openLinkTarget"
  | "syntaxPluginHostPorts"
  | "translateEditorMessage"
  | "onToggleSourceMode"
  | "onCursorLineChange"
  | "focusDimOpacity"
  | "enableMarkdownLint"
  | "markdownlint"
  | "plugins"
  | "suggestionLabels"
  | "onSuggestionAccepted"
> & {
  readonly parent?: HTMLElement;
};

export function createRendererTestHarness(
  options: RendererTestHarnessOptions,
): RendererTestHarness {
  let view: StateBackedViewAdapter | null = null;
  const renderer = createInternalRendererWithFactory(
    { ...options, parent: options.parent ?? ({} as HTMLElement) },
    (input) => {
      view = new StateBackedViewAdapter(input);
      return view;
    },
  );

  function requireView(): StateBackedViewAdapter {
    if (view === null) {
      throw new Error("The renderer test view was not constructed.");
    }
    return view;
  }

  return Object.freeze({
    renderer,
    probe: () => inspectInternalRenderer(renderer),
    replaceAsUser: (markdown: Markdown) => requireView().replaceAsUser(markdown),
    typeAsUser: (from: number, to: number, insert: string) =>
      requireView().typeAsUser(from, to, insert),
    setSelection: (anchor: number, head?: number) => requireView().setSelection(anchor, head),
    setSelections: (ranges: readonly { readonly anchor: number; readonly head: number }[]) =>
      requireView().setSelections(ranges),
    setScrollTop: (value: number) => requireView().setScrollTop(value),
    focus: () => renderer.focus(),
    requestMeasure: () => renderer.requestMeasure(),
    undo: () => requireView().run(undo),
    redo: () => requireView().run(redo),
    startComposition: () => requireView().startComposition(),
    endComposition: () => requireView().endComposition(),
    clearDomSelectionCount: () => requireView().clearDomSelectionCount,
  });
}

export function inspectRendererForTesting(renderer: TestRenderer): RendererTestingProbeInternal {
  return inspectInternalRenderer(renderer as CodeMirrorRenderer);
}
export type { RendererTestingProbeInternal as RendererTestingProbe };
export function createCodeMirrorRendererWithFactory(
  options: CodeMirrorRendererOptions,
  viewFactory: RendererViewFactory,
  controllerOptions?: CodeMirrorRendererControllerOptions,
): TestRenderer {
  return createInternalRendererWithFactory(options, viewFactory, controllerOptions);
}
export { provideWysiwygDiagnostics, WysiwygDiagnostics } from "./diagnostics.ts";
export { getM2CodeBlockPerformanceFixture } from "./markdown/fixtures.ts";

/** 布局替换装饰的测试探针结果。 */
export interface LayoutDecorationProbe {
  readonly from: number;
  readonly to: number;
  readonly spec: Record<string, unknown>;
}

/**
 * 测试用：按 `wysiwygRole` 取回 WYSIWYG 布局替换装饰的 spec 与源码范围。
 * 用于断言整行块级替换的 Inclusivity 契约（`block` / `inclusiveStart` / `inclusiveEnd`）。
 */
export function findLayoutDecorationsForTesting(
  state: EditorState,
  role: string,
): readonly LayoutDecorationProbe[] {
  const probes: LayoutDecorationProbe[] = [];
  state
    .field(wysiwygProjectionField)
    .layoutDecorations.between(0, state.doc.length, (from, to, value) => {
      if (value.spec.wysiwygRole === role) {
        probes.push({ from, to, spec: value.spec as Record<string, unknown> });
      }
    });
  return probes;
}

export function installCodeBlockLineNumberGeometryFixture(parent: HTMLElement): EditorView {
  const document = [
    "ordinary prelude",
    "const first = 1;",
    `const wrapped = "${"wrapped-source ".repeat(18)}";`,
    "return first;",
    "ordinary separator",
    "plain one",
    `plain wrapped ${"content ".repeat(24)}`,
    "ordinary tail",
  ].join("\n");

  const lineNumbers = StateField.define<DecorationSet>({
    create(state) {
      const lines: readonly CodeBlockLogicalLine[] = [
        { from: state.doc.line(2).from, blockId: "typescript", lineNumber: 1, gutterDigits: 1 },
        { from: state.doc.line(3).from, blockId: "typescript", lineNumber: 2, gutterDigits: 1 },
        { from: state.doc.line(4).from, blockId: "typescript", lineNumber: 3, gutterDigits: 1 },
        { from: state.doc.line(6).from, blockId: "plain", lineNumber: 1, gutterDigits: 1 },
        { from: state.doc.line(7).from, blockId: "plain", lineNumber: 2, gutterDigits: 1 },
      ];
      return createCodeBlockLineNumberDecorations(lines);
    },
    update(decorations) {
      return decorations;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  return new EditorView({
    parent,
    state: EditorState.create({
      doc: document,
      extensions: [EditorView.lineWrapping, lineNumbers, codeBlockLineNumberTheme],
    }),
  });
}
