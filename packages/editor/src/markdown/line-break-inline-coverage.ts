/**
 * @file line-break-inline-coverage.ts
 * @description 换行标签周围「只剩语法、没有正文」的判定。
 *
 * 投影（是否与相邻物理换行绑定）与编辑（合并删除范围）必须用同一套判据，
 * 否则会出现「显示已合并、删除却拆两半」这类不一致。
 *
 * 判据只来自**语法树明确给出的记录范围**（行内格式/链接的 `fullRange`，其中已含
 * 开闭标记、链接目的地、引用 id 与转义），绝不按标点字符白名单猜原文：
 * 链接目的地可能含任意标点与转义，字符白名单会把它误判成正文。
 * 落在记录之外的非空白字符一律算正文——那时标签必须就地换行，不得吞掉邻行。
 */

import type { EditorState } from "@codemirror/state";
import type { MarkdownRangeIndex } from "./range-index.ts";
import { INLINE_FORMAT_KINDS } from "./line-break-inline-format.ts";

/**
 * `from..to` 是否只由行内记录范围与允许忽略的空白构成（不含正文）。
 *
 * 允许忽略的空白指 ASCII 空白；容器前缀与行首标记由调用方先剥掉再传入。
 */
export function isOnlyInlineSyntax(
  index: MarkdownRangeIndex,
  doc: EditorState["doc"],
  from: number,
  to: number,
): boolean {
  const text = doc.sliceString(from, to);
  if (text.trim().length === 0) {
    return true;
  }
  const covered = Array.from({ length: text.length }, () => false);
  for (const record of index.overlapping(from, to)) {
    if (!INLINE_FORMAT_KINDS.has(record.kind)) {
      continue;
    }
    // 只把该记录**语法部分**计入：开/闭标记、目的地/引用 id 等。
    // 记录的 `contentRange` 是**内容**（正文），绝不能整段当成语法覆盖，
    // 否则 `**甲<br>乙**` 里的正文 `乙` 会被误判为「只剩闭合标记」。
    const content = record.contentRange;
    for (const marker of record.markerRanges) {
      markCovered(covered, marker.from, marker.to, from, to);
    }
    if (content) {
      // 内容区之外的记录剩余部分（链接目的地、引用 id、转义）属语法。
      markCovered(covered, record.fullRange.from, content.from, from, to);
      markCovered(covered, content.to, record.fullRange.to, from, to);
    } else {
      markCovered(covered, record.fullRange.from, record.fullRange.to, from, to);
    }
  }
  for (let position = 0; position < text.length; position += 1) {
    if (!covered[position] && !/\s/u.test(text[position] ?? "")) {
      return false;
    }
  }
  return true;
}

/** 把 `[markerFrom, markerTo)` 与查询区间的交集标记为「语法已覆盖」。 */
function markCovered(
  covered: boolean[],
  markerFrom: number,
  markerTo: number,
  from: number,
  to: number,
): void {
  const start = Math.max(markerFrom, from) - from;
  const end = Math.min(markerTo, to) - from;
  for (let position = start; position < end; position += 1) {
    covered[position] = true;
  }
}
