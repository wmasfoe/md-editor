import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  Facet,
  Prec,
  Transaction,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { syntaxPluginHostPortsFacet } from "@md-editor/plugin-sdk/syntax";
import { CODE_BLOCK_LANGUAGES } from "../../markdown/code-languages.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type {
  MarkdownCodeBlockMetadata,
  MarkdownRangeRecord,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { resolveCodeBlockIndentPlan, stripCodeBlockIndent } from "./code-block-indent.ts";
import {
  getEmptyFencedCodeBlockBodyAnchor,
  getFencedCodeBlockBodyRange,
  isProjectableCodeBlock,
} from "../projections/code-block-projection.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";

export type WriteClipboardText = (text: string) => Promise<void>;

export interface CodeBlockLanguageChoice {
  readonly label: string;
  readonly token: string;
}

/**
 * 代码块工具条与复制播报的文案：库默认英文，宿主语言经
 * `syntaxPluginHostPortsFacet.translateEditorMessage` 注入。
 *
 * 与复制命令同处一个模块，是因为工具条 Widget 已依赖本模块（语言表、复制/选择命令），
 * 文案放 Widget 侧会让本模块反向依赖成环；两处共用一份文案也正好堵住只读体检 #4 的
 * 「工具条整段跳过 translator」根因。
 */
export interface CodeBlockLabels {
  /** 工具条整体的 aria-label */
  readonly toolbarAria: string;
  /** 语言下拉的 aria-label */
  readonly languageAria: string;
  /** 「选择代码块正文」按钮文本与 aria-label */
  readonly select: string;
  readonly selectAria: string;
  /** 「复制」按钮文本与 aria-label */
  readonly copy: string;
  readonly copyAria: string;
  readonly copying: string;
  /** 复制成功/失败状态，同时用于读屏播报 */
  readonly copied: string;
  readonly copyFailed: string;
}

export const DEFAULT_CODE_BLOCK_LABELS: CodeBlockLabels = Object.freeze({
  toolbarAria: "Code block actions",
  languageAria: "Code language",
  select: "Select",
  selectAria: "Select code block body",
  copy: "Copy",
  copyAria: "Copy code block body",
  copying: "Copying",
  copied: "Copied",
  copyFailed: "Copy failed",
});

const CODE_BLOCK_LABEL_KEYS = [
  ["toolbarAria", "editor.codeBlock.toolbarAria"],
  ["languageAria", "editor.codeBlock.languageAria"],
  ["select", "editor.codeBlock.select"],
  ["selectAria", "editor.codeBlock.selectAria"],
  ["copy", "editor.codeBlock.copy"],
  ["copyAria", "editor.codeBlock.copyAria"],
  ["copying", "editor.codeBlock.copying"],
  ["copied", "editor.codeBlock.copied"],
  ["copyFailed", "editor.codeBlock.copyFailed"],
] as const satisfies readonly (readonly [keyof CodeBlockLabels, string])[];

/**
 * 解析当前语言下的代码块文案；宿主未注入 translator 时退回英文。
 * `translateEditorMessage(key, fallback)` 不做插值，所以这些文案不使用 `{{...}}` 变量。
 */
export function resolveCodeBlockLabels(state: EditorState): CodeBlockLabels {
  const translate = state.facet(syntaxPluginHostPortsFacet).translateEditorMessage;
  if (!translate) return DEFAULT_CODE_BLOCK_LABELS;
  const resolved = { ...DEFAULT_CODE_BLOCK_LABELS };
  for (const [field, key] of CODE_BLOCK_LABEL_KEYS) {
    resolved[field] = translate(key, DEFAULT_CODE_BLOCK_LABELS[field]);
  }
  return resolved;
}

export const PLAIN_CODE_BLOCK_LANGUAGE: CodeBlockLanguageChoice = Object.freeze({
  label: "Plain",
  token: "",
});

export const CODE_BLOCK_LANGUAGE_CHOICES: readonly CodeBlockLanguageChoice[] = Object.freeze([
  PLAIN_CODE_BLOCK_LANGUAGE,
  ...CODE_BLOCK_LANGUAGES.map((language) =>
    Object.freeze({
      label: language.name,
      token: language.alias[0] ?? language.name.toLowerCase(),
    }),
  ),
]);

