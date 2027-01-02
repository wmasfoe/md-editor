import type { EditorSelectionSnapshot } from "./selection-replacement.ts";
import type { DocumentProtocolContext } from "./document-protocol.ts";
import type { EditorMode } from "@md-editor/core";
import { markdownLintEngineFacet } from "../../lint/engine.ts";
import { editorModeField } from "../../mode.ts";
import type { MarkdownLintEngine } from "../../lint/engine.ts";
/**
 * @file view-operations.ts
 * @description 视图轴开关与选区/滚动操作的协作器（只读写 `RendererViewAdapter`，不触碰协议状态）。
 *
 * 覆盖两类纯视图能力：
 * 1. 视图轴（专注 / 打字机）开关的读取与切换 —— 权威来源是投影层的 StateField，
 *    宿主菜单镜像不得被当成事实源（S1(b)/MED-4）；
 * 2. 选区快照、选区设置、按行滚动 —— 均为零协议副作用的视图操作。
 *
 * 存活性（destroyed）守卫仍由控制器在调用前判定，本模块只负责视图侧语义。
 */

import {
  EditorSelection,
  type EditorState,
  Transaction,
  type Compartment,
  type StateEffect,
  type StateCommand,
} from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { refreshWysiwygProjectionEffect } from "../../wysiwyg/state/types.ts";
import { redo, undo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { setDiagnostics } from "@codemirror/lint";
import { rendererTransactionOrigin } from "../../origin.ts";
import {
  acceptSuggestion,
  suggestionField,
  dismissSuggestion,
  setSuggestionEffect,
} from "../../wysiwyg/view/suggestion.ts";
import { toSuggestionInput, type SuggestionInput } from "../../wysiwyg/view/suggestion-model.ts";
import {
  setTypewriterModeEffect,
  typewriterModeField,
} from "../../wysiwyg/input/typewriter-mode.ts";
import { focusModeField, setFocusModeEffect } from "../../wysiwyg/view/focus-mode.ts";
import { revealReplaceInput } from "../../wysiwyg/view/search-panel.ts";
import {
  createMarkdownFormattingKeymap,
  normalizeCodeMirrorKey,
  FORMATTING_COMMAND_MAP,
} from "../../wysiwyg/editing/markdown-formatting.ts";
import { createEditorKeymapExtension } from "./default-keymap-policy.ts";
import {
  moveBlockUp as moveCmBlockUp,
  moveBlockDown as moveCmBlockDown,
  duplicateBlock as duplicateCmBlock,
  deleteBlock as deleteCmBlock,
} from "../../wysiwyg/blocks/block-move.ts";
import { lintLanguageField, setLintLanguageEffect } from "../../lint/markdown-lint-i18n.ts";
import { setInlineStyleMarkersEffect } from "../../wysiwyg/projections/inline-heading.ts";
import { setCodeBlockLineNumbersEffect } from "../../wysiwyg/projections/code-block-projection.ts";
import type {
  CodeBlockLineNumberPortResult,
  InlineStyleMarkerPortResult,
  MarkdownLintPortResult,
  RendererViewAdapter,
  SelectionClientRect,
} from "../types.ts";

/**
 * 读取**视图轴**（专注/打字机）当前开关态。
 *
 * 权威来源是渲染层的两个 StateField（见 docs/agent/product/editor_view_modes.md）：
 * 宿主菜单镜像记录的是「最近一次已知勾选态」，因此需要这条「回读真实状态」的通道。
 */
export function readViewModeState(view: RendererViewAdapter): {
  readonly focus: boolean;
  readonly typewriter: boolean;
} {
  return {
    focus: view.state.field(focusModeField, false) === true,
    typewriter: view.state.field(typewriterModeField, false) === true,
  };
}

export function configureViewMarkdownLint(
  view: RendererViewAdapter,
  compartment: Compartment,
  enabled: boolean,
): void {
  // 运行时开启也必须校验引擎：否则会进入「lint 已启用 + 引擎缺失」状态，
  // 异常被 @codemirror/lint 的错误汇聚吞成「无诊断」——正是要消灭的静默失效。
  if (enabled && !view.state.facet(markdownLintEngineFacet)) {
    throw new Error(
      "Cannot enable markdown lint: no `markdownlint` engine was injected when the editor was created.",
    );
  }
  const reconfigureEffect = compartment.reconfigure(createRealtimeMarkdownLintExtension(enabled));
  const clearEffects: readonly StateEffect<unknown>[] = enabled
    ? []
    : createMarkdownLintClearEffects(view.state);
  view.dispatch({
    effects: [reconfigureEffect, ...clearEffects],
    annotations: [
      Transaction.addToHistory.of(false),
      rendererTransactionOrigin.of({ kind: "markdown-lint" }),
    ],
  });
}

/** Toggles inline heading markers without adding a document history entry. */
export function setViewInlineStyleMarkers(
  view: RendererViewAdapter,
  enabled: boolean,
): InlineStyleMarkerPortResult {
  view.dispatch({
    effects: setInlineStyleMarkersEffect.of(enabled),
    annotations: [
      Transaction.addToHistory.of(false),
      rendererTransactionOrigin.of({ kind: "inline-style-markers" }),
    ],
  });
  return { status: "applied" };
}

/** Toggles diagram line numbers without recording a content edit. */
export function setViewCodeBlockLineNumbers(
  view: RendererViewAdapter,
  enabled: boolean,
): CodeBlockLineNumberPortResult {
  view.dispatch({
    effects: setCodeBlockLineNumbersEffect.of(enabled),
    annotations: [
      Transaction.addToHistory.of(false),
      rendererTransactionOrigin.of({ kind: "code-block-line-numbers" }),
    ],
  });
  return { status: "applied" };
}

/** 切换专注模式（纯视图态：dispatch effect 改 StateField，零文档变更）。 */
export function toggleViewFocusMode(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  if (!cmView) {
    return false;
  }
  const next = !cmView.state.field(focusModeField, false);
  cmView.dispatch({ effects: setFocusModeEffect.of(next) });
  return next;
}

/** 切换打字机模式（纯视图态）。 */
export function toggleViewTypewriterMode(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  if (!cmView) {
    return false;
  }
  const next = !cmView.state.field(typewriterModeField, false);
  cmView.dispatch({ effects: setTypewriterModeEffect.of(next) });
  return next;
}

type ViewCommandContext = Pick<
  DocumentProtocolContext,
  "view" | "commitViewTransaction" | "destroyed"
>;

function executeViewCommand(context: ViewCommandContext, command: StateCommand): boolean {
  if (context.destroyed) return false;
  let committed = false;
  command({
    state: context.view.state,
    dispatch: (transaction) => {
      committed = context.commitViewTransaction(transaction);
    },
  });
  return committed;
}

export function executeViewHistory(
  context: ViewCommandContext,
  direction: "undo" | "redo",
): boolean {
  return executeViewCommand(context, direction === "undo" ? undo : redo);
}

/** 读取主选区快照，保留 anchor/head 的选区方向。 */
export function readSelectionSnapshot(
  view: RendererViewAdapter,
): Pick<EditorSelectionSnapshot, "from" | "to" | "text" | "head" | "anchor"> {
  const selection = view.state.selection.main;
  const text = view.state.doc.sliceString(selection.from, selection.to);
  return {
    from: selection.from,
    to: selection.to,
    text,
    head: selection.head,
    anchor: selection.anchor,
  };
}

/**
 * 当前选区数量。只读 `selection.ranges.length`，绝不触发 `coordsAtPos` 布局计算，
 * 供宿主在光标移动/高频校验时廉价判断多光标。
 */
export function readSelectionRangeCount(view: RendererViewAdapter): number {
  return view.state.selection.ranges.length;
}

/**
 * 主选区光标头的客户端矩形。只有需要定位浮层时才调用；读取坐标会触发
 * CodeMirror 测量，不能放进选区数量或声级类高频路径。无真实布局时为 null。
 */
export function readSelectionClientRect(view: RendererViewAdapter): SelectionClientRect | null {
  const coords = view.getCursorCoordinates?.(view.state.selection.main.head);
  if (!coords) return null;
  return { top: coords.top, bottom: coords.bottom, left: coords.left, right: coords.right };
}

/**
 * 设置编辑器选区(编辑器标准能力,供宿主定位/测试)。
 * from === to 时为光标;范围按文档长度钳制。
 */
export function setViewSelection(
  view: RendererViewAdapter,
  from: number,
  to: number,
  scrollIntoView = true,
): void {
  const length = view.state.doc.length;
  const clampedFrom = Math.max(0, Math.min(from, length));
  const clampedTo = Math.max(0, Math.min(to, length));
  view.dispatch({
    selection: EditorSelection.create(
      clampedFrom === clampedTo
        ? [EditorSelection.cursor(clampedFrom)]
        : [EditorSelection.range(clampedFrom, clampedTo)],
    ),
    scrollIntoView,
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select",
  });
}

/**
 * 滚动到指定行(1-based)并可将光标定位到行首。
 * line 范围自动按文档总行数钳制。
 */
export function scrollViewToLine(
  view: RendererViewAdapter,
  line: number,
  options?: { readonly select?: boolean; readonly focus?: boolean },
): boolean {
  const totalLines = view.state.doc.lines;
  if (totalLines <= 0) {
    return false;
  }
  const clampedLine = Math.max(1, Math.min(Math.floor(line), totalLines));
  const lineInfo = view.state.doc.line(clampedLine);
  const pos = lineInfo.from;
  const select = options?.select ?? true;
  const focus = options?.focus ?? true;

  view.dispatch({
    ...(select ? { selection: EditorSelection.cursor(pos) } : {}),
    effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 40 }),
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select.pointer",
  });

  if (focus) {
    view.focus();
  }
  return true;
}

