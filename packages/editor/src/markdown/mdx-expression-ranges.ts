import type { Parser } from "@lezer/common";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";

/**
 * MDX 表达式（`{…}`）的受保护范围。
 *
 * MDX 的流式与行内表达式不在任何现成的语法面里：`lang-markdown` 不认识 MDX，范围索引只
 * 产出 `mdx-jsx` 元素记录（带表达式属性/children 的元素还会整段降级丢弃）。而花括号里是
 * JavaScript 正身，补一个空格就会破坏代码（`{fmt("中文abc")}` → `{fmt("中文 abc")}`）。
 * 因此排版按源码扫描补齐这一段；结构化编辑则从语法树确认的正文起点开始。
 *
 * 扫描刻意保守：支持嵌套花括号与字符串字面量（`"` / `'` / `` ` `` 内的花括号不是边界），
 * 未闭合的花括号不产生范围（那不是表达式，只是正文里的一个字符）。宁可多保护一段，
 * 也不改到代码。
 */
export function collectMdxExpressionRanges(source: string): readonly SourceRange[] {
  const ranges: SourceRange[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] !== "{") {
      cursor += 1;
      continue;
    }
    const end = findTypographyExpressionEnd(source, cursor);
    if (end === -1) {
      cursor += 1;
      continue;
    }
    ranges.push({ from: cursor, to: end });
    cursor = end;
  }
  return ranges;
}

function findTypographyExpressionEnd(source: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") {
      depth += 1;
      continue;
    }
    if (character === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** Return the closing brace's end offset once the JSX grammar confirms the boundary. */
export function findMdxExpressionEnd(
  parser: Parser,
  source: string,
  start: number,
  quoteDepth: number,
): number {
  const firstBrace = source.indexOf("}", start + 1);
  if (firstBrace === -1) return -1;

  // MDX braces contain an expression, just like a JS template interpolation. The
  // synthetic prefix lets Lezer distinguish division, regex, JSX and nested templates.
  // Grow the prefix only when it might end inside the expression.
  // Strip Markdown container markers from continuation lines while retaining offsets.
  const quotePrefix =
    quoteDepth > 0 ? new RegExp(`([\\r\\n])((?: {0,3}>[ \\t]?){1,${quoteDepth}})`, "gu") : null;
  let end = firstBrace + 1;
  for (;;) {
    const prefix = source.slice(start, end);
    const code = quotePrefix
      ? prefix.replace(
          quotePrefix,
          (_match, lineBreak: string, markers: string) => lineBreak + markers.replaceAll(">", " "),
        )
      : prefix;
    const closing = findInterpolationEnd(parser, "`$" + code);
    if (closing >= 0) return start + closing - 2;
    if (end === source.length) return -1;
    end = Math.min(source.length, start + 2 * (end - start));
  }
}

function findInterpolationEnd(parser: Parser, input: string): number {
  for (;;) {
    const tree = parser.parse(input);
    const interpolation = tree.topNode.firstChild?.firstChild?.getChild("Interpolation");
    if (!interpolation) return -1;

    // Lezer stops line comments only at LF. Normalize the first ECMAScript line
    // terminator in each comment without changing literal contents or source offsets.
    let incomplete = interpolation.lastChild?.name !== "InterpolationEnd";
    let normalized = "";
    let from = 0;
    interpolation.cursor().iterate((node) => {
      // Error recovery can pair a brace from a later paragraph with an incomplete expression.
      if (node.type.isError) incomplete = true;
      if (node.name !== "LineComment") return;
      const offset = input.slice(node.from, node.to).search(/[\r\u2028\u2029]/u);
      if (offset < 0) return;
      const end = node.from + offset;
      normalized += input.slice(from, end) + "\n";
      from = end + 1;
    });
    if (from === 0) return incomplete ? -1 : interpolation.to;
    input = normalized + input.slice(from);
  }
}