export const codeBlockClipboardFacet = Facet.define<WriteClipboardText, WriteClipboardText | null>({
  combine(values) {
    return values.at(-1) ?? null;
  },
});

export function provideCodeBlockClipboard(writeClipboardText?: WriteClipboardText): Extension {
  return writeClipboardText ? [codeBlockClipboardFacet.of(writeClipboardText)] : [];
}

export const codeBlockKeymap = Prec.highest(
  keymap.of([
    { key: "Enter", run: codeBlockEnter },
    // D-MB：Tab 已收敛到统一 Tab arbiter（tab-arbiter-command.ts），
    // 由纯决策函数决定「代码块 → 跳出 → 结构化」的次序；Shift-Tab 无竞争，保持原绑定。
    { key: "Shift-Tab", run: codeBlockShiftTab },
    { key: "Backspace", run: codeBlockBackspace },
    { key: "Delete", run: codeBlockDelete },
    { key: "Mod-a", run: codeBlockSelectAll },
  ]),
);

export const codeBlockEmptyBodyInputHandler = EditorView.inputHandler.of(
  (view, from, to, text, insert) => {
    if (
      from !== to ||
      text.length === 0 ||
      view.state.selection.ranges.length !== 1 ||
      view.state.selection.main.from !== from ||
      view.state.selection.main.to !== to
    ) {
      return false;
    }
    const emptyBody = emptyFencedCodeBlockAtPosition(view.state, from);
    if (!emptyBody) {
      return false;
    }

    const defaultTransaction = insert();
    const lineBreak = view.state.lineBreak;
    const hasTrailingLineBreak = text.endsWith(lineBreak);
    const insertedText = hasTrailingLineBreak ? text : `${text}${lineBreak}`;
    const selectionOffset = hasTrailingLineBreak ? text.length - lineBreak.length : text.length;
    const userEvent = defaultTransaction.annotation(Transaction.userEvent);
    const addToHistory = defaultTransaction.annotation(Transaction.addToHistory);
    view.dispatch({
      changes: { from: emptyBody.anchor, insert: insertedText },
      selection: EditorSelection.cursor(emptyBody.anchor + Math.max(0, selectionOffset)),
      annotations: [
        authorizeWysiwygProtectedChange.of(true),
        ...(userEvent ? [Transaction.userEvent.of(userEvent)] : []),
        ...(addToHistory === undefined ? [] : [Transaction.addToHistory.of(addToHistory)]),
      ],
      scrollIntoView: defaultTransaction.scrollIntoView,
    });
    return true;
  },
);

export const codeBlockEmptyBodyPointerHandler = EditorView.domEventHandlers({
  mousedown(event, view) {
    const frame = view.dom.ownerDocument.defaultView;
    if (event.button !== 0 || !frame || !(event.target instanceof frame.HTMLElement)) {
      return false;
    }
    const codeLine = (event.target as HTMLElement).closest<HTMLElement>(".cm-md-code-line");
    const recordId = codeLine?.dataset.mdCodeBlockId;
    if (!recordId) {
      return false;
    }
    const record = codeBlockRecordById(view.state, recordId);
    const anchor = record ? getEmptyFencedCodeBlockBodyAnchor(view.state, record) : null;
    if (anchor === null) {
      return false;
    }
    event.preventDefault();
    view.dispatch({
      selection: EditorSelection.cursor(anchor),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select.pointer",
    });
    view.focus();
    return true;
  },
});

export function codeBlockRecordById(
  state: EditorState,
  recordId: string,
): MarkdownRangeRecord | null {
  const record = state.field(markdownRangeIndexField).get(recordId);
  return record && isProjectableCodeBlock(record) ? record : null;
}

export function currentCodeBlockRecord(state: EditorState): MarkdownRangeRecord | null {
  if (state.field(editorModeField) === "source" || state.selection.ranges.length !== 1) {
    return null;
  }
  const range = state.selection.main;
  const candidates = state
    .field(markdownRangeIndexField)
    .overlapping(range.from, range.to)
    .filter(
      (record) =>
        isProjectableCodeBlock(record) &&
        selectionIntersectsBody(state, record, range.from, range.to),
    );
  return candidates[0] ?? null;
}

export function readCodeBlockBodyText(state: EditorState, record: MarkdownRangeRecord): string {
  const metadata = requireCodeBlock(record);
  if (metadata.blockKind === "fenced") {
    return readFencedBodyText(state, record);
  }
  return readIndentedBodyText(state, metadata);
}

