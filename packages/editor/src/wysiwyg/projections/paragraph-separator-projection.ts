/**
 * @file paragraph-separator-projection.ts
 * @description 正文段落分隔投影：结构分隔空行压缩渲染，且不可作为光标停靠点。
 *
 * 背景（见已确认方案与协调口径）：
 * - 正文 Enter 一次在 Markdown 中产生空行分段（两次换行）；上一段末行到下一段首行的
 *   基线距离必须等于 main 单次换行的 1.5 倍，随字号缩放，且不得叠加段前/段后留白。
 *   单个空行「本身」就是分隔行：把分隔空行行高压到 0.5 倍，相加即 1 + 0.5 = 1.5 倍。
 * - 只有结构分隔行走压缩与原子范围（不可停靠）；刻意保留的多个空行里，除紧邻下一段
 *   的那一个之外都保持正常行高且可停靠。
 * - 不作用于标题、代码块、表格、引用、列表等特殊块，也不作用于源码模式。
 *
 * 实现要点：
 * - 结构判定完全由当前 `EditorState` 的文档结构与 `markdownRangeIndexField` 推导，
 *   因此旧文档与保存重开渲染一致（不依赖编辑历史）。
 * - 行装饰只设置 class，由 `core-css.ts` 把 `line-height` 乘 0.5（不用 margin/padding，
 *   遵守高度图契约）；原子范围覆盖 `[line.from - 1, line.from + 1]`，使分隔行的唯一
 *   光标位置（line.from）落在范围内部，CM6 的方向键 / 点击 / 拖选 / 删词都自动跳过它。
 */

import {
  EditorSelection,
  type EditorState,
  type Extension,
  type Line,
  Prec,
  type Range,
  type SelectionRange,
  StateField,
  type Text,
  Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { isPlainTextInput } from "../input/plain-text-input.ts";
import { editorModeField } from "../../mode.ts";
import {
  containerExitParagraphContext,
  freshProseParagraphStarts,
  proseSplitStateField,
} from "../editing/prose-split.ts";
import { findQuoteParagraphSeparatorLines, isProjectedBlockMarker } from "./list-projection.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";

/** 分隔空行行装饰 class；具体高度由编辑器样式表按主题行高 × 0.5 渲染。 */
export const PARAGRAPH_SEPARATOR_CLASS = "cm-md-prose-paragraph-separator";

/**
 * 把整行排除在「正文段落」之外的块级 record kind。
 *
 * 仅覆盖不依赖插件注册的默认语法；插件的块级语法（数学块 / Mermaid / directive 等）
 * 统一以 `interactionPolicy === "structured-block"` 兜底判定，避免按插件维护白名单。
 */
const NON_PROSE_RECORD_KINDS: ReadonlySet<string> = new Set([
  "heading-atx",
  "heading-setext",
  "quote",
  "list-item-unordered",
  "list-item-ordered",
  "task",
  "thematic-break",
  "frontmatter",
  "table",
  "html",
  "mdx-jsx",
  "deferred-code",
  "deferred-table",
  "footnote",
  "reference-definition",
]);

/** 空行判定（与 CommonMark 空行一致：仅含 ASCII 空格或 Tab，不含全角空格/NBSP）。 */
export function isBlankDocumentLine(line: Line): boolean {
  return /^[ \t]*$/u.test(line.text);
}

/**
 * 需要空格/Tab 门控才生效的块级 record kind。
 * 裸 `-` / `1.` / `>` / `#` 会被 CommonMark 解析为空容器/空标题，但视觉与编辑
 * 都必须按普通正文处理；只有实际投影到该行时才视为特殊块。
 */
const WHITESPACE_GATED_RECORD_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
  "heading-atx",
]);

