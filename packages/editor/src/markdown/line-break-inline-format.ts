/**
 * @file line-break-inline-format.ts
 * @description 包裹换行标签、且闭合部分在标签之后的行内格式类型清单。
 *
 * 投影（是否合并断行）与编辑（合并删除范围）必须用同一份清单，否则会出现
 * 「显示已合并但删除仍拆两半」这类不一致。这里只放不可变常量，没有状态。
 */

/** 行内格式 / 链接的 kind：它们的闭合标记可能落在换行标签之后。 */
export const INLINE_FORMAT_KINDS: ReadonlySet<string> = new Set([
  "bold",
  "italic",
  "strikethrough",
  "link",
  "reference-link",
]);