export function selectCodeBlockBodyById(view: EditorView, recordId: string): boolean {
  const record = codeBlockRecordById(view.state, recordId);
  const selection = record ? codeBlockBodySelection(view.state, record) : null;
  if (!selection) {
    return false;
  }
  view.dispatch({
    selection,
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select.code-block-body",
  });
  view.focus();
  return true;
}

export async function copyCodeBlockBodyById(view: EditorView, recordId: string): Promise<boolean> {
  const writer = view.state.facet(codeBlockClipboardFacet);
  const record = codeBlockRecordById(view.state, recordId);
  const diagnostics = getWysiwygDiagnostics(view.state);
  // 读屏播报与工具条状态共用同一套文案（宿主语言由 translator facet 决定）。
  const labels = resolveCodeBlockLabels(view.state);
  diagnostics?.recordCodeBlockCopyInvocation();
  if (!writer || !record) {
    diagnostics?.recordCodeBlockCopyFailure();
    announce(view, labels.copyFailed);
    return false;
  }
  const body = readCodeBlockBodyText(view.state, record);
  try {
    await writer(body);
    diagnostics?.recordCodeBlockCopySuccess();
    announce(view, labels.copied);
    return true;
  } catch {
    diagnostics?.recordCodeBlockCopyFailure();
    announce(view, labels.copyFailed);
    return false;
  }
}

export function setCodeBlockLanguageById(
  view: EditorView,
  recordId: string,
  token: string,
): boolean {
  const record = codeBlockRecordById(view.state, recordId);
  if (!record || record.codeBlock?.blockKind !== "fenced") {
    return false;
  }
  return setCodeBlockLanguage(view, record, token);
}

export function codeBlockEnter(view: EditorView): boolean {
  if (!canRunCodeBlockCommand(view)) return false;
  const emptyBodies = selectedEmptyFencedCodeBlockBodies(view.state);
  if (emptyBodies) return materializeEmptyFencedBodies(view, emptyBodies, "");
  const targets = selectedCodeBlockLineTargets(view.state);
  if (!targets || targets.some((target) => !target.selection.empty)) return false;
  const changes = targets.map((target) => {
    if (target.record.codeBlock?.blockKind === "indented") {
      return {
        from: target.selection.from,
        insert: `\n${structuralIndentForLine(view.state, target.record, target.selection.from)}`,
      };
    }
    return { from: target.selection.from, insert: "\n" };
  });
  const singleCursor = targets.length === 1 ? targets[0] : null;
  const singleInsert = singleCursor ? changes[0] : null;
  view.dispatch(
    view.state.update({
      changes: sortChanges(changes),
      selection:
        singleCursor && singleInsert
          ? EditorSelection.cursor(singleCursor.selection.from + singleInsert.insert.length)
          : undefined,
      annotations: targets.some((target) => target.record.codeBlock?.blockKind === "indented")
        ? authorizeWysiwygProtectedChange.of(true)
        : undefined,
      userEvent: "input",
    }),
  );
  return true;
}

// Both directions can modify the body. Keep read-only navigation such as
// selecting the code block independent of the indentation guard.
function canIndentCodeBlock(view: EditorView): boolean {
  return !view.state.readOnly && canRunCodeBlockCommand(view);
}