/** record 在该行上是否通过空白门控投影（该行无 marker 的懒续行沿用所属 marker）。 */
function recordProjectedOnLine(
  state: EditorState,
  record: MarkdownRangeRecord,
  line: Line,
): boolean {
  if (!WHITESPACE_GATED_RECORD_KINDS.has(record.kind)) {
    return true;
  }
  const markersOnLine = record.markerRanges.filter(
    (marker) => state.doc.lineAt(marker.from).from === line.from,
  );
  const candidates = markersOnLine.length > 0 ? markersOnLine : record.markerRanges;
  if (candidates.length === 0) {
    return true;
  }
  return candidates.some((marker) => isProjectedBlockMarker(record, marker, state));
}

/** 行是否落在特殊块（非正文段落上下文）内。 */
export function lineInsideSpecialBlock(state: EditorState, line: Line): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  for (const record of index.overlapping(line.from, line.to)) {
    if (WHITESPACE_GATED_RECORD_KINDS.has(record.kind)) {
      if (!recordProjectedOnLine(state, record, line)) {
        continue;
      }
      return true;
    }
    if (record.interactionPolicy === "structured-block") {
      return true;
    }
    if (NON_PROSE_RECORD_KINDS.has(record.kind)) {
      return true;
    }
    // 注释块走 deferred-raw 投影（HTML 行内标签 deferred-html 仍属于正文行内内容）。
    if (record.kind === "deferred-html" && record.nodeName === "CommentBlock") {
      return true;
    }
  }
  return false;
}

/** 是否为正文段落内容行（非空且不在特殊块内）。 */
export function isProseParagraphLine(state: EditorState, line: Line): boolean {
  if (isBlankDocumentLine(line)) {
    return false;
  }
  return !lineInsideSpecialBlock(state, line);
}

/**
 * 刚由正文 Enter 产生、尚未输入文字的新段空行：投影时按「新段首行」对待
 * （不是分隔空行），使输入首字前后都保持 1.5 倍基线距离。
 */
function isFreshParagraphAnchor(freshStarts: ReadonlySet<number>, line: Line): boolean {
  return isBlankDocumentLine(line) && freshStarts.has(line.from);
}

/** 段落锚点：正文内容行或刚分出的新段空行。 */
function isParagraphAnchorLine(
  state: EditorState,
  line: Line,
  freshStarts: ReadonlySet<number>,
): boolean {
  return isProseParagraphLine(state, line) || isFreshParagraphAnchor(freshStarts, line);
}

/**
 * 行尾是否带显式硬换行标记（未转义的反斜杠，或至少两个 ASCII 行尾空格）。
 * 这类换行由硬换行路径优先接管；正文分段命令必须让出该路径。
 */
export function hasTrailingHardBreakMarker(text: string): boolean {
  if (/ {2,}$/u.test(text)) {
    return true;
  }
  let trailingBackslashes = 0;
  for (let index = text.length - 1; index >= 0 && text[index] === "\\"; index -= 1) {
    trailingBackslashes += 1;
  }
  return trailingBackslashes % 2 === 1;
}

/**
 * 给定「下一段首行」，返回紧邻它的结构分隔空行号（1-based）；不是段落边界时返回 null。
 *
 * 约定：
 * - 段落首行可以是正文内容行，也可以是文档末尾的空行（Enter 分段后尚未输入下文的新段）。
 * - 分隔行上方必须存在上一段正文内容行（中间只隔空行）。
 */
