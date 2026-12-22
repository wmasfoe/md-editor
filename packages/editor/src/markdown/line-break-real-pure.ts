/**
 * @file line-break-real-pure.ts
 * @description 纯文本/语法树层的真实硬换行判定辅助：容器作用域结束后的独立换行标签。
 *
 * 当真实容器在某行结束，而紧随其后的整行只是作用域外的一个合法换行标签（可带首尾空白）时，
 * 上行的 `\\`/两空格不再是硬换行标记，而是容器段落末尾的字面内容；该标签由换行标签投影
 * 单独显示为换行。仅依据容器前缀组件与完整单标签行判定，不猜测正文、连续标签或代码。
 */

import type { SyntaxNode } from "@lezer/common";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";

function isOfferableSingleLineBreakTag(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && !/[\r\n]/u.test(trimmed) && isLineBreakHtmlTag(trimmed);
}

/**
 * 下一行是否在某个容器层断开后，剩余部分正好是独立的单个合法换行标签。
 * `components` 为外层到内层的前缀组件；全部命中表示容器仍延续，不抑制硬换行。
 */
export function isContainerEndedStandaloneBreakTag(
  nextLineText: string,
  components: readonly string[],
): boolean {
  if (components.length === 0) {
    return false;
  }
  let offset = 0;
  for (const component of components) {
    if (component.length === 0) {
      continue;
    }
    if (nextLineText.startsWith(component, offset)) {
      offset += component.length;
      continue;
    }
    return isOfferableSingleLineBreakTag(nextLineText.slice(offset));
  }
  return false;
}

function ownQuoteMark(node: SyntaxNode): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "QuoteMark") {
      return child;
    }
    if (child.name === "Blockquote") {
      continue;
    }
    const nested = ownQuoteMark(child);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function ownListMark(node: SyntaxNode): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "ListMark") {
      return child;
    }
    if (child.name === "ListItem" || child.name === "BulletList" || child.name === "OrderedList") {
      continue;
    }
    const nested = ownListMark(child);
    if (nested) {
      return nested;
    }
  }
  return null;
}

function quoteContribution(source: string, node: SyntaxNode): string {
  const marker = ownQuoteMark(node);
  if (!marker) {
    return "";
  }
  let contribution = source.slice(node.from, marker.from);
  contribution += source.slice(marker.from, marker.to);
  const nextCharacter = source.slice(marker.to, marker.to + 1);
  if (nextCharacter === " " || nextCharacter === "\t") {
    contribution += nextCharacter;
  }
  return contribution;
}

function listContribution(source: string, node: SyntaxNode): string {
  const marker = ownListMark(node);
  if (!marker) {
    return "";
  }
  let contentFrom = marker.to;
  while (contentFrom < node.to) {
    const character = source[contentFrom];
    if (character !== " " && character !== "\t") {
      break;
    }
    contentFrom += 1;
  }
  return " ".repeat(Math.max(0, contentFrom - node.from));
}

/**
 * 从硬换行节点沿语法树祖先推导所属容器链的前缀组件（外层到内层）。
 * 只使用真实 Blockquote / ListItem 节点，Task 仍挂在其父 ListItem 下。
 */
export function containerComponentsForNode(source: string, node: SyntaxNode): readonly string[] {
  const containers: SyntaxNode[] = [];
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "Blockquote" || parent.name === "ListItem") {
      containers.push(parent);
    }
  }
  containers.reverse();
  return containers.map((container) =>
    container.name === "Blockquote"
      ? quoteContribution(source, container)
      : listContribution(source, container),
  );
}