export function codeBlockTab(view: EditorView): boolean {
  if (!canIndentCodeBlock(view)) return false;
  const unit = view.state.facet(indentUnit);
  const emptyBodies = selectedEmptyFencedCodeBlockBodies(view.state);
  if (emptyBodies) return materializeEmptyFencedBodies(view, emptyBodies, unit);
  const targets = selectedCodeBlockLineTargets(view.state);
  if (!targets) return false;

  // S5（编辑器交互 bug 批）：**折叠光标**必须用 `changeByRange` 显式给出新光标位置。
  //
  // 原实现在光标处直接 insert 且不带 selection —— CM 默认 `assoc = -1` 会把光标留在
  // 插入文本**之前**，于是行首缩进“长在光标左边”（属主 #5：`|console.log(123)` 按 Tab 后
  // 光标仍在原位，缩进出现在它左侧）。
  //
  // 注：两处 dispatch 均保持**内联**授权注解形式 —— 结构性护栏
  //（dispatch-annotation-convention.test.ts）按语法扫描字面量，抽成变量会失去可识别性。
  if (view.state.selection.ranges.every((selection) => selection.empty)) {
    const spec = view.state.changeByRange((range) => ({
      changes: { from: range.from, to: range.to, insert: unit },
      range: EditorSelection.cursor(range.from + unit.length),
    }));
    view.dispatch(
      view.state.update({
        ...spec,
        userEvent: "input.indent",
        // 轮1 architect WATCH：与下方同款条件注解 —— 缩进行首插入触碰
        // indented 代码块的 syntaxIndentRanges 时必须授权，否则静默拒绝。
        annotations: targets.some((target) => target.record.codeBlock?.blockKind === "indented")
          ? authorizeWysiwygProtectedChange.of(true)
          : undefined,
      }),
    );
    return true;
  }

  view.dispatch(
    view.state.update({
      changes: sortChanges(uniqueLineStarts(targets).map((from) => ({ from, insert: unit }))),
      userEvent: "input.indent",
      // 轮1 architect WATCH：缩进行首插入触碰 indented 代码块的 syntaxIndentRanges
      // 时必须授权，否则静默拒绝。
      annotations: targets.some((target) => target.record.codeBlock?.blockKind === "indented")
        ? authorizeWysiwygProtectedChange.of(true)
        : undefined,
    }),
  );
  return true;
}

export function codeBlockShiftTab(view: EditorView): boolean {
  if (!canIndentCodeBlock(view)) return false;
  const targets = selectedCodeBlockLineTargets(view.state);
  if (!targets) return false;
  const removals = targets
    .map((target) => removableSemanticIndent(view.state, target.line.from, target.line.to))
    .filter((range): range is SourceRange => range !== null);
  if (removals.length === 0) return true;
  view.dispatch(
    view.state.update({
      changes: sortChanges(removals.map((range) => ({ from: range.from, to: range.to }))),
      userEvent: "delete.dedent",
      // 轮1 architect WATCH（concern-1）：去缩进**移除** indented 块的前导 syntaxIndent，
      // 与 :244 同款条件注解，否则对缩进块 Shift-Tab 静默拒绝。
      annotations: targets.some((target) => target.record.codeBlock?.blockKind === "indented")
        ? authorizeWysiwygProtectedChange.of(true)
        : undefined,
    }),
  );
  return true;
}

export function codeBlockBackspace(view: EditorView): boolean {
  if (!canRunCodeBlockCommand(view)) return false;
  return handleCodeBlockBoundaryDelete(view, "backward");
}

export function codeBlockDelete(view: EditorView): boolean {
  if (!canRunCodeBlockCommand(view)) return false;
  return handleCodeBlockBoundaryDelete(view, "forward");
}

export function codeBlockSelectAll(view: EditorView): boolean {
  if (!canRunCodeBlockCommand(view) || view.state.selection.ranges.length !== 1) return false;
  const record = currentCodeBlockRecord(view.state);
  if (!record) return false;
  const selection = codeBlockBodySelection(view.state, record);
  if (!selection) return false;
  const current = view.state.selection.main;
  if (!current.empty && current.from === selection.main.from && current.to === selection.main.to) {
    return false;
  }
  view.dispatch({
    selection,
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select.code-block-body",
  });
  return true;
}

function setCodeBlockLanguage(
  view: EditorView,
  record: MarkdownRangeRecord,
  requestedToken: string,
): boolean {
  const metadata = requireCodeBlock(record);
  const rawInfoRange = metadata.rawInfoRange;
  const languageTokenRange = metadata.languageTokenRange;
  if (!languageTokenRange) {
    if (requestedToken === "" || !metadata.openingFenceRange) return false;
    view.dispatch(
      view.state.update({
        changes: {
          from: rawInfoRange?.from ?? metadata.openingFenceRange.to,
          insert: requestedToken,
        },
        annotations: authorizeWysiwygProtectedChange.of(true),
        userEvent: "input.code-block-language",
      }),
    );
    return true;
  }
  const suffix = metadata.infoSuffixRange
    ? view.state.sliceDoc(metadata.infoSuffixRange.from, metadata.infoSuffixRange.to)
    : "";
  const hasNonWhitespaceSuffix = /\S/u.test(suffix);
  const replacement =
    requestedToken === "" ? (hasNonWhitespaceSuffix ? "text" : "") : requestedToken;
  view.dispatch(
    view.state.update({
      changes: {
        from: languageTokenRange.from,
        to: languageTokenRange.to,
        insert: replacement,
      },
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input.code-block-language",
    }),
  );
  return true;
}

