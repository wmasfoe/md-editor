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
    const end = findMdxExpressionEnd(source, cursor);
    if (end === -1) {
      cursor += 1;
      continue;
    }
    ranges.push({ from: cursor, to: end });
    cursor = end;
  }
  return ranges;
}

/**
 * 返回配对右括号之后的位置。结构化编辑对无法区分的 JSX、正则/除法和模板内插返回
 * -1，由调用方保持源码；排版沿用已有的宽松保护范围。
 */
export function findMdxExpressionEnd(source: string, start: number, strict = false): number {
  let depth = 0;
  let quote: string | null = null;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quote !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (strict && quote === "`" && source.startsWith("${", index)) return -1;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (strict && character === "<") return -1;
    if (strict && character === "/") {
      if (source.startsWith("//", index)) {
        const lineTerminator = /[\r\n\u2028\u2029]/gu;
        lineTerminator.lastIndex = index + 2;
        if (!lineTerminator.test(source)) return -1;
        index = lineTerminator.lastIndex - 1;
        continue;
      }
      if (source.startsWith("/*", index)) {
        const end = source.indexOf("*/", index + 2);
        if (end === -1) return -1;
        index = end + 1;
        continue;
      }
      return -1;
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
