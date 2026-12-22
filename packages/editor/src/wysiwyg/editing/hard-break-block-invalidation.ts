/**
 * @file hard-break-block-invalidation.ts
 * @description 输入后文时的「块语法可能被打断」预筛：只在光标贴近硬换行后的下一行时才解析校验。
 *
 * 每次按键都做全量 Markdown 解析会拖慢输入，所以先用纯文本距离做廉价预筛：
 * 变更离断行很远、且不含换行时直接放行；只有贴近时才交给调用方做语法树校验。
 */

import type { Text } from "@codemirror/state";

const BLOCK_INTERRUPT_TAIL_LIMIT = 12;

export function shouldCheckBlockInvalidation(
  candidateDoc: Text,
  breakFrom: number,
  breakTo: number,
  changeFrom: number,
  text: string,
): boolean {
  // 仅当变更落在硬换行后的下一行附近（可能改变块起始语法）时才解析校验，避免每次按键全量解析。
  const line = candidateDoc.lineAt(Math.min(breakTo, candidateDoc.length));
  if (changeFrom < line.from - 1 || changeFrom > line.to) {
    return false;
  }
  if (text.includes("\n") || text.includes("\r")) {
    return true;
  }
  const prefixLength = approximateHiddenLinePrefixLength(candidateDoc, line.from, line.to);
  const visibleBefore = Math.max(0, changeFrom - line.from - prefixLength);
  return visibleBefore <= BLOCK_INTERRUPT_TAIL_LIMIT || breakTo === line.from;
}

/** 预筛专用：粗略估计行首隐藏/标记字符长度，避免每次按键都全量解析。 */
function approximateHiddenLinePrefixLength(doc: Text, lineFrom: number, lineTo: number): number {
  let index = lineFrom;
  while (index < lineTo && /[ \t>*+-]|\d/u.test(doc.sliceString(index, index + 1))) {
    index += 1;
  }
  return index - lineFrom;
}