/** Flush native DOM/widget edits only while the controller's view is alive. */
export function flushPendingViewEdits(view: RendererViewAdapter, destroyed: boolean): boolean {
  if (destroyed) {
    return false;
  }
  return view.flushPendingEdits?.() ?? false;
}

/** Use the same Markdown command as the keymap, returning its committed result. */
export function executeViewFormatting(context: ViewCommandContext, commandId: string): boolean {
  const command = FORMATTING_COMMAND_MAP[commandId];
  return typeof command === "function" && executeViewCommand(context, command);
}

/**
 * 取底层真实 `EditorView`。
 *
 * `RendererViewAdapter` 只是控制器的窄接口：它有 `state` / `dispatch`，但没有 CodeMirror
 * 的 `plugin` 与 `dom`。把适配器直接 cast 成 `EditorView` 传给 `openSearchPanel`，第一次
 * 打开面板能走通（只用到 `state` / `dispatch`），但「面板已打开」那条分支要走
 * `getPanel(view)` → `view.plugin(...)`，于是抛 `t.plugin is not a function`（INKPOINT-K），
 * 并且在 keydown 捕获阶段冒成未捕获的 Promise rejection。
 *
 * 依赖真实视图的视图轴操作一律经这里取，不要再用 `as unknown as EditorView`。
 */
