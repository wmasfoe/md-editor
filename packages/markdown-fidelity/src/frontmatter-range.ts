/**
 * @file frontmatter-range.ts
 * @description 文档头部 `---` 围栏的**原始范围契约**（不解析 YAML）。
 *
 * 这一层只根据行结构返回 opening / content / closing / raw 精确范围与 closed /
 * unterminated 状态；它**不判断**该块是否是可渲染的 YAML 元数据。语义判定
 * （是否真实 frontmatter、是否按 Markdown 渲染、是否产出诊断）在专用入口
 * `./frontmatter-metadata.ts`（包导出 `@md-editor/markdown-fidelity/frontmatter`）。
 */

import { normalizeLineEndings } from "@md-editor/shared";

export interface FrontmatterBlock {
  readonly raw: string;
  readonly body: string;
}

export interface MarkdownSourceRange {
  readonly from: number;
  readonly to: number;
}

export interface FrontmatterSourceRange {
  readonly status: "closed" | "unterminated";
  readonly precedence: "frontmatter";
  readonly fullRange: MarkdownSourceRange;
  readonly openingFenceRange: MarkdownSourceRange;
  readonly contentRange: MarkdownSourceRange;
  readonly closingFenceRange: MarkdownSourceRange | null;
  readonly raw: string;
  readonly content: string;
}

export function findFrontmatterSourceRange(markdown: string): FrontmatterSourceRange | null {
  const normalized = normalizeLineEndings(markdown);
  if (!normalized.startsWith("---\n")) {
    return null;
  }

  let lineStart = 4;
  while (lineStart <= normalized.length) {
    const newlineIndex = normalized.indexOf("\n", lineStart);
    const lineEnd = newlineIndex === -1 ? normalized.length : newlineIndex;
    if (normalized.slice(lineStart, lineEnd) === "---") {
      const fullRange = Object.freeze({ from: 0, to: lineEnd });
      const contentRange = Object.freeze({ from: 4, to: lineStart });
      return Object.freeze({
        status: "closed",
        precedence: "frontmatter",
        fullRange,
        openingFenceRange: Object.freeze({ from: 0, to: 3 }),
        contentRange,
        closingFenceRange: Object.freeze({ from: lineStart, to: lineEnd }),
        raw: normalized.slice(fullRange.from, fullRange.to),
        content: normalized.slice(contentRange.from, contentRange.to),
      });
    }

    if (newlineIndex === -1) {
      break;
    }
    lineStart = newlineIndex + 1;
  }

  const fullRange = Object.freeze({ from: 0, to: normalized.length });
  const contentRange = Object.freeze({ from: 4, to: normalized.length });
  return Object.freeze({
    status: "unterminated",
    precedence: "frontmatter",
    fullRange,
    openingFenceRange: Object.freeze({ from: 0, to: 3 }),
    contentRange,
    closingFenceRange: null,
    raw: normalized,
    content: normalized.slice(contentRange.from),
  });
}

export function splitFrontmatter(markdown: string): FrontmatterBlock | null {
  const normalized = normalizeLineEndings(markdown);
  const range = findFrontmatterSourceRange(normalized);
  if (!range || range.status !== "closed") {
    return null;
  }

  // Preserve Frontmatter as raw source; this layer never parses or reorders YAML.
  const bodyStart =
    normalized[range.fullRange.to] === "\n" ? range.fullRange.to + 1 : range.fullRange.to;
  return {
    raw: range.raw,
    body: normalized.slice(bodyStart),
  };
}