export function separatorLineBeforeParagraphStart(
  state: EditorState,
  paragraphLineNumber: number,
): number | null {
  const doc = state.doc;
  if (paragraphLineNumber < 2 || paragraphLineNumber > doc.lines) {
    return null;
  }
  const freshStarts = freshProseParagraphStarts(state);
  const paragraphLine = doc.line(paragraphLineNumber);
  const pendingEmptyLine = paragraphLineNumber === doc.lines && isBlankDocumentLine(paragraphLine);
  if (
    !pendingEmptyLine &&
    !isProseParagraphLine(state, paragraphLine) &&
    !isFreshParagraphAnchor(freshStarts, paragraphLine)
  ) {
    return null;
  }
  const separatorLineNumber = paragraphLineNumber - 1;
  const separatorLine = doc.line(separatorLineNumber);
  if (!isBlankDocumentLine(separatorLine)) {
    return null;
  }
  let previousLineNumber = separatorLineNumber - 1;
  while (previousLineNumber >= 1) {
    const previousLine = doc.line(previousLineNumber);
    if (!isBlankDocumentLine(previousLine) || freshStarts.has(previousLine.from)) {
      break;
    }
    previousLineNumber -= 1;
  }
  if (previousLineNumber < 1) {
    return null;
  }
  if (!isParagraphAnchorLine(state, doc.line(previousLineNumber), freshStarts)) {
    return null;
  }
  return separatorLineNumber;
}

/**
 * 给定「上一段末行」，返回其后的结构分隔空行号（1-based）；不是段落边界时返回 null。
 *
 * 返回的是紧邻下一段首行的那一个空行；若中间还有刻意多留的空行，它们位于返回值之前。
 */
export function separatorLineAfterParagraphEnd(
  state: EditorState,
  paragraphLineNumber: number,
): number | null {
  const doc = state.doc;
  if (paragraphLineNumber < 1 || paragraphLineNumber >= doc.lines) {
    return null;
  }
  const freshStarts = freshProseParagraphStarts(state);
  const paragraphLine = doc.line(paragraphLineNumber);
  if (!isParagraphAnchorLine(state, paragraphLine, freshStarts)) {
    return null;
  }
  const firstBlankLineNumber = paragraphLineNumber + 1;
  const firstBlankLine = doc.line(firstBlankLineNumber);
  if (!isBlankDocumentLine(firstBlankLine) || freshStarts.has(firstBlankLine.from)) {
    return null;
  }
  let lastBlankLineNumber = firstBlankLineNumber;
  while (lastBlankLineNumber + 1 <= doc.lines) {
    const candidate = doc.line(lastBlankLineNumber + 1);
    if (!isBlankDocumentLine(candidate) || freshStarts.has(candidate.from)) {
      break;
    }
    lastBlankLineNumber += 1;
  }
  if (lastBlankLineNumber === doc.lines) {
    // 文档末尾的空行是待输入的新段行，分隔行是它上方那一行。
    const separatorLineNumber = lastBlankLineNumber - 1;
    return separatorLineNumber >= firstBlankLineNumber ? separatorLineNumber : null;
  }
  const nextLine = doc.line(lastBlankLineNumber + 1);
  if (!isParagraphAnchorLine(state, nextLine, freshStarts)) {
    return null;
  }
  return lastBlankLineNumber;
}

const EMPTY_SEPARATOR_LINES: readonly number[] = Object.freeze([]);

/**
 * 解析短期容器退出上下文形成的结构分隔行：仅返回仍为空白且与当前文档行关系
 * 校验通过的上/下分隔行（打开旧文档或上下文已失效时为空，不改历史内容）。
 */
function collectContainerExitSeparatorLines(state: EditorState): readonly number[] {
  const context = containerExitParagraphContext(state);
  if (!context) {
    return EMPTY_SEPARATOR_LINES;
  }
  const doc = state.doc;
  const containerLine = doc.lineAt(Math.max(0, Math.min(context.containerLineFrom, doc.length)));
  const upperPosition = Math.max(0, Math.min(context.upperSeparatorPosition, doc.length));
  const upperLine = doc.lineAt(upperPosition);
  if (
    upperLine.from !== upperPosition ||
    !isBlankDocumentLine(upperLine) ||
    upperLine.number !== containerLine.number + 1
  ) {
    return EMPTY_SEPARATOR_LINES;
  }
  const anchorLine = doc.lineAt(Math.max(0, Math.min(context.paragraphAnchorPosition, doc.length)));
  if (anchorLine.number <= upperLine.number) {
    return EMPTY_SEPARATOR_LINES;
  }
  if (context.lowerSeparatorPosition === null) {
    return [upperLine.number];
  }
  const lowerPosition = Math.max(0, Math.min(context.lowerSeparatorPosition, doc.length));
  const lowerLine = doc.lineAt(lowerPosition);
  if (
    lowerLine.from !== lowerPosition ||
    !isBlankDocumentLine(lowerLine) ||
    lowerLine.number <= anchorLine.number
  ) {
    return [upperLine.number];
  }
  return [upperLine.number, lowerLine.number];
}

