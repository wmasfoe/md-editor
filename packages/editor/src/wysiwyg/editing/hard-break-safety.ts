/**
 * @file hard-break-safety.ts
 * @description 硬换行「写入是否安全」的纯语法判定。
 *
 * 只回答一个问题：在候选文档里，`breakStart` 处是否真的形成硬换行，且换行后的正文
 * 仍属于同一父节点，同时插入前所在的外层行内包装节点（粗体/斜体/删除线/链接/图片）
 * 没有因插入而被破坏退化为字面符号。不持有状态、不改文档；命令层只按结果决定写入哪个形态。
 * 独立成模块是为了让命令入口保持清楚的顺序，并把语法校验细节收敛到一处。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";

const hardBreakSafetyParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

/** 插入硬换行时不能被破坏的外层行内包装节点。 */
const INLINE_WRAPPER_NAMES: ReadonlySet<string> = new Set([
  "StrongEmphasis",
  "Emphasis",
  "Strikethrough",
  "Link",
  "Image",
]);

/** 插入前原文及其对应的断行起点（用于对照外层行内包装链）。 */
export interface HardBreakBaseline {
  readonly source: string;
  readonly position: number;
}

export function findHardBreak(
  node: SyntaxNode,
  breakStart: number,
  markerLength: number,
): { readonly parent: SyntaxNode | null } | null {
  if (
    node.name === "HardBreak" &&
    node.from === breakStart &&
    node.to === breakStart + markerLength
  ) {
    return { parent: node.parent };
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const found = findHardBreak(child, breakStart, markerLength);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 收集 `position` 严格内部的外层行内包装节点名（外层到内层）。 */
function collectWrapperChain(node: SyntaxNode, position: number, out: string[]): void {
  if (node.to <= position || node.from >= position) {
    return;
  }
  if (INLINE_WRAPPER_NAMES.has(node.name)) {
    out.push(node.name);
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    collectWrapperChain(child, position, out);
  }
}

/** `position` 处插入前原文的外层行内包装链。 */
function baselineWrapperChain(baseline: HardBreakBaseline): readonly string[] {
  const tree = hardBreakSafetyParser.parse(baseline.source);
  const chain: string[] = [];
  collectWrapperChain(tree.topNode, baseline.position, chain);
  return chain;
}

/** 新树中 `HardBreak` 所在位置的外层行内包装链（外层到内层）。 */
function hardBreakWrapperChain(parent: SyntaxNode | null): readonly string[] {
  const chain: string[] = [];
  for (let current = parent; current; current = current.parent) {
    if (INLINE_WRAPPER_NAMES.has(current.name)) {
      chain.unshift(current.name);
    }
  }
  return chain;
}

function sameChain(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

/**
 * 候选文档是否在 `breakStart` 处形成真实硬换行，且换行后的正文仍属于同一父节点；
 * 传入 `baseline` 时还要保证插入前所在的外层行内包装节点在候选树中仍然完好包裹该硬换行。
 * `markerLength` = 标记文本长度 + 换行符 1（反斜杠/两个空格为 3，四个空格为 5）。
 */
export function hasSafeHardBreak(
  source: string,
  breakStart: number,
  prefixLength: number,
  markerLength = 2,
  baseline?: HardBreakBaseline,
): boolean {
  const tree = hardBreakSafetyParser.parse(source);
  const found = findHardBreak(tree.topNode, breakStart, markerLength);
  if (!found?.parent) {
    return false;
  }
  if (found.parent.to < breakStart + markerLength + prefixLength + 1) {
    return false;
  }
  if (!baseline) {
    return true;
  }
  const expected = baselineWrapperChain(baseline);
  if (expected.length === 0) {
    return true;
  }
  return sameChain(expected, hardBreakWrapperChain(found.parent));
}
