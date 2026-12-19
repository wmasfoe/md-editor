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
 * ## 为什么需要自己的撤销栈
 *
 * 单元格是 `contenteditable`，浏览器的原生撤销历史在 Chromium / WebKit 上都不覆盖
 * 我们手动插入的节点（实测：Shift+Enter 后 Cmd+Z 不会撤回换行，反而把光标处的文字删掉），
 * 而文档级 CM6 历史只记录已提交的源码。因此这里维护一份**按单元格**的换行撤销栈：
 *
 * - 每次插入换行压入一条“换行元素 + 填充元素”记录；
 * - Cmd/Ctrl+Z 优先撤回最近一次未提交的换行，没有可撤回换行时返回 false，
 *   交回浏览器/CM6 原生撤销；
 * - Cmd/Ctrl+Shift+Z（及 Ctrl+Y）重做。
 *
 * 只覆盖本模块自己的操作，普通文字输入的历史完全不动。
 */
import { createLineBoxFiller, isLineBoxFiller } from "./cell-dom.ts";

const NODE_TEXT = 3;
const NODE_ELEMENT = 1;

/** 单次换行插入的可撤回记录。 */
interface BreakInsertion {
  readonly br: Element;
  readonly filler: Element | null;
}

const insertionHistoryByEditor = new WeakMap<HTMLElement, BreakInsertion[]>();
const redoHistoryByEditor = new WeakMap<HTMLElement, BreakInsertion[]>();

function removeNode(target: Node | null): void {
  if (target?.parentNode) {
    target.parentNode.removeChild(target);
  }
}

function historyFor(editor: HTMLElement): BreakInsertion[] {
  let history = insertionHistoryByEditor.get(editor);
  if (!history) {
    history = [];
    insertionHistoryByEditor.set(editor, history);
  }
  return history;
}

function redoFor(editor: HTMLElement): BreakInsertion[] {
  let redo = redoHistoryByEditor.get(editor);
  if (!redo) {
    redo = [];
    redoHistoryByEditor.set(editor, redo);
  }
  return redo;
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

  let filler: Element | null = null;
  if (atEnd) {
    // 末尾换行：补填充 <br> 撑出新行行盒（读取时被跳过）。
    filler = createLineBoxFiller(document);
    br.after(filler);
  }
  // 新行行首：语义 `<br>` 之后（光标位于填充 `<br>` 之前，键入落在新行）。
  writeCaretAfter(editor, br);

  redoFor(editor).length = 0;
  historyFor(editor).push({ br, filler });
  return true;
}

/** 撤回最近一次未提交的换行插入。 */
export function undoCellLineBreak(editor: HTMLElement): boolean {
  const history = historyFor(editor);
  const entry = history.pop();
  if (!entry) {
    return false;
  }
  removeNode(entry.filler);
  removeNode(entry.br);
  redoFor(editor).push(entry);
  const document = editor.ownerDocument;
  const selection = document.defaultView?.getSelection?.() ?? null;
  if (selection) {
    const caret = document.createRange();
    caret.selectNodeContents(editor);
    caret.collapse(false);
    selection.removeAllRanges();
    selection.addRange(caret);
  }
  return true;
}

/** 重做最近一次被撤回的换行插入。 */
export function redoCellLineBreak(editor: HTMLElement): boolean {
  const redo = redoFor(editor);
  const entry = redo.pop();
  if (!entry) {
    return false;
  }
  const document = editor.ownerDocument;
  const append = document.createRange();
  append.selectNodeContents(editor);
  append.collapse(false);
  // 若内容已有末尾填充 `<br>`，复用它的位置插入语义 `<br>` 与新的填充。
  const last = editor.lastChild;
  if (last && isLineBoxFiller(last)) {
    removeNode(last);
  }
  const br = document.createElement("br");
  append.insertNode(br);
  const filler = createLineBoxFiller(document);
  br.after(filler);
  writeCaretAfter(editor, br);

  // 记录本次重做，后续撤销仍能撤回它。
  historyFor(editor).push({ br, filler });
  void entry;
  return true;
}