/** 收集当前文档全部结构分隔空行行号（升序）。 */
export function findStructuralParagraphSeparators(state: EditorState): readonly number[] {
  const doc = state.doc;
  const freshStarts = freshProseParagraphStarts(state);
  const separators: number[] = [];
  let lineNumber = 1;
  while (lineNumber <= doc.lines) {
    const currentLine = doc.line(lineNumber);
    // 新段空行是「正在输入的段落首行」，不参与分隔空行段。
    if (!isBlankDocumentLine(currentLine) || freshStarts.has(currentLine.from)) {
      lineNumber += 1;
      continue;
    }
    // 找到连续空行段 [start, end]（遇到新段空行即断开）
    const blankStart = lineNumber;
    let blankEnd = lineNumber;
    while (blankEnd + 1 <= doc.lines) {
      const candidate = doc.line(blankEnd + 1);
      if (!isBlankDocumentLine(candidate) || freshStarts.has(candidate.from)) {
        break;
      }
      blankEnd += 1;
    }
    let separatorLineNumber: number | null = null;
    if (blankEnd < doc.lines) {
      const nextLine = doc.line(blankEnd + 1);
      if (isParagraphAnchorLine(state, nextLine, freshStarts)) {
        separatorLineNumber = blankEnd;
      }
    } else if (blankEnd - 1 >= blankStart) {
      // 空行段直达文末：末尾空行作为待输入的新段行，取它上方紧邻的空行为分隔行。
      separatorLineNumber = blankEnd - 1;
    }
    if (separatorLineNumber !== null) {
      const previousContentLineNumber = blankStart - 1;
      if (
        previousContentLineNumber >= 1 &&
        isParagraphAnchorLine(state, doc.line(previousContentLineNumber), freshStarts)
      ) {
        separators.push(separatorLineNumber);
      }
    }
    lineNumber = blankEnd + 1;
  }
  const extras = [
    ...collectContainerExitSeparatorLines(state),
    ...findQuoteParagraphSeparatorLines(state),
  ];
  if (extras.length === 0) {
    return separators;
  }
  return [...new Set([...separators, ...extras])].toSorted((left, right) => left - right);
}

interface ParagraphSeparationState {
  /** 分隔空行起始偏移（即 line.from），升序。 */
  readonly separatorStarts: readonly number[];
  readonly decorations: DecorationSet;
  readonly atomicRanges: DecorationSet;
  readonly indexVersion: number;
  readonly mode: "wysiwyg" | "source";
}

const paragraphSeparatorLineDecoration = Decoration.line({
  class: PARAGRAPH_SEPARATOR_CLASS,
  attributes: { "data-md-prose-paragraph-separator": "true" },
});

/**
 * 原子范围装饰不参与渲染，只用于 `EditorView.atomicRanges` 的几何跳过判定；
 * 必须覆盖分隔行整段（含行内 ASCII 空格/Tab），使行内所有光标位置严格落在范围内部；
 * 两侧边界各外扩 1，保留上一段行尾与下一段行首的可停靠边界。
 */
const paragraphSeparatorAtomicDecoration = Decoration.mark({});

const EMPTY_DECORATION_SET = Decoration.none;