function resolveEditorView(view: RendererViewAdapter): EditorView | null {
  return view.editorView ?? null;
}

/** 打开文档内查找面板 */
export function openViewFind(view: RendererViewAdapter): boolean {
  const cmView = resolveEditorView(view);
  if (!cmView) {
    return false;
  }
  return openSearchPanel(cmView);
}

/**
 * 打开文档内替换面板，展开替换行并聚焦替换输入框。
 *
 * `openSearchPanel` 在面板已打开时只会聚焦查找框，因此无论返回值如何都要再展开替换行。
 * 面板 mount 会同步聚焦查找框，微任务和下一帧再聚焦一次，避免被那次聚焦盖掉。
 */
export function openViewReplace(view: RendererViewAdapter): boolean {
  if (view.state.readOnly) return false;
  const cmView = resolveEditorView(view);
  if (!cmView) {
    return false;
  }
  const opened = openSearchPanel(cmView);
  // 替换行是面板 DOM 里的一行，只有真实视图才有 `dom`；拿适配器时这里曾恒为 undefined，
  // 「替换」于是永远停在折叠态。
  const root = cmView.dom;
  const revealed = revealReplaceInput(root);
  const refocus = () => {
    revealReplaceInput(root);
  };
  if (typeof queueMicrotask === "function") {
    queueMicrotask(refocus);
  }
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(refocus);
  }
  return opened || revealed;
}

import {
  clearMarkdownLintCommand,
  collectPreservedNonMarkdownDiagnostics,
  createRealtimeMarkdownLintExtension,
  fixAllMarkdownLintIssues,
  runMarkdownLint,
  runMarkdownLintCommand,
  type MarkdownLintFixAllResult,
  type MarkdownLintRunResult,
} from "../../lint/index.ts";

