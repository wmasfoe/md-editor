/**
 * @file line-break-plain.ts
 * @description 纯字符串：把 Markdown 源码中的硬换行映射为普通文本里的真实换行。
 *
 * 仅供剪贴板自有载荷的一致性校验（粘贴时确认载荷的 Markdown 语义与 `text/plain` 吻合），
 * 不依赖 EditorState / DOM。规则与编辑器换行投影一致：
 * - `HardBreak`（反斜杠 / 两个以上空格 + 换行）→ 一个换行；
 * - 合法 `<br>` 标签：同行内 → 一个换行；行首/行尾/独占行 → 由原有物理换行提供断行，
 *   独占一行时吞掉相邻一次物理换行，避免普通软换行叠出空白行。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { isLineBreakHtmlTag } from "@md-editor/shared";
import { M1_MARKDOWN_EXTENSIONS } from "./extensions.ts";

const plainTextParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

interface PlainReplacement {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

interface SourceLine {
  readonly from: number;
  readonly to: number;
}

function lineAt(lineStarts: readonly number[], sourceLength: number, position: number): SourceLine {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((lineStarts[middle] ?? 0) <= position) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const from = lineStarts[low] ?? 0;
  const next = lineStarts[low + 1];
  return { from, to: next === undefined ? sourceLength : next - 1 };
}

function planTagReplacement(
  source: string,
  lineStarts: readonly number[],
  tagFrom: number,
  tagTo: number,
): PlainReplacement | null {
  const line = lineAt(lineStarts, source.length, tagFrom);
  if (tagTo > line.to || source.slice(tagFrom, tagTo).includes("\n")) {
    return null;
  }
  const before = source.slice(line.from, tagFrom);
  const after = source.slice(tagTo, line.to);
  const atLineStart = before.trim().length === 0;
  const atLineEnd = after.trim().length === 0;
  const hasPreviousLine = line.from > 0;
  const hasNextLine = line.to < source.length;
  if (atLineStart && atLineEnd) {
    if (!hasPreviousLine) {
      if (!hasNextLine) {
        return { from: tagFrom, to: tagTo, insert: "\n" };
      }
      return { from: tagFrom, to: tagTo, insert: "" };
    }
    return { from: line.from - 1, to: tagTo, insert: "" };
  }
  if (atLineStart && hasPreviousLine) {
    return { from: tagFrom, to: tagTo, insert: "" };
  }
  if (atLineEnd) {
    if (!hasNextLine) {
      return { from: tagFrom, to: tagTo, insert: "\n" };
    }
    return { from: tagFrom, to: tagTo, insert: "" };
  }
  return { from: tagFrom, to: tagTo, insert: "\n" };
}

/**
 * 将一段 Markdown 源码中的硬换行转换为纯文本实际换行；其余源码逐字保留。
 */
export function markdownHardBreakPlainText(source: string): string {
  if (source.length === 0) {
    return source;
  }
  const lineStarts: number[] = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") {
      lineStarts.push(index + 1);
    }
  }
  const replacements: PlainReplacement[] = [];
  const visit = (node: SyntaxNode): void => {
    if (node.name === "HardBreak") {
      if (node.from < node.to) {
        replacements.push({ from: node.from, to: node.to, insert: "\n" });
      }
      return;
    }
    if (node.name === "HTMLTag" || node.name === "HTMLBlock") {
      const raw = source.slice(node.from, node.to);
      if (node.name === "HTMLTag") {
        if (isLineBreakHtmlTag(raw)) {
          const plan = planTagReplacement(source, lineStarts, node.from, node.to);
          if (plan) {
            replacements.push(plan);
          }
        }
        return;
      }
      const trimmed = raw.trim();
      if (trimmed.length === 0 || /[\r\n]/u.test(trimmed) || !isLineBreakHtmlTag(trimmed)) {
        return;
      }
      const tagFrom = node.from + (raw.length - raw.trimStart().length);
      const plan = planTagReplacement(source, lineStarts, tagFrom, tagFrom + trimmed.length);
      if (plan) {
        replacements.push(plan);
      }
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(plainTextParser.parse(source).topNode);
  if (replacements.length === 0) {
    return source;
  }
  replacements.sort((left, right) => left.from - right.from || left.to - right.to);
  let out = "";
  let position = 0;
  for (const replacement of replacements) {
    if (replacement.from < position) {
      continue;
    }
    out += source.slice(position, replacement.from);
    out += replacement.insert;
    position = replacement.to;
  }
  out += source.slice(position);
  return out;
}