function canRunCodeBlockCommand(view: EditorView): boolean {
  const projection = view.state.field(wysiwygProjectionField, false);
  return !view.composing && (!projection || projection.compositionGuardRanges.length === 0);
}

function handleCodeBlockBoundaryDelete(
  view: EditorView,
  direction: "backward" | "forward",
): boolean {
  if (view.state.selection.ranges.length !== 1 || !view.state.selection.main.empty) return false;
  const position = view.state.selection.main.from;
  if (emptyFencedCodeBlockAtPosition(view.state, position)) {
    announce(view, "Code block syntax is protected.");
    getWysiwygDiagnostics(view.state)?.recordProtectedChangeRejection();
    return true;
  }
  const record = currentCodeBlockRecordForRange(view.state, position, position);
  if (record && isAtSemanticBoundary(view.state, record, position, direction)) {
    announce(view, "Code block syntax is protected.");
    getWysiwygDiagnostics(view.state)?.recordProtectedChangeRejection();
    return true;
  }
  return false;
}

interface CodeBlockLineTarget {
  readonly record: MarkdownRangeRecord;
  readonly selection: { readonly from: number; readonly to: number; readonly empty: boolean };
  readonly line: { readonly from: number; readonly to: number };
}

function selectedCodeBlockLineTargets(state: EditorState): readonly CodeBlockLineTarget[] | null {
  if (state.field(editorModeField) === "source") return null;
  const targets = new Map<number, CodeBlockLineTarget>();
  for (const selection of state.selection.ranges) {
    const record = currentCodeBlockRecordForRange(state, selection.from, selection.to);
    if (!record || !selectionIntersectsBody(state, record, selection.from, selection.to)) {
      return null;
    }
    const end =
      selection.to > selection.from && state.doc.lineAt(selection.to).from === selection.to
        ? selection.to - 1
        : selection.to;
    for (
      let line = state.doc.lineAt(selection.from);
      line.from <= end;
      line = state.doc.line(line.number + 1)
    ) {
      const semantic = semanticLineRange(state, record, line.from);
      if (!semantic) return null;
      targets.set(semantic.from, { record, selection, line: semantic });
      if (line.to >= end || line.number === state.doc.lines) break;
    }
  }
  const orderedTargets = [...targets.values()];
  // oxlint-disable-next-line unicorn/no-array-sort -- The production TypeScript target is ES2022.
  orderedTargets.sort((left, right) => left.line.from - right.line.from);
  return Object.freeze(orderedTargets);
}

function currentCodeBlockRecordForRange(
  state: EditorState,
  from: number,
  to: number,
): MarkdownRangeRecord | null {
  const candidates = state
    .field(markdownRangeIndexField)
    .overlapping(from, to)
    .filter(
      (record) =>
        isProjectableCodeBlock(record) && selectionIntersectsBody(state, record, from, to),
    );
  return candidates.length === 1 ? candidates[0] : null;
}

function selectionIntersectsBody(
  state: EditorState,
  record: MarkdownRangeRecord,
  from: number,
  to: number,
): boolean {
  const metadata = requireCodeBlock(record);
  const bodyRange =
    metadata.blockKind === "fenced" ? getFencedCodeBlockBodyRange(state, record) : null;
  if (bodyRange) {
    if (bodyRange.from === bodyRange.to) {
      return from === to && (from === bodyRange.from || from === metadata.closingFenceRange?.to);
    }
    return from === to
      ? from >= bodyRange.from && from <= bodyRange.to
      : from < bodyRange.to && to > bodyRange.from;
  }
  return metadata.bodySegments.some((segment) =>
    from === to
      ? from >= segment.from && from <= segment.to
      : from < segment.to && to > segment.from,
  );
}

function readFencedBodyText(state: EditorState, record: MarkdownRangeRecord): string {
  const metadata = requireCodeBlock(record);
  const bodyRange = getFencedCodeBlockBodyRange(state, record);
  // 复制文本与所见即所得显示保持一致：结构性缩进（围栏自身缩进 / 容器缩进）不进剪贴板。
  const { stripColumns } = resolveCodeBlockIndentPlan(record, state);
  const raw = bodyRange
    ? state.sliceDoc(bodyRange.from, bodyRange.to)
    : metadata.bodySegments.map((segment) => state.sliceDoc(segment.from, segment.to)).join("");
  return stripCodeBlockIndent(raw, stripColumns);
}