function makeEmptyState(
  indexVersion: number,
  mode: "wysiwyg" | "source",
): ParagraphSeparationState {
  return Object.freeze({
    separatorStarts: Object.freeze([]),
    decorations: EMPTY_DECORATION_SET,
    atomicRanges: EMPTY_DECORATION_SET,
    indexVersion,
    mode,
  });
}

function buildParallelSeparationState(
  state: EditorState,
  separatorStarts: readonly number[],
): ParagraphSeparationState {
  const lineRanges: Range<Decoration>[] = [];
  const atomicRanges: Range<Decoration>[] = [];
  for (const start of separatorStarts) {
    const line = state.doc.lineAt(start);
    lineRanges.push(paragraphSeparatorLineDecoration.range(line.from));
    const from = Math.max(0, line.from - 1);
    const to = Math.min(state.doc.length, line.to + 1);
    if (to > from) {
      atomicRanges.push(paragraphSeparatorAtomicDecoration.range(from, to));
    }
  }
  return Object.freeze({
    separatorStarts: Object.freeze([...separatorStarts]),
    decorations: lineRanges.length > 0 ? Decoration.set(lineRanges, true) : EMPTY_DECORATION_SET,
    atomicRanges:
      atomicRanges.length > 0 ? Decoration.set(atomicRanges, true) : EMPTY_DECORATION_SET,
    indexVersion: state.field(markdownRangeIndexField, false)?.version ?? 0,
    mode: "wysiwyg",
  });
}

function buildParagraphSeparationState(state: EditorState): ParagraphSeparationState {
  const indexVersion = state.field(markdownRangeIndexField, false)?.version ?? 0;
  if (state.field(editorModeField, false) === "source") {
    return makeEmptyState(indexVersion, "source");
  }
  const lineNumbers = findStructuralParagraphSeparators(state);
  if (lineNumbers.length === 0) {
    return Object.freeze({
      separatorStarts: Object.freeze([]),
      decorations: EMPTY_DECORATION_SET,
      atomicRanges: EMPTY_DECORATION_SET,
      indexVersion,
      mode: "wysiwyg",
    });
  }
  return buildParallelSeparationState(
    state,
    lineNumbers.map((lineNumber) => state.doc.line(lineNumber).from),
  );
}

/**
 * 普通输入快速路径：仅单点插入纯文本（Unicode 字母/组合标记/数字）且未触碰空行。
 * 这类改动不引入换行或块级标记，分隔空行集合与行号不变，只需映射偏移即可。
 */
function plainTextInsertPreservesSeparators(transaction: Transaction): boolean {
  if (
    !transaction.docChanged ||
    transaction.isUserEvent("undo") ||
    transaction.isUserEvent("redo")
  ) {
    return false;
  }
  if (
    (transaction.startState.field(proseSplitStateField, false)?.freshParagraphStarts.length ?? 0) >
    0
  ) {
    return false;
  }
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.newDoc;
  let plainInsertOnly = true;
  let touchedCount = 0;
  transaction.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (!plainInsertOnly) {
      return;
    }
    touchedCount += 1;
    if (fromA !== toA || !isPlainTextInput(inserted.toString())) {
      plainInsertOnly = false;
      return;
    }
    if (isBlankDocumentLine(oldDoc.lineAt(fromA))) {
      plainInsertOnly = false;
      return;
    }
    if (isBlankDocumentLine(newDoc.lineAt(Math.min(fromB, newDoc.length)))) {
      plainInsertOnly = false;
    }
  });
  return plainInsertOnly && touchedCount > 0;
}

/**
 * 一次垂直跨段移动的文档结构判定结果。
 * `separatorLine` 是紧邻起始行、被跨越的结构分隔空行；
 * `targetLine` 是跨过它之后应停靠的目标段落行。
 */
export interface ParagraphSeparatorVerticalStep {
  readonly separatorLine: Line;
  readonly targetLine: Line;
}

