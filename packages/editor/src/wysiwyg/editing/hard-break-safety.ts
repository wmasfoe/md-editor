/**
 * @file hard-break-safety.ts
 * @description 硬换行「写入是否安全」的纯语法判定。
 *
 * 只回答一个问题：在候选文档里，`breakStart` 处是否真的形成硬换行，且换行后的正文
 * 仍属于同一父节点。不持有状态、不改文档；命令层只按结果决定写入哪个形态。
 * 独立成模块是为了让命令入口保持清楚的顺序，并把语法校验细节收敛到一处。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";

const hardBreakSafetyParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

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

/**
 * 候选文档是否在 `breakStart` 处形成真实硬换行，且换行后的正文仍属于同一父节点。
 * `markerLength` = 标记文本长度 + 换行符 1（反斜杠/两个空格为 3，四个空格为 5）。
 */
export function hasSafeHardBreak(
  source: string,
  breakStart: number,
  prefixLength: number,
  markerLength = 2,
): boolean {
  const tree = hardBreakSafetyParser.parse(source);
  const found = findHardBreak(tree.topNode, breakStart, markerLength);
  if (!found?.parent) {
    return false;
  }
  return found.parent.to >= breakStart + markerLength + prefixLength + 1;
}
