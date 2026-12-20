/**
 * @file line-break-guard.ts
 * @description 受控 `<br>` 写入前的反斜杠奇偶保护（共享奇偶判定与单个防转义空格）。
 *
 * Markdown 中紧贴奇数个反斜杠的 `<` 会被转义为字面标签；当正文/保护路径需要真正插入
 * 有效换行标签时，统一在标签前补一个空格。偶数个反斜杠已自行配成字面转义，不再补空格。
 */

import type { Text } from "@codemirror/state";

export const LINE_BREAK_TAG = "<br>";

export interface GuardedLineBreakInsert {
  /** 需要插入的文本（`<br>` 或 ` <br>`） */
  readonly insert: string;
  /** 标签相对插入起点的偏移（有保护空格时为 1） */
  readonly tagOffset: number;
  /** 保护空格数量（0 或 1） */
  readonly guard: number;
}

/** 位置前是否紧跟奇数个未配对的反斜杠。 */
export function endsWithUnescapedBackslash(
  doc: Pick<Text, "sliceString">,
  position: number,
): boolean {
  let count = 0;
  for (let index = position - 1; index >= 0; index -= 1) {
    if (doc.sliceString(index, index + 1) !== "\\") {
      break;
    }
    count += 1;
  }
  return count % 2 === 1;
}

/** 在 `position` 前写入有效 `<br>` 所需的受保护插入内容与偏移。 */
export function guardedLineBreakInsert(
  doc: Pick<Text, "sliceString">,
  position: number,
): GuardedLineBreakInsert {
  const guard = endsWithUnescapedBackslash(doc, position) ? 1 : 0;
  return {
    insert: guard === 1 ? ` ${LINE_BREAK_TAG}` : LINE_BREAK_TAG,
    tagOffset: guard,
    guard,
  };
}

/**
 * 识别合法换行标签左侧的「防转义保护空格」范围。
 *
 * 语义与已验收的表格路径一致：当标签（或行尾硬换行标记）紧邻左侧是
 * **一串奇数个字面反斜杠 + 恰好一个 ASCII 空格**时，那个空格是写入
 * `<br>` 时补的防转义标记，不属于正文——显示、光标/原子范围与普通复制
 * 都必须跳过它，否则正文视觉层与纯文本里会多一个 U+0020。
 *
 * 只认这一种精确形状，不做全文替换：
 * - 反斜杠必须**连续且为奇数个**（偶数个自行配成字面转义，不补空格）；
 * - 中间**恰好一个** ASCII 空格（多空格、Tab、全角空白都不是保护空格）；
 * - 空格之后必须紧跟合法换行标签（由调用方用 shared 的整串判定确认）。
 *
 * @param source 整段源码
 * @param tagFrom 合法换行标签的源码起点
 * @returns 保护空格的单字符范围；不匹配时为 `null`
 */
export function guardSpaceBefore(
  source: string,
  tagFrom: number,
): { readonly from: number; readonly to: number } | null {
  const spaceIndex = tagFrom - 1;
  if (spaceIndex < 0 || source[spaceIndex] !== " ") {
    return null;
  }
  let backslashStart = spaceIndex;
  while (backslashStart > 0 && source[backslashStart - 1] === "\\") {
    backslashStart -= 1;
  }
  const runLength = spaceIndex - backslashStart;
  if (runLength === 0 || runLength % 2 === 0) {
    return null;
  }
  return { from: spaceIndex, to: tagFrom };
}

/**
 * 投影用：给定标记起点，返回「含防转义保护空格」的视觉起点；无保护空格时原样返回。
 *
 * 把「是否有保护空格」的判断收敛在这里，投影侧两个调用点（行内标签与行尾反斜杠
 * 硬换行）只需一行，避免各写一份偏移计算。
 */
export function guardStart(
  source: { toString(): string },
  markerFrom: number,
  fallback: number,
): number {
  return guardSpaceBefore(source.toString(), markerFrom)?.from ?? fallback;
}