/**
 * 判断从 `startLineNumber` 沿垂直方向移动一步是否跨越紧邻的结构分隔空行。
 *
 * 只做文档结构判定（不依赖 DOM 几何），供方向键命令与单测共用：
 * - 向下：起始行下一行就是结构分隔行时跨越，目标行为分隔行下一行（下一段首行）；
 * - 向上：起始行上一行就是结构分隔行时跨越，目标行为分隔行上一行（上一段末行；
 *   若存在刻意保留的普通空行，则先停在那个可停靠普通空行上）。
 */
export function verticalSeparatorStep(
  doc: Text,
  separatorStarts: ReadonlySet<number>,
  startLineNumber: number,
  forward: boolean,
): ParagraphSeparatorVerticalStep | null {
  const adjacentNumber = forward ? startLineNumber + 1 : startLineNumber - 1;
  if (adjacentNumber < 1 || adjacentNumber > doc.lines) {
    return null;
  }
  const separatorLine = doc.line(adjacentNumber);
  if (!separatorStarts.has(separatorLine.from)) {
    return null;
  }
  const targetNumber = separatorLine.number + (forward ? 1 : -1);
  if (targetNumber < 1 || targetNumber > doc.lines) {
    return null;
  }
  return { separatorLine, targetLine: doc.line(targetNumber) };
}

interface AlignedVerticalTarget {
  readonly pos: number;
  readonly assoc: -1 | 1;
}

/**
 * 解析垂直移动的水平目标列（相对 contentDOM 左边界，与 CM6 原生 `goalColumn` 同义）。
 *
 * 必须自行兜底计算的原因：跨段时原生 `moveVertically` 落在分隔行后会被 `skipAtoms`
 * 推到原子边界，而 `skipAtoms` 返回的游标会丢弃 `goalColumn`；因此首次跨段时
 * `step1.goalColumn` 为空，只能从当前光标坐标还原像素水平位置。
 */
function resolveVerticalGoalColumn(
  view: EditorView,
  range: SelectionRange,
  forward: boolean,
  contentRect: DOMRect,
): number {
  if (range.goalColumn !== undefined) {
    return range.goalColumn;
  }
  const assoc = range.assoc || ((range.empty ? forward : range.head === range.from) ? 1 : -1);
  const coords = view.coordsAtPos(range.head, assoc);
  if (coords) {
    return coords.left - contentRect.left;
  }
  const line = view.lineBlockAt(range.head);
  return Math.min(
    contentRect.right - contentRect.left,
    view.defaultCharacterWidth * (range.head - line.from),
  );
}

/**
 * 按像素水平列在目标行的指定视觉行上定位字符边界：
 * - 向下取目标行第一条视觉行（`line.from` 所在行）；
 * - 向上取目标行最后一条视觉行（`line.to` 所在行）。
 */
function alignedPositionOnTargetLine(
  view: EditorView,
  targetLine: Line,
  forward: boolean,
  goalColumn: number,
  contentRect: DOMRect,
): AlignedVerticalTarget | null {
  const rowCoords = view.coordsAtPos(forward ? targetLine.from : targetLine.to, forward ? 1 : -1);
  if (!rowCoords) {
    return null;
  }
  const y = (rowCoords.top + rowCoords.bottom) / 2;
  const hit = view.posAndSideAtCoords({ x: contentRect.left + goalColumn, y }, false);
  if (!hit) {
    return null;
  }
  const pos = Math.max(targetLine.from, Math.min(targetLine.to, hit.pos));
  return { pos, assoc: hit.assoc };
}

/**
 * 兜底路径：以分隔行位置带上同一 `goalColumn` 再走一步 CM6 原生 `moveVertically`。
 * 仅在目标行几何不可读（例如离屏）时使用，并校验落点确实位于目标行。
 */
