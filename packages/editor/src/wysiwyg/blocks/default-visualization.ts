/**
 * @file default-visualization.ts
 * @description 兜底原子块（Default Atom）视觉投影、原子选区构造与显示文字。
 * 对于未定制专用富交互组件的语法块（如 Setext 标题、数学公式、自定义指令等），
 * 以安全的降级挂件（DefaultAtomWidget）与完整选区保护呈现。
 */

import type { EditorState, Range } from "@codemirror/state";
import { Decoration } from "@codemirror/view";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import { markdownHardBreakPlainText } from "../../markdown/line-break-plain.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import {
  hardBreakPlainText,
  lineBreakProjectionField,
} from "../projections/line-break-projection.ts";
import { hasCurrentSourceFingerprint, isDefaultAtomRecord } from "./default-atom.ts";
import { DefaultAtomWidget, type DefaultAtomWidgetValue } from "../widgets/default-atom-widget.ts";
import { buildWholeLineBlockReplacement } from "./block-replacement.ts";

/**
 * 构建降级兜底原子块的 Replace 装饰挂件。
 */
export function buildDefaultAtomLayoutDecorations(
  record: MarkdownRangeRecord,
  selected: boolean,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (!isRenderableDefaultAtom(record, state)) {
    return [];
  }
  const value = createDefaultAtomWidgetValue(record, selected, state);
  const widget = new DefaultAtomWidget(value);
  // 整行块级原子块（setext 标题 / 引用式定义 / 脚注定义）必须走统一契约（不对称 Inclusivity），
  // 否则 CM6 会在这类块上方合成幽灵空行。
  if (value.block) {
    return buildWholeLineBlockReplacement({
      record,
      state,
      widget,
      role: "default-atom-widget",
      // setext 标题需要覆盖到行尾换行；引用式/脚注定义保持记录自身范围。
      includeTrailingLineBreak: record.kind === "heading-setext",
    });
  }
  // 行内原子（autolink / 引用式链接 / 脚注引用）保持非 block 的 `inclusive: false`：
  // 它们是行内替换，取消 inclusive 会改变游标 reveal 与选区语义。
  return [
    Decoration.replace({
      widget,
      inclusive: false,
      block: false,
      wysiwygRecordId: record.id,
      wysiwygRole: "default-atom-widget",
    }).range(record.fullRange.from, record.fullRange.to),
  ];
}

export function buildDefaultAtomAtomicRanges(
  record: MarkdownRangeRecord,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (!isRenderableDefaultAtom(record, state)) {
    return [];
  }
  return [
    Decoration.mark({
      wysiwygRecordId: record.id,
      wysiwygRole: "default-atom-atomic",
    }).range(record.fullRange.from, record.fullRange.to),
  ];
}

export function isRenderableDefaultAtom(record: MarkdownRangeRecord, state: EditorState): boolean {
  if (!isDefaultAtomRecord(record)) {
    return false;
  }
  if (hasCurrentSourceFingerprint(record, state)) {
    return true;
  }
  getWysiwygDiagnostics(state)?.recordSafeFallback("DEFAULT_ATOM_FINGERPRINT_MISMATCH");
  return false;
}

function createDefaultAtomWidgetValue(
  record: MarkdownRangeRecord,
  selected: boolean,
  state: EditorState,
): DefaultAtomWidgetValue {
  const source = state.sliceDoc(record.fullRange.from, record.fullRange.to);
  const content = record.contentRange
    ? state.sliceDoc(record.contentRange.from, record.contentRange.to)
    : source;
  const presentation = defaultAtomPresentation(record, source, content, state);
  return {
    recordId: record.id,
    kind: record.kind,
    selected,
    diagnostics: getWysiwygDiagnostics(state),
    ...presentation,
  };
}

