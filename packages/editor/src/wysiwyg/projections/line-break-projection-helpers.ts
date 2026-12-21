/**
 * @file line-break-projection-helpers.ts
 * @description 换行投影的纯判定辅助：相邻行断行占用、续行前缀范围与行内闭合尾判定。
 *
 * 从 `line-break-projection.ts` 抽出以保持投影文件在体量阈值以内；只依赖范围索引与
 * 文档文本，不持有状态、不改文档。
 */

import type { EditorState } from "@codemirror/state";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { INLINE_FORMAT_KINDS } from "../../markdown/line-break-inline-format.ts";
import { isOnlyInlineSyntax } from "../../markdown/line-break-inline-coverage.ts";
import { matchLineBreakLedHtmlBlock } from "../../markdown/line-break-html-block.ts";
import { continuationPrefixForText } from "../../markdown/line-break-prefix.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";

/** 是否有完整 HardBreak 记录的物理换行正好结束在 `lineFrom` 之前。 */
function hasHardBreakEndingAt(
  index: MarkdownRangeIndex,
  state: EditorState,
  lineFrom: number,
): boolean {
  return index
    .touching(lineFrom, lineFrom)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.to === lineFrom &&
        isEffectiveHardBreakRecord(state, record),
    );
}

/**
 * 上一行是否已经用自己的断行语义占用「上一行末尾的物理换行」：
 * - 真 HardBreak（反斜杠 / 行尾空格）依赖该换行断行；
 * - 上一行行尾/独占一行的合法 `<br>` 隐藏自身、依赖该换行断行。
 *
 * 此时相邻的新 `<br>` / 真 HardBreak 不能再吞掉这个换行，否则两次断行会被压成一次。
 */
export function previousLineClaimsNewline(
  index: MarkdownRangeIndex,
  state: EditorState,
  lineFrom: number,
): boolean {
  if (lineFrom <= 0) {
    return false;
  }
  if (hasHardBreakEndingAt(index, state, lineFrom)) {
    return true;
  }
  const doc = state.doc;
  const previousLine = doc.lineAt(lineFrom - 1);
  const previousText = doc.sliceString(previousLine.from, previousLine.to);
  const trimmedEnd = previousLine.from + previousText.trimEnd().length;
  return index.touching(previousLine.from, previousLine.to).some((record) => {
    if (record.parserCoverage !== "complete") {
      return false;
    }
    if (record.nodeName === "HTMLTag") {
      const raw = doc.sliceString(record.fullRange.from, record.fullRange.to);
      return record.fullRange.to === trimmedEnd && isLineBreakHtmlTag(raw);
    }
    if (record.nodeName === "HTMLBlock") {
      const raw = doc.sliceString(record.fullRange.from, record.fullRange.to);
      const block = matchLineBreakLedHtmlBlock(raw);
      return (
        block !== null &&
        !block.hasFollowingContent &&
        record.fullRange.from + block.tagTo === trimmedEnd
      );
    }
    return false;
  });
}

/** 同一行内，`tagTo` 之后是否有完整 HardBreak 接着断行（如 `<br>  \n`）。 */
export function hasHardBreakAfterTagOnLine(
  index: MarkdownRangeIndex,
  state: EditorState,
  tagTo: number,
  lineTo: number,
): boolean {
  return index
    .touching(tagTo, lineTo)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.from >= tagTo &&
        record.fullRange.to === lineTo + 1 &&
        state.sliceDoc(tagTo, record.fullRange.from).trim().length === 0 &&
        isEffectiveHardBreakRecord(state, record),
    );
}

/**
 * 行首隐藏前缀长度（空白 + 其它投影隐藏的块标记，如 `>` / `-`）。
 * 供硬换行按键与删空保护判断「下一行可见内容起点」。
 */
function hiddenLinePrefixLength(state: EditorState, lineFrom: number, lineTo: number): number {
  const index = state.field(markdownRangeIndexField, false);
  if (!index || lineTo <= lineFrom) {
    return 0;
  }
  let length = 0;
  while (
    lineFrom + length < lineTo &&
    isOnlyHiddenPrefix(index, state.doc, lineFrom, lineFrom + length + 1)
  ) {
    length += 1;
  }
  return length;
}

