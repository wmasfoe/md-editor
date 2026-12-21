/**
 * @file line-break-container-prefix.ts
 * @description 从真实 Markdown 容器范围索引推导新硬换行的续行前缀。
 *
 * 不靠当前行文本猜标记：列表续行/lazy 续行的行首可能没有 `- `，正文也可能以 `-`/`>` 开头。
 * 只使用覆盖当前位置的 Blockquote / ListItem 记录，按外层到内层组合其前缀；
 * 引用沿用容器首行的 `>` 写法与可选空白，列表按真实内容列补齐空格，任务项仍属其父列表项。
 */

import type { EditorState } from "@codemirror/state";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { continuationPrefixForText } from "./line-break-prefix.ts";
import { markdownRangeIndexField } from "./range-index.ts";

const CONTAINER_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
]);

function clampPosition(position: number, length: number): number {
  return Math.max(0, Math.min(position, length));
}

/** 单个容器 record 在首行贡献的续行前缀片段；quote 取首行真实 marker 写法（含可选 ASCII 空白），列表按内容列补空格。 */
export function containerPrefixContribution(
  doc: EditorState["doc"],
  record: MarkdownRangeRecord,
): string {
  const contentFrom = record.contentRange?.from;
  if (contentFrom === undefined) {
    return "";
  }
  if (record.kind === "quote") {
    const firstLine = doc.lineAt(record.fullRange.from);
    const marker = record.markerRanges
      .filter((range) => doc.lineAt(range.from).number === firstLine.number)
      .toSorted((left, right) => left.from - right.from)[0];
    if (!marker) {
      return doc.sliceString(record.fullRange.from, contentFrom);
    }
    let contribution = doc.sliceString(record.fullRange.from, marker.from);
    contribution += doc.sliceString(marker.from, marker.to);
    const nextCharacter = doc.sliceString(marker.to, Math.min(marker.to + 1, doc.length));
    if (nextCharacter === " " || nextCharacter === "\t") {
      contribution += nextCharacter;
    }
    return contribution;
  }
  return " ".repeat(Math.max(0, contentFrom - record.fullRange.from));
}

function indexedContainerRecordsAt(
  state: EditorState,
  position: number,
): readonly MarkdownRangeRecord[] {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return [];
  }
  const doc = state.doc;
  const clamped = clampPosition(position, doc.length);
  return index
    .overlapping(clamped, clamped)
    .filter(
      (record) =>
        record.parserCoverage === "complete" &&
        CONTAINER_KINDS.has(record.kind) &&
        record.contentRange !== null,
    )
    .toSorted(
      (left, right) =>
        left.fullRange.from - right.fullRange.from || right.fullRange.to - left.fullRange.to,
    );
}

/** 单个容器在完整容器链中的前缀贡献（含容器 record，供引用分段/嵌套退层定位内层 quote）。 */
export interface ContainerPrefixComponent {
  readonly record: MarkdownRangeRecord;
  readonly contribution: string;
}

/**
 * 读取当前位置所属真实容器链（外层到内层），同时返回每层 record 与前缀贡献。
 * 最外层容器按 CommonMark 允许前导 ASCII 缩进，而范围索引起点可能不含该缩进，这里补回；
 * 嵌套/列表内层不重复拼接外层标记。
 */
export function containerPrefixComponentsWithRecordsAt(
  state: EditorState,
  position: number,
): readonly ContainerPrefixComponent[] {
  const doc = state.doc;
  const records = indexedContainerRecordsAt(state, position);
  if (records.length === 0) {
    return [];
  }
  const components = records.map((record) => ({
    record,
    contribution: containerPrefixContribution(doc, record),
  }));
  const first = components[0];
  if (first) {
    const firstLine = doc.lineAt(first.record.fullRange.from);
    if (first.record.fullRange.from > firstLine.from) {
      const leadingIndent = doc.sliceString(firstLine.from, first.record.fullRange.from);
      if (/^[ \t]*$/u.test(leadingIndent)) {
        components[0] = {
          record: first.record,
          contribution: leadingIndent + first.contribution,
        };
      }
    }
  }
  return components.filter((component) => component.contribution.length > 0);
}

/**
 * 读取当前位置所属真实容器链的逐层续行前缀组件（外层到内层，纯字符串）。
 * 没有容器覆盖时返回空数组（不把续行正文误当标记）。
 */
export function continuationPrefixComponentsAt(
  state: EditorState,
  position: number,
): readonly string[] {
  const doc = state.doc;
  const clamped = clampPosition(position, doc.length);
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    const fallback = continuationPrefixForText(doc.lineAt(clamped).text);
    return fallback.length > 0 ? [fallback] : [];
  }
  return indexedContainerRecordsAt(state, position)
    .map((record) => containerPrefixContribution(doc, record))
    .filter((component) => component.length > 0);
}

/** 读取当前位置所属真实容器链的续行前缀；索引缺失时才退回行文本判定。 */
export function continuationPrefixAt(state: EditorState, position: number): string {
  return continuationPrefixComponentsAt(state, position).join("");
}

/** 区间内是否含真实可见内容（ASCII 空白与真实容器/标题标记之外的非空白字符）。 */
export function hasVisibleDocumentContent(state: EditorState, from: number, to: number): boolean {
  const doc = state.doc;
  const index = state.field(markdownRangeIndexField, false);
  const start = clampPosition(from, doc.length);
  const end = clampPosition(to, doc.length);
  for (let position = start; position < end; position += 1) {
    const character = doc.sliceString(position, position + 1);
    if (character === " " || character === "\t" || character === "\r" || character === "\n") {
      continue;
    }
    if (
      !index ||
      !index
        .touching(position, position)
        .some((record) =>
          record.markerRanges.some((marker) => marker.from <= position && position < marker.to),
        )
    ) {
      return true;
    }
  }
  return false;
}
