/**
 * @file cell-line-break.ts
 * @description 单元格内 Shift+Enter 的“插入视觉换行”操作（DOM 级）。
 *
 * ## 语义
 *
 * - 单元格内换行只发生在**同一个单元格**里：光标落到新的一行，表格行数与列数不变；
 * - 换行在 DOM 里是 `<br>` 元素（保存时写成 `<br>`，表格源码仍是一条物理行）；
 * - 末尾换行额外补一个受控填充 `<br>` 撑出新行行盒（见 `cell-dom.ts`）；
 * - 光标位置由 DOM Range 精确设置到新行行首，浏览器随后键入的字符落在新行。
 *
 * ## 撤销由谁负责
 *
 * 换行插入、文字输入、退格/删除、替换都进入 `cell-history.ts` 的**单一**按单元格
 * 逻辑历史（以逻辑内容 + 光标/选区为准）。本模块只做 DOM 插入，不持有任何撤销栈，
 * 避免出现“换行历史”和“文字历史”两套并行顺序。
 */
import { createLineBoxFiller, isLineBoxFiller } from "./cell-dom.ts";

const NODE_TEXT = 3;
const NODE_ELEMENT = 1;

function removeNode(target: Node | null): void {
  if (target?.parentNode) {
    target.parentNode.removeChild(target);
  }
}

/** 光标在编辑区内的位置：容器节点 + 偏移。 */
interface CaretPoint {
  readonly node: Node;
  readonly offset: number;
}

function readCaretPoint(editor: HTMLElement): CaretPoint | null {
  const document = editor.ownerDocument;
  const selection = document.defaultView?.getSelection?.() ?? null;
  if (!selection || selection.rangeCount === 0) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer)) {
    return null;
  }
  return { node: range.startContainer, offset: range.startOffset };
}

function writeCaretAfter(editor: HTMLElement, node: Node): boolean {
  const document = editor.ownerDocument;
  const selection = document.defaultView?.getSelection?.() ?? null;
  if (!selection) {
    return false;
  }
  const range = document.createRange();
  try {
    range.setStartAfter(node);
  } catch {
    return false;
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/** 光标之后是否已无内容（忽略填充 `<br>`）。 */
function isCaretAtContentEnd(editor: HTMLElement, point: CaretPoint): boolean {
  if (point.node === editor) {
    for (let index = point.offset; index < editor.childNodes.length; index += 1) {
      const child = editor.childNodes[index];
      if (!child) continue;
      if (isLineBoxFiller(child)) continue;
      if (child.nodeType === NODE_ELEMENT) {
        return false;
      }
      if ((child.textContent ?? "").length > 0) {
        return false;
      }
    }
    return true;
  }
  if (point.node.nodeType !== NODE_TEXT) {
    return false;
  }
  if ((point.node.textContent ?? "").slice(point.offset).length > 0) {
    return false;
  }
  let sibling: Node | null = point.node.nextSibling;
  while (sibling) {
    if (isLineBoxFiller(sibling)) {
      sibling = sibling.nextSibling;
      continue;
    }
    if (sibling.nodeType === NODE_ELEMENT) {
      return false;
    }
    if ((sibling.textContent ?? "").length > 0) {
      return false;
    }
    sibling = sibling.nextSibling;
  }
  return true;
}

/**
 * 在光标处插入一个视觉换行，并把光标放到新行行首。
 *
 * @returns 是否成功插入（false 时调用方应放行浏览器默认行为）
 */
export function insertCellLineBreak(editor: HTMLElement): boolean {
  const document = editor.ownerDocument;
  const selection = document.defaultView?.getSelection?.() ?? null;
  if (!selection || selection.rangeCount === 0) {
    return false;
  }
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer)) {
    return false;
  }
  if (!range.collapsed) {
    range.deleteContents();
  }
  // 清掉旧的末尾填充 <br>：它们只撑行盒，不是内容；连续 Shift+Enter 若各自追加
  // 会累积成多余空行（实测 2 次末尾换行变 4 行）。
  for (const filler of editor.querySelectorAll("br")) {
    if (isLineBoxFiller(filler)) {
      removeNode(filler);
    }
  }
  const start = readCaretPoint(editor);
  if (!start) {
    return false;
  }
  const atEnd = isCaretAtContentEnd(editor, start);

  const br = document.createElement("br");
  const insertRange = document.createRange();
  insertRange.setStart(start.node, start.offset);
  insertRange.collapse(true);
  insertRange.insertNode(br);

  if (atEnd) {
    // 末尾换行：补填充 <br> 撑出新行行盒（读取时被跳过）。
    const filler = createLineBoxFiller(document);
    br.after(filler);
  }
  // 新行行首：语义 `<br>` 之后（光标位于填充 `<br>` 之前，键入落在新行）。
  writeCaretAfter(editor, br);
  return true;
}