/**
 * 硬换行物理换行后的必要续行前缀（与所在行容器一致的部分）结束位置。
 * 只吞掉结构上同一项必需的引用标记/缩进前缀，不吞刻意多余空格或普通正文。
 */
export function structuralContinuationEnd(
  state: EditorState,
  breakLineText: string,
  nextLineFrom: number,
): number {
  const doc = state.doc;
  if (nextLineFrom > doc.length) {
    return Math.min(nextLineFrom, doc.length);
  }
  const required = continuationPrefixForText(breakLineText);
  if (required.length === 0) {
    return nextLineFrom;
  }
  const nextLine = doc.lineAt(nextLineFrom);
  if (nextLine.from !== nextLineFrom || nextLine.to <= nextLine.from) {
    return nextLineFrom;
  }
  const hiddenLength = hiddenLinePrefixLength(state, nextLine.from, nextLine.to);
  const max = Math.min(required.length, hiddenLength);
  const text = doc.sliceString(nextLine.from, nextLine.to);
  let matched = 0;
  while (matched < max && text[matched] === required[matched]) {
    matched += 1;
  }
  return nextLineFrom + matched;
}

/**
 * 判断 `[lineFrom, tagFrom)` 内是否只有空白或被其它投影隐藏的块标记
 * （如 `>` / `-` / `#`），用于识别“行首 `<br>`”。
 */
export function isOnlyHiddenPrefix(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  lineFrom: number,
  tagFrom: number,
): boolean {
  const text = doc.sliceString(lineFrom, tagFrom);
  if (text.trim().length === 0) {
    return true;
  }
  const covered = Array.from({ length: text.length }, () => false);
  for (const record of index.overlapping(lineFrom, tagFrom)) {
    for (const marker of record.markerRanges) {
      const start = Math.max(marker.from, lineFrom) - lineFrom;
      const end = Math.min(marker.to, tagFrom) - lineFrom;
      for (let i = start; i < end; i += 1) {
        covered[i] = true;
      }
    }
  }
  for (let i = 0; i < text.length; i += 1) {
    if (!covered[i] && !/\s/u.test(text[i] ?? "")) {
      return false;
    }
  }
  return true;
}

/**
 * 标签后是否只剩外层行内记录的闭合部分（`**`、`*`、`~~`、`](./x)` 等）。
 *
 * `**甲<br>**`、`[甲<br>](./x)` 这类形状里物理换行仍承担本行断行，标签不能再叠一次。
 * 只承认真实记录的外层范围与内容区，不靠字符白名单猜文本：
 * `甲<br>**`（无外层记录）与 `**甲<br>**  `（后有两个空格构成第二个硬换行）都不在此列。
 */
export function isOnlyInlineClosingMarkers(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  from: number,
  lineTo: number,
): boolean {
  if (doc.sliceString(from, lineTo).trim().length === 0) {
    return false;
  }
  if (hasHardBreakWithin(index, from, lineTo)) {
    return false;
  }
  return index.overlapping(from, from).some((record) => {
    // 只看**包裹**这个标签的外层行内格式/链接记录；标签自身、容器与块级记录都不算。
    if (!INLINE_FORMAT_KINDS.has(record.kind) || record.contentRange === null) {
      return false;
    }
    if (record.fullRange.from >= from || record.fullRange.to < from) {
      return false;
    }
    // 标签必须结束在该记录内容区的末尾：之后只剩闭合标记与目的地。
    // `[甲<br>乙](./xy)` 里 `乙` 仍在内容区内，不属此列（那里需要真实断行）。
    if (record.contentRange.to !== from) {
      return false;
    }
    // 且标签之后到行尾只能剩语法（闭合标记 / 链接目的地 / 空白）。
    return isOnlyInlineSyntax(index, doc, from, lineTo);
  });
}

/**
 * 区间内是否有**额外的**真实 HardBreak（如标签后紧跟两个空格形成的第二个硬换行）。
 * 只认从 `from` 之后开始的记录，标签自身的记录不计入。
 */
function hasHardBreakWithin(index: MarkdownRangeIndex, from: number, to: number): boolean {
  return index
    .overlapping(from, to)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.from > from &&
        record.fullRange.to <= to + 1,
    );
}
