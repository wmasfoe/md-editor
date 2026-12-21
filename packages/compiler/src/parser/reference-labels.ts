import { CASE_FOLD_EXCEPTIONS } from "./case-fold-data.ts";

/**
 * CommonMark §4.7 引用标签归一化（链接引用定义与引用式链接共用）。
 *
 * 归一化顺序对应规范定义：
 * 1. 折叠 ASCII 空白（空格、Tab、CR、LF）为单个空格，并去掉首尾空格；
 *    NBSP 等非 ASCII Unicode 空白不得折叠，否则 `[a\u00a0b]` 会误匹配 `[a b]`；
 * 2. 执行 Unicode full case folding（如 `ẞ`/`ß` → `ss`、`İ` → `i\u0307`、连字 `ﬃ` → `ffi`）。
 *
 * 只处理标签内容（方括号内部），调用方从定义/引用语法捕获原始标签文本后传入。
 */
export function normalizeReferenceLabel(rawLabel: string): string {
  const collapsed = rawLabel.replace(/[\t\n\r ]+/g, " ").replace(/^ | $/g, "");
  let folded = "";
  for (const char of collapsed) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    const exception = CASE_FOLD_EXCEPTIONS.get(codePoint);
    folded += exception ?? char.toLowerCase();
  }
  return folded;
}