function readIndentedBodyText(state: EditorState, metadata: MarkdownCodeBlockMetadata): string {
  const lines: string[] = [];
  const lineRange = indentedSemanticLineEnvelope(metadata);
  for (
    let line = state.doc.lineAt(lineRange.from);
    line.from <= lineRange.to;
    line = state.doc.line(line.number + 1)
  ) {
    const structural = metadata.syntaxIndentRanges.find((range) => range.from === line.from);
    lines.push(state.sliceDoc(structural?.to ?? line.from, line.to));
    if (line.to >= lineRange.to || line.number === state.doc.lines) break;
  }
  return lines.join("\n");
}

function indentedSemanticLineEnvelope(metadata: MarkdownCodeBlockMetadata): SourceRange {
  const ranges = [...metadata.bodySegments, ...metadata.syntaxIndentRanges];
  if (ranges.length === 0) {
    return metadata.sourceBlockRange;
  }
  return {
    from: Math.min(...ranges.map((range) => range.from)),
    to: Math.max(...ranges.map((range) => range.to)),
  };
}

function codeBlockBodySelection(
  state: EditorState,
  record: MarkdownRangeRecord,
): EditorSelection | null {
  const metadata = requireCodeBlock(record);
  if (metadata.blockKind === "fenced") {
    const fencedRange = getFencedCodeBlockBodyRange(state, record);
    if (!fencedRange) return null;
    if (fencedRange.from === fencedRange.to) {
      return EditorSelection.single(fencedRange.from);
    }
    // 围栏代码块主体非空。fencedRange 跨越从 openingLine.to + 1 至 closingFenceLine.from。
    // closingFenceLine.from 前一个字符为最后一行代码的换行符 \n。
    // 为了使全选精确收敛在代码文本内、避免选区跨入隐藏的闭合标记行导致 drawSelection 在底部外边距残留蓝色选区条，
    // 选区终点截断在最后一行代码的文本末尾（lastBodyLine.to）。
    const closingLine = state.doc.lineAt(fencedRange.to);
    const lastBodyLine = state.doc.line(closingLine.number - 1);
    return EditorSelection.single(fencedRange.from, lastBodyLine.to);
  }
  if (metadata.bodySegments.length === 0) {
    const position = metadata.bodyEnvelopeRange?.from ?? metadata.sourceBlockRange.from;
    return EditorSelection.single(position);
  }
  return EditorSelection.single(
    metadata.bodySegments[0].from,
    metadata.bodySegments.at(-1)?.to ?? metadata.bodySegments[0].to,
  );
}

function semanticLineRange(
  state: EditorState,
  record: MarkdownRangeRecord,
  lineFrom: number,
): SourceRange | null {
  const metadata = requireCodeBlock(record);
  const line = state.doc.lineAt(lineFrom);
  if (metadata.blockKind === "indented") {
    const structural = metadata.syntaxIndentRanges.find((range) => range.from === line.from);
    return { from: structural?.to ?? line.from, to: line.to };
  }
  const emptyBodyAnchor = getEmptyFencedCodeBlockBodyAnchor(state, record);
  if (emptyBodyAnchor !== null && line.from === emptyBodyAnchor) {
    return { from: emptyBodyAnchor, to: emptyBodyAnchor };
  }
  const segment = metadata.bodySegments.find(
    (range) => line.from <= range.to && line.to >= range.from,
  );
  return segment
    ? { from: Math.max(line.from, segment.from), to: Math.min(line.to, segment.to) }
    : null;
}

function structuralIndentForLine(
  state: EditorState,
  record: MarkdownRangeRecord,
  position: number,
): string {
  const line = state.doc.lineAt(position);
  const structural = record.codeBlock?.syntaxIndentRanges.find((range) => range.from === line.from);
  if (structural) {
    return state.sliceDoc(structural.from, structural.to);
  }
  return (
    state.sliceDoc(line.from, Math.min(line.from + 4, line.to)).match(/^[ \t]*/u)?.[0] ?? "    "
  );
}