/** 块操作：上移当前块 */
export function moveViewBlockUp(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && moveCmBlockUp(cmView));
}

/** 块操作：下移当前块 */
export function moveViewBlockDown(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && moveCmBlockDown(cmView));
}

/** 块操作：复制当前块 */
export function duplicateViewBlock(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && duplicateCmBlock(cmView));
}

/** 块操作：删除当前块 */
export function deleteViewBlock(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && deleteCmBlock(cmView));
}

/**
 * 重配宿主可改写的全部键位（一次 dispatch，避免两次 reconfigure 叠加两帧）：
 *
 * - 格式化命令：来自 `createMarkdownFormattingKeymap(customKeymaps)`；
 * - 内置命令（`view.toggleSource` 等）：来自 `createEditorKeymapExtension(hooks)`，
 *   chord 也从同一张覆盖表里取，所以设置面板改键会真实生效。
 */
export function applyEditorKeymapOverrides(
  view: RendererViewAdapter,
  /** `[格式化命令, 内置命令]`：一次 dispatch 同时重配两处，避免叠加两帧。 */
  compartments: readonly [formatting: Compartment, editor: Compartment],
  editGraphicalCodeBlock: () => boolean,
  onToggleSourceMode: (() => boolean) | undefined,
  customKeymaps: ReadonlyMap<string, string>,
  openFind: () => boolean,
  openReplace: () => boolean,
) {
  const effects = editorKeymapOverrideEffects(
    compartments,
    editGraphicalCodeBlock,
    onToggleSourceMode,
    customKeymaps,
    openFind,
    openReplace,
  );
  const cmView = view as unknown as EditorView | null;
  cmView?.dispatch({ effects });
  return effects;
}

/** Reapply the authoritative table when an editor state is rebuilt. */
export function editorKeymapOverrideEffects(
  compartments: readonly [formatting: Compartment, editor: Compartment],
  editGraphicalCodeBlock: () => boolean,
  onToggleSourceMode: (() => boolean) | undefined,
  customKeymaps: ReadonlyMap<string, string>,
  openFind: () => boolean,
  openReplace: () => boolean,
) {
  return [
    compartments[0].reconfigure(createMarkdownFormattingKeymap(customKeymaps)),
    compartments[1].reconfigure(
      createEditorKeymapExtension({
        editGraphicalCodeBlock,
        onToggleSourceMode,
        // 覆盖表是**权威表**：查不到该 id 就是"用户解绑了"，必须传空串（不回退默认）。
        graphicalEditorKey: normalizeCodeMirrorKey(
          customKeymaps.get("editor.editGraphicalCodeBlock")?.trim() ?? "",
        ),
        toggleSourceKey: normalizeCodeMirrorKey(customKeymaps.get("view.toggleSource") ?? ""),
        findKey: normalizeCodeMirrorKey(customKeymaps.get("editor.find") ?? ""),
        replaceKey: normalizeCodeMirrorKey(customKeymaps.get("editor.replace") ?? ""),
        openFind,
        openReplace,
      }),
    ),
  ];
}

/**
 * 当前编辑器模式（源码 / 所见即所得）。
 *
 * 视图尚未建立时返回 `"wysiwyg"`：`createDocumentState()` 的默认模式就是它，
 * 而且这条分支只出现在构造期（probe 早于 `#view` 赋值被读取），不参与任何决策。
 */
export function readCurrentMode(view: RendererViewAdapter): EditorMode {
  const cmView = view as unknown as EditorView | null;
  return cmView ? cmView.state.field(editorModeField) : "wysiwyg";
}

/** 执行 markdownlint 诊断分析 */
export function runViewMarkdownLint(
  view: RendererViewAdapter,
  config?: Record<string, unknown>,
  engine?: MarkdownLintEngine,
): MarkdownLintRunResult {
  const target = view.editorView ?? (view as unknown as EditorView);
  return runMarkdownLintCommand(target, config, engine);
}

/** 执行 markdownlint 全部自动修复 */
export function fixAllViewMarkdownLint(
  view: RendererViewAdapter,
  config?: Record<string, unknown>,
  engine?: MarkdownLintEngine,
): MarkdownLintFixAllResult {
  if (view.state.readOnly) return { appliedCount: 0, remainingCount: 0 };
  const target = view.editorView ?? (view as unknown as EditorView);
  return fixAllMarkdownLintIssues(target, config, engine);
}

