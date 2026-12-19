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