function alignedPositionFromSeparator(
  view: EditorView,
  separatorLine: Line,
  targetLine: Line,
  forward: boolean,
  goalColumn: number,
): AlignedVerticalTarget | null {
  const moved = view.moveVertically(
    EditorSelection.cursor(separatorLine.from, forward ? 1 : -1, undefined, goalColumn),
    forward,
  );
  if (view.state.doc.lineAt(moved.head).number !== targetLine.number) {
    return null;
  }
  return { pos: moved.head, assoc: (moved.assoc || (forward ? 1 : -1)) as -1 | 1 };
}

/**
 * 跨过结构分隔空行后的目标光标位置：优先像素级水平对齐，几何不可用时退化为
 * 原生分隔行步进，最后才按字符宽度估算（保证任何环境都不丢移动能力）。
 */
function resolveAlignedTarget(
  view: EditorView,
  step: ParagraphSeparatorVerticalStep,
  forward: boolean,
  goalColumn: number,
  contentRect: DOMRect,
): AlignedVerticalTarget {
  const aligned =
    alignedPositionOnTargetLine(view, step.targetLine, forward, goalColumn, contentRect) ??
    alignedPositionFromSeparator(view, step.separatorLine, step.targetLine, forward, goalColumn);
  if (aligned) {
    return aligned;
  }
  const charWidth = view.defaultCharacterWidth || 1;
  const offset = Math.max(0, Math.round(goalColumn / charWidth));
  const targetLine = step.targetLine;
  return {
    pos: Math.min(targetLine.to, targetLine.from + offset),
    assoc: forward ? 1 : -1,
  };
}

/**
 * 正文段落分隔投影下的垂直方向键核心命令（ArrowUp / ArrowDown 及 Shift 扩选）。
 *
 * 门控：仅非组合输入、WYSIWYG 模式、且文档存在结构分隔空行时接管；
 * 未跨越结构分隔空行（含长段落软换行内移动）一律不接管并交回 CM6 原生键位。
 */
