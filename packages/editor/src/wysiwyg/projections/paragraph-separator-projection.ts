/**
 * @file paragraph-separator-projection.ts
 * @description 正文段落分隔投影：结构分隔空行压缩渲染，且不可作为光标停靠点。
 *
 * 背景（见已确认方案与协调口径）：
 * - 正文 Enter 一次在 Markdown 中产生空行分段（两次换行）；上一段末行到下一段首行的
 *   基线距离必须等于 main 单次换行的 1.4 倍，随字号缩放，且不得叠加段前/段后留白。
 *   单个空行「本身」就是分隔行：把分隔空行行高压到 0.4 倍，相加即 1 + 0.4 = 1.4 倍。
 * - 只有结构分隔行走压缩与原子范围（不可停靠）；刻意保留的多个空行里，除紧邻下一段
 *   的那一个之外都保持正常行高且可停靠。
 * - 不作用于标题、代码块、表格、引用、列表等特殊块，也不作用于源码模式。
 *
 * 实现要点：
 * - 结构判定完全由当前 `EditorState` 的文档结构与 `markdownRangeIndexField` 推导，
 *   因此旧文档与保存重开渲染一致（不依赖编辑历史）。
 * - 行装饰只设置 class，由 `core-css.ts` 把 `line-height` 乘 0.4（不用 margin/padding，
 *   遵守高度图契约）；原子范围覆盖 `[line.from - 1, line.from + 1]`，使分隔行的唯一
 *   光标位置（line.from）落在范围内部，CM6 的方向键 / 点击 / 拖选 / 删词都自动跳过它。
 */

import {
  type EditorState,
  type Extension,
  type Line,
  type Range,
  StateField,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { isPlainTextInput } from "../input/plain-text-input.ts";
import { editorModeField } from "../../mode.ts";
import {
  containerExitParagraphContext,
  freshProseParagraphStarts,
  proseSplitStateField,
} from "../editing/prose-split.ts";

/** 分隔空行行装饰 class；具体高度由编辑器样式表按主题行高 × 0.4 渲染。 */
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

/** 行是否落在特殊块（非正文段落上下文）内。 */
export function lineInsideSpecialBlock(state: EditorState, line: Line): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  for (const record of index.overlapping(line.from, line.to)) {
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
 * （不是分隔空行），使输入首字前后都保持 1.4 倍基线距离。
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
  const containerSeparators = collectContainerExitSeparatorLines(state);
  if (containerSeparators.length === 0) {
    return separators;
  }
  return [...new Set([...separators, ...containerSeparators])].toSorted(
    (left, right) => left - right,
  );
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
 * 正文段落分隔投影 StateField。
 * 提供行装饰（0.4 行高）与原子范围（不可停靠）。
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