function defaultAtomPresentation(
  record: MarkdownRangeRecord,
  source: string,
  content: string,
  state: EditorState,
): Omit<DefaultAtomWidgetValue, "recordId" | "kind" | "selected" | "diagnostics"> {
  if (record.kind === "heading-setext") {
    const level = record.nodeName === "SetextHeading1" ? 1 : 2;
    // 标题正文里的换行语法（`<br>` / 行尾反斜杠 / 行末双空格）必须显示成真实换行，
    // 且行内代码与转义里的字面量保持原样 —— 判定见下方 setextHeadingText。
    const heading = setextHeadingText(state, record);
    return {
      primaryText: heading.displayText,
      secondaryText: null,
      accessibleLabel: `Heading level ${level}: ${heading.accessibleText}`,
      block: true,
      headingLevel: level,
    };
  }
  if (record.kind === "autolink") {
    const label = content.replace(/^<|>$/gu, "");
    return {
      primaryText: label,
      secondaryText: null,
      accessibleLabel: `Automatic link: ${label}`,
      block: false,
      headingLevel: null,
    };
  }
  if (record.kind === "reference-link" || record.kind === "reference-image") {
    const match = /^!?\[([^\]]*)\](?:\[([^\]]*)\])?$/u.exec(source);
    const label = match?.[1] || content;
    const reference = match?.[2] || label;
    const imagePrefix = record.kind === "reference-image" ? "Image " : "";
    return {
      primaryText: label,
      secondaryText: `[${reference}]`,
      accessibleLabel: `${imagePrefix}reference ${label}: ${reference}`,
      block: false,
      headingLevel: null,
    };
  }
  if (record.kind === "reference-definition") {
    const match = /^\[([^\]]+)\]:[ \t]*(.*)$/u.exec(source);
    const label = match?.[1] ?? source;
    const destination = match?.[2] ?? "";
    return {
      primaryText: label,
      secondaryText: destination,
      accessibleLabel: `Reference definition ${label}: ${destination}`,
      block: true,
      headingLevel: null,
    };
  }
  if (record.kind === "footnote") {
    const definition = record.nodeName === "FootnoteDefinition";
    const match = definition
      ? /^\[\^([^\]]+)\]:[ \t]*(.*)$/u.exec(source)
      : /^\[\^([^\]]+)\]$/u.exec(source);
    const label = match?.[1] ?? source;
    const body = definition ? (match?.[2] ?? "") : null;
    return {
      primaryText: label,
      secondaryText: body,
      accessibleLabel: definition
        ? `Footnote definition ${label}: ${body}`
        : `Footnote reference ${label}`,
      block: definition,
      headingLevel: null,
    };
  }
  return {
    primaryText: source,
    secondaryText: null,
    accessibleLabel: source,
    block: false,
    headingLevel: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Setext 标题的显示文字
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Setext 标题的显示文字与其无障碍标题文字。
 *
 * ## 问题
 *
 * Setext 标题（`甲<br>乙` + `---`）被整块替换成 `DefaultAtomWidget`，此前正文直接取
 * `contentRange` 原文写进文本节点，于是行内换行标签 `<br>` 与行尾反斜杠 `\` 作为
 * **源码字面量**留在标题里（`甲<br>乙`、`甲\` + 换行 + `乙`），行距却仍是单行 ——
 * 与真实渲染的标题（`甲<br />` + 换行 + `乙`）不一致。
 *
 * ## 为什么不用 innerHTML / 全局替换 / 重新解析整篇文档
 *
 * - 标题正文里还可能有行内代码、反斜杠转义与字面标签（`` 甲`<br>`乙 ``、`甲\<br>乙`），
 *   只有**语法识别**能区分它们，字符串替换会把假阳性一起改掉；
 * - 独立解析标题片段会失真（片段可能被当成别的块），重新解析整篇文档又超出本投影的
 *   职责与代价预算。
 *
 * ## 做法
 *
 * 只消费已有的真实上下文与既有工具，不新增语法判定：
 * 1. 输入范围是记录自带的 `contentRange`（标题正文区域），不另取全文；
 * 2. 换行标记的显示替换直接复用硬换行投影的结论：`lineBreakProjectionField` 已按真实
 *    语法树算好“这段源码应替换成什么”，`hardBreakPlainText` 负责把结论套到某个范围上，
 *    本模块只读不改（含 `<br>` / `<BR />` / 带属性 / 行尾反斜杠 / 行末双空格 / 独占一行）；
 * 3. 只为硬换行投影**明确放弃**的跨行标签（`<br` 换行 `/>`，见
 *    `line-break-projection.ts` 的“跨行的畸形标签不处理”）补一条与单行标签一致的局部规则；
 * 4. 容器（引用 / 列表）里的标题正文，续行仍带着结构前缀（`> ` / 内容列缩进）。
 *    那是容器标记而不是标题文字，用既有 `continuationPrefixAt` 的结论裁掉。
 *
 * 显示换行交给文本节点里的 `\n` 与既有 `white-space`（`.cm-line` 已是 `pre-wrap`），
 * 不插入 `<br>` 元素、不改样式、不动原子导航、选区与源码编辑语义。
 */
export interface SetextHeadingText {
  /** 标题正文的显示文字：换行语法已变成真实 `\n`，其余源码逐字保留。 */
  readonly displayText: string;
  /** 无障碍标题文字：显示文字里的换行折成单个空格，便于朗读。 */
  readonly accessibleText: string;
}

/**
 * 生成 Setext 标题的显示文字与无障碍文字。
 *
 * 只影响 `heading-setext` 原子块的文字内容；标题的原子导航、选区与源码编辑语义不变。
 */
export function setextHeadingText(
  state: EditorState,
  record: MarkdownRangeRecord,
): SetextHeadingText {
  const range = record.contentRange ?? record.fullRange;
  const displayText = buildSetextDisplayText(state, record, range.from, range.to);
  return { displayText, accessibleText: accessibleTextFor(displayText) };
}

/** 无障碍朗读用的文本分隔：换行（含其两侧空白）折成一个空格。 */
function accessibleTextFor(displayText: string): string {
  return displayText.replace(/[ \t]*\n[ \t]*/gu, " ").trim();
}

function buildSetextDisplayText(
  state: EditorState,
  record: MarkdownRangeRecord,
  from: number,
  to: number,
): string {
  if (to <= from) {
    return "";
  }
  // 行尾换行标记（`甲<br>` / `甲  `）的替换会消费紧随的物理换行，而正文区域恰好结束在
  // 该换行之前。把范围沿尾随空白扩到换行之后，投影结论才能完整落进本范围。
  const scanTo = extendOverTrailingWhitespace(state, to, record.fullRange.to);
  const converted = resolveCrossLineTags(state, from, scanTo);
  return stripContainerPrefixes(converted, continuationPrefixAt(state, from)).trimEnd();
}

/** 从 `to` 起沿空白（空格 / Tab / CR / LF）扩展，最远不超过 `limit`。 */
function extendOverTrailingWhitespace(state: EditorState, to: number, limit: number): number {
  const end = Math.min(Math.max(to, limit), state.doc.length);
  let position = to;
  while (position < end && /[ \t\r\n]/u.test(state.sliceDoc(position, position + 1))) {
    position += 1;
  }
  return position;
}

/**
 * 应用跨行换行标签的显示替换；其余源码交给硬换行投影的既有结论。
 * 跨行标签必须先切掉，因为它自身包含物理换行，会改变后续文本的行结构。
 */
function resolveCrossLineTags(state: EditorState, from: number, to: number): string {
  const cuts = crossLineTagCuts(state, from, to);
  if (cuts.length === 0) {
    return setextPlainSegment(state, from, to);
  }
  let out = "";
  let cursor = from;
  for (const cut of cuts) {
    if (cut.from < cursor) {
      continue;
    }
    out += setextPlainSegment(state, cursor, cut.from);
    out += cut.insert;
    cursor = cut.to;
  }
  return out + setextPlainSegment(state, cursor, to);
}

/**
 * 区间内的纯文本：优先用硬换行投影给出的真实上下文结论；
 * 宿主未装载 WYSIWYG 换行投影时退回同一规则集的纯字符串实现（仅此一处兜底）。
 */
function setextPlainSegment(state: EditorState, from: number, to: number): string {
  if (to <= from) {
    return "";
  }
  if (state.field(lineBreakProjectionField, false)) {
    return hardBreakPlainText(state, from, to);
  }
  return markdownHardBreakPlainText(state.sliceDoc(from, to));
}

interface SetextCut {
  readonly from: number;
  readonly to: number;
  /** 该片段在显示文字里贡献的内容。 */
  readonly insert: string;
}

/**
 * 区间内**跨行**书写的合法换行标签（取真实语法树的 `HTMLTag` 记录）。
 *
 * 单行标签由硬换行投影统一处理，这里只取它明确跳过的跨行标签
 * （`<br\n/>`、`<br\n title='a>b'\n />`）。行内代码与反斜杠转义不会产生 `HTMLTag`
 * 记录，因此不会被误当成换行。
 */
function crossLineTagCuts(state: EditorState, from: number, to: number): readonly SetextCut[] {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return [];
  }
  const cuts: SetextCut[] = [];
  for (const record of index.records) {
    if (record.nodeName !== "HTMLTag" || record.parserCoverage !== "complete") {
      continue;
    }
    if (record.fullRange.from < from || record.fullRange.to > to) {
      continue;
    }
    const raw = state.sliceDoc(record.fullRange.from, record.fullRange.to);
    if (!raw.includes("\n") || !isLineBreakHtmlTag(raw)) {
      continue;
    }
    cuts.push(crossLineTagCut(state, from, to, record.fullRange.from, record.fullRange.to));
  }
  return cuts;
}

/**
 * 跨行换行标签的显示替换，语义与单行标签一致：
 * 物理换行已经能提供断行的一侧不再额外产出换行，只有“前后都是正文”时才由标签自己断行。
 */
function crossLineTagCut(
  state: EditorState,
  from: number,
  to: number,
  tagFrom: number,
  tagTo: number,
): SetextCut {
  const doc = state.doc;
  const lineFrom = doc.lineAt(tagFrom).from;
  const lineTo = doc.lineAt(Math.max(tagFrom, tagTo - 1)).to;
  const before = state.sliceDoc(Math.max(lineFrom, from), tagFrom);
  const after = state.sliceDoc(tagTo, Math.min(lineTo, to));
  const atLineStart = before.trim().length === 0;
  const atLineEnd = after.trim().length === 0;
  if (!atLineStart && !atLineEnd) {
    // 前后都是正文：标签自己产出一次断行。
    return { from: tagFrom, to: tagTo, insert: "\n" };
  }
  if (!atLineStart) {
    // 行尾标签：紧随的物理换行负责断行。
    return { from: tagFrom, to: tagTo, insert: "" };
  }
  // 行首标签：前一个物理换行负责断行；独占整行时再吞掉紧随的一次换行，避免叠出空行。
  const swallowFollowingNewline =
    atLineEnd && tagTo < to && state.sliceDoc(tagTo, tagTo + 1) === "\n";
  return { from: tagFrom, to: swallowFollowingNewline ? tagTo + 1 : tagTo, insert: "" };
}

/**
 * 裁掉续行的容器结构前缀（`> ` / 内容列缩进）—— 属于容器标记，不属于标题文字。
 *
 * 前缀由既有 `continuationPrefixAt` 在标题正文起点处一次性给出（同一标题的续行结构一致），
 * 只剥掉**真实命中**的字符，因此刻意多写的缩进仍作为正文保留（与导出结果一致）。
 * 硬换行投影已经吞掉的前缀不再重复处理（那些位置在转换后已是换行）。
 */
function stripContainerPrefixes(converted: string, prefix: string): string {
  if (prefix.length === 0) {
    return converted;
  }
  return converted
    .split("\n")
    .map((line, index) => (index > 0 && line.startsWith(prefix) ? line.slice(prefix.length) : line))
    .join("\n");
}