export function moveAcrossParagraphSeparators(
  view: EditorView,
  forward: boolean,
  extend: boolean,
): boolean {
  if (view.composing) {
    return false;
  }
  const state = view.state;
  if ((state.field(editorModeField, false) ?? "wysiwyg") !== "wysiwyg") {
    return false;
  }
  const separation = state.field(paragraphSeparatorField, false);
  if (!separation || separation.separatorStarts.length === 0) {
    return false;
  }
  const separatorStarts = new Set(separation.separatorStarts);
  const doc = state.doc;
  const ranges = state.selection.ranges;
  // 第一遍只做文档结构判定：绝大多数按键不与分隔行相邻，直接返回 false 交回原生，
  // 不触发任何 DOM 几何测量。
  const adjacentSteps = ranges.map((range) => {
    if (!extend && !range.empty) {
      return null;
    }
    const startLine = doc.lineAt(range.head);
    return verticalSeparatorStep(doc, separatorStarts, startLine.number, forward);
  });
  if (adjacentSteps.every((step) => step === null)) {
    return false;
  }

  const contentRect = view.contentDOM.getBoundingClientRect();
  let crossedAny = false;
  const nextRanges: SelectionRange[] = [];
  const nativeRangeResult = (range: SelectionRange, step1: SelectionRange): SelectionRange =>
    extend
      ? EditorSelection.range(
          range.anchor,
          step1.head,
          step1.goalColumn ?? range.goalColumn,
          undefined,
          step1.assoc as -1 | 1,
        )
      : step1;

  for (let index = 0; index < ranges.length; index += 1) {
    const range = ranges[index];
    // 非扩展方向键落在非空选区上：原生语义是折叠到移动方向一端，不参与垂直跨段。
    if (!extend && !range.empty) {
      nextRanges.push(EditorSelection.cursor(forward ? range.to : range.from));
      continue;
    }
    // 与原生一致：把完整 range 交给 moveVertically（内部只消费 head/assoc/goalColumn）。
    const step1 = view.moveVertically(range, forward);
    const step = adjacentSteps[index];
    const startLine = doc.lineAt(range.head);
    const step1Line = doc.lineAt(step1.head);
    // 未紧邻分隔行，或仅在同一逻辑行内软换行移动：保留原生结果，不接管。
    if (!step || step1Line.number === startLine.number) {
      nextRanges.push(nativeRangeResult(range, step1));
      continue;
    }
    crossedAny = true;
    const goalColumn = resolveVerticalGoalColumn(view, range, forward, contentRect);
    const target = resolveAlignedTarget(view, step, forward, goalColumn, contentRect);
    nextRanges.push(
      extend
        ? EditorSelection.range(range.anchor, target.pos, goalColumn, undefined, target.assoc)
        : EditorSelection.cursor(target.pos, target.assoc, undefined, goalColumn),
    );
  }

  if (!crossedAny) {
    return false;
  }

  view.dispatch(
    state.update({
      selection: EditorSelection.create(nextRanges, state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: "select",
      annotations: Transaction.addToHistory.of(false),
    }),
  );
  return true;
}

/**
 * 垂直方向键绑定：挂在 `Prec.high`，让 `Prec.highest` 的原子块导航
 * （`moveAtomVertically`）先接管表格/图片/分割线/引用 Alert 等边界；
 * 普通正文跨段时原子导航返回 false 后由这里精准跨过分隔空行。
 */
const paragraphSeparatorVerticalKeymap = Prec.high(
  keymap.of([
    { key: "ArrowDown", run: (view) => moveAcrossParagraphSeparators(view, true, false) },
    { key: "ArrowUp", run: (view) => moveAcrossParagraphSeparators(view, false, false) },
    { key: "Shift-ArrowDown", run: (view) => moveAcrossParagraphSeparators(view, true, true) },
    { key: "Shift-ArrowUp", run: (view) => moveAcrossParagraphSeparators(view, false, true) },
  ]),
);

/**
 * 正文段落分隔投影 StateField。
 * 提供行装饰（0.5 行高）与原子范围（不可停靠）。
 */
export const paragraphSeparatorField = StateField.define<ParagraphSeparationState>({
  create(state) {
    return buildParagraphSeparationState(state);
  },
  update(previous, transaction) {
    const mode =
      transaction.state.field(editorModeField, false) === "source" ? "source" : "wysiwyg";
    const indexVersion = transaction.state.field(markdownRangeIndexField, false)?.version ?? 0;
    if (mode === "source") {
      if (previous.mode === "source" && previous.indexVersion === indexVersion) {
        return previous;
      }
      return makeEmptyState(indexVersion, "source");
    }
    if (!transaction.docChanged) {
      if (previous.mode === mode && previous.indexVersion === indexVersion) {
        return previous;
      }
      return buildParagraphSeparationState(transaction.state);
    }
    if (previous.mode === "wysiwyg" && plainTextInsertPreservesSeparators(transaction)) {
      if (previous.separatorStarts.length === 0) {
        return Object.freeze({ ...previous, indexVersion, mode });
      }
      const mappedStarts = previous.separatorStarts.map((start) =>
        transaction.changes.mapPos(start, 1),
      );
      return buildParallelSeparationState(transaction.state, mappedStarts);
    }
    return buildParagraphSeparationState(transaction.state);
  },
  provide(field) {
    return [
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.atomicRanges.of(
        (view) => view.state.field(field, false)?.atomicRanges ?? EMPTY_DECORATION_SET,
      ),
      paragraphSeparatorVerticalKeymap,
    ];
  },
});

/** 注入正文段落分隔投影（行装饰 + 原子范围）。 */
export function createParagraphSeparatorExtension(): Extension {
  return paragraphSeparatorField;
}

/**
 * 供测试与诊断读取：当前状态的结构分隔空行起始偏移列表。
 * 未安装投影字段时返回空数组。
 */
export function inspectParagraphSeparators(state: EditorState): readonly number[] {
  return state.field(paragraphSeparatorField, false)?.separatorStarts ?? [];
}
