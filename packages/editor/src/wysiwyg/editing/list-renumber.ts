/**
 * @file list-renumber.ts
 * @description 有序列表同级编号顺延（含跨标记宽度的子块缩进平移）。
 *
 * 编号跨过 `9.` → `10.` 时 item 的内容起始列右移一列；该 item 的显式续行与子块必须一起
 * 平移，否则子列表/引用会掉出 item。无法无损平移（字面块）时返回 null：调用方保留原
 * marker，绝不脱层或重排无关行。
 */

import type { EditorState, ChangeSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { quotePrefixForNode } from "./block-prefix.ts";

/**
 * 有序列表：仅当原编号严格连续时把后续同级编号 +1（与上游 `renumberList` 同语义）。
 *
 * 编号跨过标记宽度（`9.` → `10.`）时，item 的内容起始列会右移一列；该 item 的显式续行
 * 与子块必须一起右移，否则子列表/引用会掉出 item（变成顶层块）。这里按语法树范围整体
 * 平移这些行；遇到字面块（围栏/缩进代码、HTML）无法无损平移时**放弃本次重编号**
 * （保留原 marker），由调用方报告，不脱层、不重排无关行。
 */
export function renumberFollowingSiblings(
  state: EditorState,
  itemNode: SyntaxNode,
): readonly ChangeSpec[] | null {
  const changes: ChangeSpec[] = [];
  let previous = -1;
  for (let node: SyntaxNode | null = itemNode; node; node = node.nextSibling) {
    if (node.name !== "ListItem" || node.parent?.name !== "OrderedList") {
      continue;
    }
    const match = /^([ \t]*)(\d{1,9})(?=[.)])/u.exec(
      state.sliceDoc(node.from, Math.min(state.doc.length, node.from + 12)),
    );
    if (!match) {
      continue;
    }
    const number = Number(match[2]);
    if (previous >= 0) {
      if (number !== previous + 1) {
        return changes;
      }
      const newNumber = previous + 2;
      const delta = String(newNumber).length - match[2].length;
      if (delta !== 0) {
        const shifted = shiftItemContinuationLines(state, node, delta);
        if (!shifted) {
          // 无法无损平移（字面块）：保留已有 marker，避免子块脱层。
          return null;
        }
        changes.push(...shifted);
      }
      changes.push({
        from: node.from + match[1].length,
        to: node.from + match[0].length,
        insert: String(newNumber),
      });
    }
    previous = number;
  }
  return changes;
}

/** 子块里是否含无法按整行平移保住语义的字面内容（围栏/缩进代码、HTML 块）。 */
function containsLiteralBlock(node: SyntaxNode): boolean {
  if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "HTMLBlock") {
    return true;
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (containsLiteralBlock(child)) {
      return true;
    }
  }
  return false;
}

/** 行首空白的视觉宽度（tab 展开到 4 列栅格）。 */
function leadingColumnWidth(leading: string): number {
  let width = 0;
  for (const character of leading) {
    width += character === "\t" ? 4 - (width % 4) : 1;
  }
  return width;
}

/**
 * 把 item 标记行之后的全部内容行整体平移 `delta` 列（保持子块归属）。
 *
 * 返回 null 表示无法无损平移。空白行跳过（避免制造行尾空格）；含 tab 的行按视觉列
 * 重写成等宽空格，保证嵌套列严格对齐。
 */
function shiftItemContinuationLines(
  state: EditorState,
  itemNode: SyntaxNode,
  delta: number,
): readonly ChangeSpec[] | null {
  if (containsLiteralBlock(itemNode)) {
    return null;
  }
  const markerLine = state.doc.lineAt(itemNode.from);
  const lastLine = state.doc.lineAt(Math.max(itemNode.from, itemNode.to - 1));
  // 混合 quote/list：引用前缀（`> ` / `> > `）不能被推到行首之前；平移只作用于
  // 引用前缀之后、属于该 item 的那部分缩进。
  const quotePrefix = quotePrefixForNode(state, itemNode);
  const changes: ChangeSpec[] = [];
  for (let number = markerLine.number + 1; number <= lastLine.number; number += 1) {
    const line = state.doc.line(number);
    if (line.text.trim().length === 0) {
      continue;
    }
    const prefixLength =
      quotePrefix.length > 0 && line.text.startsWith(quotePrefix) ? quotePrefix.length : 0;
    const leading = /^[ \t]*/u.exec(line.text.slice(prefixLength))?.[0] ?? "";
    const target = leadingColumnWidth(leading) + delta;
    if (target < 0) {
      return null;
    }
    const replacement = " ".repeat(target);
    if (replacement !== leading) {
      changes.push({
        from: line.from + prefixLength,
        to: line.from + prefixLength + leading.length,
        insert: replacement,
      });
    }
  }
  return changes;
}