function removableSemanticIndent(state: EditorState, from: number, to: number): SourceRange | null {
  if (from >= to) return null;
  const first = state.sliceDoc(from, from + 1);
  if (first === "\t") return { from, to: from + 1 };
  const prefix = state.sliceDoc(from, Math.min(from + state.facet(indentUnit).length, to));
  const spaces = prefix.match(/^ {1,2}/u)?.[0] ?? "";
  return spaces.length > 0 ? { from, to: from + spaces.length } : null;
}

function isAtSemanticBoundary(
  state: EditorState,
  record: MarkdownRangeRecord,
  position: number,
  direction: "backward" | "forward",
): boolean {
  const metadata = requireCodeBlock(record);
  if (direction === "backward") {
    const from =
      metadata.blockKind === "fenced"
        ? getFencedCodeBlockBodyRange(state, record)?.from
        : metadata.bodySegments[0]?.from;
    return from !== undefined && position === from;
  }
  if (metadata.blockKind === "fenced") {
    const fencedRange = getFencedCodeBlockBodyRange(state, record);
    if (!fencedRange) return false;
    const closingLine = state.doc.lineAt(fencedRange.to);
    const lastBodyLine = state.doc.line(closingLine.number - 1);
    return position === lastBodyLine.to || position === fencedRange.to;
  }
  const lastSegment = metadata.bodySegments.at(-1);
  return lastSegment !== undefined && position === lastSegment.to;
}

function requireCodeBlock(record: MarkdownRangeRecord): MarkdownCodeBlockMetadata {
  if (!record.codeBlock) throw new Error("Expected a code-block record.");
  return record.codeBlock;
}

function sortChanges<T extends { readonly from: number }>(changes: readonly T[]): readonly T[] {
  const orderedChanges = [...changes];
  // oxlint-disable-next-line unicorn/no-array-sort -- The production TypeScript target is ES2022.
  orderedChanges.sort((left, right) => left.from - right.from);
  return Object.freeze(orderedChanges);
}

function uniqueLineStarts(targets: readonly CodeBlockLineTarget[]): readonly number[] {
  return Object.freeze([...new Set(targets.map((target) => target.line.from))]);
}

function announce(view: EditorView, text: string): void {
  view.dispatch({
    effects: EditorView.announce.of(text),
    annotations: Transaction.addToHistory.of(false),
  });
}

interface EmptyFencedCodeBlockBody {
  readonly record: MarkdownRangeRecord;
  readonly anchor: number;
}

function emptyFencedCodeBlockAtPosition(
  state: EditorState,
  position: number,
): EmptyFencedCodeBlockBody | null {
  if (state.field(editorModeField) === "source") {
    return null;
  }
  const candidates = state
    .field(markdownRangeIndexField)
    .overlapping(position, position)
    .flatMap((record) => {
      if (!isProjectableCodeBlock(record)) {
        return [];
      }
      const anchor = getEmptyFencedCodeBlockBodyAnchor(state, record);
      if (
        anchor === null ||
        (position !== anchor && position !== record.codeBlock?.closingFenceRange?.to)
      ) {
        return [];
      }
      return [{ record, anchor }];
    });
  return candidates.length === 1 ? candidates[0] : null;
}

function selectedEmptyFencedCodeBlockBodies(
  state: EditorState,
): readonly EmptyFencedCodeBlockBody[] | null {
  if (state.selection.ranges.some((selection) => !selection.empty)) {
    return null;
  }
  const bodies = state.selection.ranges.map((selection) =>
    emptyFencedCodeBlockAtPosition(state, selection.from),
  );
  if (bodies.some((body) => body === null)) {
    return null;
  }
  return Object.freeze(bodies as EmptyFencedCodeBlockBody[]);
}

function materializeEmptyFencedBodies(
  view: EditorView,
  bodies: readonly EmptyFencedCodeBlockBody[],
  prefix: string,
): boolean {
  const anchors = [...new Set(bodies.map((body) => body.anchor))];
  const insert = `${prefix}${view.state.lineBreak}`;
  const changes = view.state.changes(anchors.map((from) => ({ from, insert })));
  const selection = EditorSelection.create(
    anchors.map((anchor) => EditorSelection.cursor(changes.mapPos(anchor, -1) + prefix.length)),
  );
  view.dispatch(
    view.state.update({
      changes,
      selection,
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: prefix ? "input.indent" : "input",
    }),
  );
  return true;
}
