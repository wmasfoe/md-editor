import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { Lexer, type MarkedOptions, type Token, type Tokens } from "marked";

/** 行尾是否为真实 CommonMark 硬换行：奇数个反斜杠，或两个及以上空格。 */
function hasHardBreakAtEnd(text: string): boolean {
  let backslashes = 0;
  for (let i = text.length - 1; i >= 0 && text[i] === "\\"; i -= 1) backslashes += 1;
  return backslashes % 2 === 1 || / {2,}$/.test(text);
}

/**
 * marked 在列表项内会把「行尾硬换行 + 独占一行的 `<br>`」拆成 text/paragraph
 *（换行只补进 raw、未进 .text）+ html 块；仅在真实硬换行与合法 br 标签同时成立时，
 * 用现有行内 lexer 重解析这两行，其余情况返回 null 保持原义。
 */
export function relexHardBreakBeforeLineBreakTag(
  rawText: string,
  text: string,
  next: Token | undefined,
  options: MarkedOptions,
): Token[] | null {
  if (!next || next.type !== "html") return null;
  const tag = (next as Tokens.HTML).raw.trim();
  if (!isLineBreakHtmlTag(tag)) return null;
  if (rawText !== `${text}\n` || !hasHardBreakAtEnd(text)) return null;
  return Lexer.lexInline(`${rawText}${tag}`, options);
}

/**
 * blockquote 的 raw 若含未带 `>` 且整行恰为合法 `<br>` 的惰性行，说明 marked 把
 * 不应惰性续行的独立标签吞进了引用，内部列表项的 text + html 拆分不能套用上面的合并。
 */
export function hasLazyLineBreakTagLine(raw: string): boolean {
  return raw.split("\n").some((line) => !/^ {0,3}>/.test(line) && isLineBreakHtmlTag(line.trim()));
}