/** 清理 markdownlint 诊断结果 */
export function clearViewMarkdownLint(view: RendererViewAdapter): void {
  const target = view.editorView ?? (view as unknown as EditorView);
  clearMarkdownLintCommand(target);
}

/** Accept the active suggestion. */
export function acceptViewSuggestion(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && acceptSuggestion(cmView));
}

/** Dismiss the active suggestion without changing the document. */
export function dismissViewSuggestion(view: RendererViewAdapter): boolean {
  const cmView = view as unknown as EditorView | null;
  return Boolean(cmView && dismissSuggestion(cmView));
}

/** Read the active suggestion queue in its public shape. */
export function readViewSuggestion(view: RendererViewAdapter): SuggestionInput | null {
  const state = view.state.field(suggestionField, false);
  return state ? toSuggestionInput(state) : null;
}

/** 重新计算并在视图上派发 Markdown 诊断标记 */
export function recomputeViewMarkdownLint(view: RendererViewAdapter): void {
  const preserved = collectPreservedNonMarkdownDiagnostics(view.state);
  const mdDiagnostics = runMarkdownLint(view.state);
  const effects = (setDiagnostics(view.state, [...preserved, ...mdDiagnostics]).effects ??
    []) as readonly StateEffect<unknown>[];
  view.dispatch({
    effects: [...effects],
    annotations: [
      Transaction.addToHistory.of(false),
      rendererTransactionOrigin.of({ kind: "markdown-lint" }),
    ],
  });
}

/** 收集清理 Markdown 诊断时的保留效果 */
export function createMarkdownLintClearEffects(
  state: EditorState,
): readonly StateEffect<unknown>[] {
  return (
    (setDiagnostics(state, collectPreservedNonMarkdownDiagnostics(state))
      .effects as readonly StateEffect<unknown>[]) ?? []
  );
}

/** Language is view configuration: preserve document/history and refresh only active lint. */
export function setViewLanguage(
  view: RendererViewAdapter,
  language: string | undefined,
  lintEnabled: boolean,
  destroyed = false,
): MarkdownLintPortResult {
  if (destroyed) return { status: "destroyed" };
  if (view.state.field(lintLanguageField) === language) return { status: "noop" };
  view.dispatch({
    effects: setLintLanguageEffect.of(language),
    annotations: [
      Transaction.addToHistory.of(false),
      rendererTransactionOrigin.of({ kind: "markdown-lint" }),
    ],
  });
  if (lintEnabled) recomputeViewMarkdownLint(view);
  return { status: "applied" };
}

/** Present a suggestion through the same view pipeline as accept/dismiss. */
export function showViewSuggestion(view: RendererViewAdapter, suggestion: SuggestionInput): void {
  view.dispatch({ effects: setSuggestionEffect.of(suggestion) });
  view.focus();
}

/** Re-read host translations without changing the document, selection, or undo history. */
export class EditorMessageRefresh {
  #pending = false;
  #token = 0;
  #disposed = false;

  constructor(
    private readonly getView: () => RendererViewAdapter,
    private readonly isComposing: () => boolean,
  ) {}

  readonly request = (): void => {
    if (this.#disposed) return;
    this.#token += 1;
    if (this.isComposing()) {
      this.#pending = true;
      return;
    }
    this.#pending = false;
    this.#dispatch();
  };

  onViewUpdate(update: ViewUpdate): void {
    if (!this.#pending || this.#disposed) return;
    // Composition end already rebuilds the projection with the latest translator.
    if (
      update.transactions.some((transaction) =>
        transaction.effects.some((effect) => effect.is(refreshWysiwygProjectionEffect)),
      )
    ) {
      this.#pending = false;
      return;
    }
    if (this.isComposing()) return;
    this.#pending = false;
    const token = ++this.#token;
    // Dispatch after the current view update, unless a newer request supersedes it.
    queueMicrotask(() => {
      if (this.#disposed || this.#token !== token) return;
      if (this.isComposing()) {
        this.#pending = true;
        return;
      }
      this.#dispatch();
    });
  }

  dispose(): void {
    this.#disposed = true;
    this.#pending = false;
    this.#token += 1;
  }

  #dispatch(): void {
    this.getView().dispatch({
      effects: refreshWysiwygProjectionEffect.of(null),
      annotations: [Transaction.addToHistory.of(false)],
    });
  }
}
