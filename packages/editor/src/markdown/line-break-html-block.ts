/**
 * @file line-break-html-block.ts
 * @description 识别被 Markdown 解析为 HTMLBlock、但实际由行首合法换行标签引导的源码。
 *
 * 背景：`<br>\n乙` 这类以合法换行标签开头、后续只是普通文字的块，会被 Lezer 归为
 * HTMLBlock。它不需要 HTML 源码态/Esc 挂件，只需要隐藏前导标签并由物理换行提供断行；
 * 若后续还含其它 HTML 标签（真实混合 HTML 块）则继续走原 HTML 投影语义，不在此处理。
 */

import { matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";

export interface LineBreakLedHtmlBlock {
  /** 前导标签在整段 HTMLBlock 源码内的相对起止位置 */
  readonly tagFrom: number;
  readonly tagTo: number;
  /** 标签后是否还有普通正文（而非独占一行的标签） */
  readonly hasFollowingContent: boolean;
}

/**
 * 仅在整段源码允许行首空白 + 一个合法单行换行标签时返回标签范围。
 * 后续若仍出现 `<`（真实混合 HTML）或标签跨行/不合法，一律返回 null 保持原有保护语义。
 */
export function matchLineBreakLedHtmlBlock(source: string): LineBreakLedHtmlBlock | null {
  const leadingWhitespace = /^[ \t]*/u.exec(source)?.[0].length ?? 0;
  const tagFrom = leadingWhitespace;
  const prefix = matchLineBreakHtmlTagPrefix(source.slice(tagFrom));
  if (!prefix || /[\r\n]/u.test(prefix)) {
    return null;
  }
  const tagTo = tagFrom + prefix.length;
  const after = source.slice(tagTo);
  if (after.trim().length === 0) {
    return { tagFrom, tagTo, hasFollowingContent: false };
  }
  // 后续必须是普通文字块（至少跟随一个物理换行，且不能再引入其它 HTML 标签）。
  if (!/[\r\n]/u.test(after) || after.includes("<")) {
    return null;
  }
  return { tagFrom, tagTo, hasFollowingContent: true };
}
