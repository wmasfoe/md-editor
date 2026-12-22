/**
 * @file line-break-prefix.ts
 * @description 硬换行续行前缀（引用层级 + 列表内容列缩进）的纯文本计算。
 *
 * 供编辑器硬换行投影、按键续写、纯文本复制/校验共用同一规则：
 * - 引用行保留引用标记层级（`> `、`> > ` 等）；
 * - 列表/任务项按内容列缩进（如 `- ` → 2 空格、`10. ` → 4 空格），任务项与父列表同列；
 * - 其余正文行续行前缀为空。
 */

const QUOTE_PREFIX = /^(?:[ \t]*>[ \t]?)+/u;
const LIST_MARKER = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)/u;

export function continuationPrefixForText(text: string): string {
  const quote = QUOTE_PREFIX.exec(text)?.[0] ?? "";
  const rest = text.slice(quote.length);
  const listMatch = LIST_MARKER.exec(rest);
  if (!listMatch) {
    return quote;
  }
  const [, indent, marker, separator] = listMatch;
  return `${quote}${" ".repeat((indent?.length ?? 0) + (marker?.length ?? 0) + (separator?.length ?? 0))}`;
}
