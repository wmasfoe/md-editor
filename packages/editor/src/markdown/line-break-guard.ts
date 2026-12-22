/**
 * @file line-break-guard.ts
 * @description 受控 `<br>` / 反斜杠硬换行写入前的反斜杠奇偶保护（共享奇偶判定与配对转义）。
 *
 * Markdown 中紧贴奇数个未配对反斜杠（如路径尾部 `C:\`）的 `<` 会被转义为字面标签；
 * 需要写入有效换行时统一补一个配对反斜杠，使原反斜杠成为字面 `\\` 转义，标签紧贴偶数个
 * 反斜杠而保持有效（`C:\\<br>` 渲染为 `C:\` + `<br>`，零多余空格）。
 * 偶数个反斜杠已自行配成字面转义，不再补配对反斜杠。
 */

import type { Text } from "@codemirror/state";

export const LINE_BREAK_TAG = "<br>";

export interface GuardedLineBreakInsert {
  /** 需要插入的文本（`<br>` 或 `\<br>`，前缀为本次补的配对反斜杠） */
  readonly insert: string;
  /** 标签相对插入起点的偏移（补了配对反斜杠时为 1） */
  readonly tagOffset: number;
  /** 本次补入的配对反斜杠数量（0 或 1） */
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

/**
 * 在 `position` 前写入有效 `<br>` 所需的受保护插入内容与偏移。
 *
 * 仅当 `position` 前紧跟奇数个未配对反斜杠时补 1 个配对反斜杠（`\<br>`），
 * 让原有反斜杠退化为字面转义，标签本身仍被识别为合法换行标签。
 */
export function guardedLineBreakInsert(
  doc: Pick<Text, "sliceString">,
  position: number,
): GuardedLineBreakInsert {
  const guard = endsWithUnescapedBackslash(doc, position) ? 1 : 0;
  return {
    insert: guard === 1 ? `\\${LINE_BREAK_TAG}` : LINE_BREAK_TAG,
    tagOffset: guard,
    guard,
  };
}
