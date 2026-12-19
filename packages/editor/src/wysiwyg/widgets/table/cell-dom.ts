/**
 * @file cell-dom.ts
 * @description 单元格编辑区（contenteditable）与“视觉行”之间的 DOM 读写。
 *
 * ## 为什么单元格 DOM 用视觉行而不是原始源码
 *
 * 表格单元格里表达换行的唯一合法写法是行内换行标签（`<br>`）。若直接把源码
 * `甲<br>乙` 塞进 contenteditable，用户会看到标签文本；若塞入真实 `\n`，
 * 保存时又要再解析一遍，两种方向容易漂移。
 *
 * 这里的契约是：**DOM 里只有文本节点与 `<br>` 元素**。
 *
 * - 写入：`甲<br />乙` → 文本 `甲`、`<br>`、文本 `乙`；
 * - 读取：文本 + `<br>` 重新拼回源码，**每个既有 `<br>` 还原它自己的原始写法**。
 *
 * ## 原始写法放在哪里
 *
 * 不能写进 DOM 属性：那会把用户内容里的属性带进渲染树，也会让“未改动的标签”
 * 在保存后变成另一种写法。改用模块私有 `WeakMap<br 元素, 原始标签文本>` 保存，
 * 元素销毁即被回收；读取时命中就还原原文，未命中（用户新插入的换行）才写 `<br>`。
 *
 * ## 末尾空行的行盒填充
 *
 * 浏览器不会为空行生成行盒：`甲<br>` 只渲染一行（实测 Chromium 149 / WebKit 26.5）。
 * 因此内容以换行结尾时，在末尾补一个**私有标记的填充 `<br>`**撑出新行的行盒：
 * `甲<br><br>` 渲染两行。读取时跳过填充 `<br>`（元素身份用私有 `WeakSet` 追踪）。
 *
 * 为什么不用零宽空格文本占位：浏览器会把空文本锚点与占位节点合并/复用，内容变成
 * `乙` + U+200B，按节点整体跳过会丢用户文字，按字符全局清理又会误删用户内容里本来
 * 就有的真实 U+200B（实测缺陷）。`<br>` 元素不会被合并进文本，身份稳定。
 */
import { findLineBreakSegments, LINE_BREAK_SOURCE } from "./line-break-tags.ts";

const NODE_TEXT = 3;
const NODE_ELEMENT = 1;

/** 浏览器在 contenteditable 里合成的块级元素（视觉行边界）。 */
const BLOCK_TAGS = new Set(["DIV", "P", "LI", "TR"]);

/** `<br>` 元素的原始标签写法（私有，不进 DOM 属性）。 */
const breakSourceByElement = new WeakMap<Element, string>();

/** 为撑出末尾空行而补的填充 `<br>`（读取时跳过，不算换行）。 */
const fillerBreaks = new WeakSet<Element>();

/** 创建一个填充 `<br>`（只撑行盒，不表达换行）。 */
export function createLineBoxFiller(document: Document): HTMLBRElement {
  const filler = document.createElement("br");
  fillerBreaks.add(filler);
  return filler;
}

/** 是否为填充 `<br>`。 */
export function isLineBoxFiller(node: Node): boolean {
  return node.nodeType === NODE_ELEMENT && fillerBreaks.has(node as Element);
}

/**
 * 把单元格展示文本写进编辑区：有效换行标签转成真实 `<br>` 元素，其余保留文本。
 *
 * 不做 HTML 解析（不用 innerHTML），因此用户内容里的尖括号永远不会被当作标签执行；
 * 每个 `<br>` 的原始写法记进私有 WeakMap，读取时原样还原。
 */
export function setCellEditorContent(editor: HTMLElement, text: string): void {
  const document = editor.ownerDocument;
  const nodes: Node[] = [];
  let pending = "";
  const flushText = () => {
    if (pending) {
      nodes.push(document.createTextNode(pending));
      pending = "";
    }
  };
  for (const segment of findLineBreakSegments(text)) {
    if (segment.kind === "break") {
      flushText();
      const br = document.createElement("br");
      breakSourceByElement.set(br, segment.raw);
      nodes.push(br);
      continue;
    }
    pending += segment.text;
  }
  flushText();
  if (nodes.length === 0) {
    nodes.push(document.createTextNode(""));
  }
  // 末尾换行：浏览器不为空行生成行盒，追加填充 <br> 撑出该行。
  const last = nodes[nodes.length - 1];
  if (last && last.nodeType === NODE_ELEMENT && (last as Element).tagName === "BR") {
    nodes.push(createLineBoxFiller(document));
  }
  editor.replaceChildren(...nodes);
}

/**
 * 从编辑区读回单元格源码单元文本。
 *
 * - 文本节点按原样拼接（行内代码、转义与用户内容里的 U+200B 都保留）；
 * - 既有 `<br>` 还原它自己的原始写法；用户新插入的 `<br>` 写 `<br>`；
 * - 填充 `<br>` 跳过（不产生换行）；
 * - 浏览器合成的块级元素视为视觉行边界（每个块 = 一行）；
 * - 行内元素（`<span>` 等浏览器格式化残留）只取其文本内容。
 */
export function readCellEditorContent(editor: HTMLElement): string {
  const lines: string[] = [];
  let current = "";

  const visit = (node: Node): void => {
    if (node.nodeType === NODE_TEXT) {
      current += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== NODE_ELEMENT) {
      return;
    }
    const element = node as HTMLElement;
    const tag = element.tagName?.toUpperCase?.() ?? "";
    if (tag === "BR") {
      if (fillerBreaks.has(element)) {
        return;
      }
      lines.push(current);
      current = breakSourceByElement.get(element) ?? LINE_BREAK_SOURCE;
      return;
    }
    if (BLOCK_TAGS.has(tag)) {
      if (current) {
        lines.push(current);
        current = "";
      }
      for (const child of element.childNodes) {
        visit(child);
      }
      if (current) {
        lines.push(current);
        current = "";
      }
      return;
    }
    for (const child of element.childNodes) {
      visit(child);
    }
  };

  for (const child of editor.childNodes) {
    visit(child);
  }
  lines.push(current);
  return lines.join("");
}

/**
 * 视觉坐标：文本节点每字符计 1，语义 `<br>` 计 1（换行），填充 `<br>` 计 0。
 * 该坐标与 `findLineBreakSegments` 的展示文本一一对应（每个有效换行 = 1 个字符），
 * 是撤销历史保存光标/选区位置的稳定表示（不依赖会被替换的 DOM 节点引用）。
 */
function visualLengthOfNode(node: Node): number {
  if (node.nodeType === NODE_TEXT) {
    return (node.textContent ?? "").length;
  }
  if (node.nodeType !== NODE_ELEMENT) {
    return 0;
  }
  const element = node as HTMLElement;
  const tag = element.tagName?.toUpperCase?.() ?? "";
  if (tag === "BR") {
    return isLineBoxFiller(element) ? 0 : 1;
  }
  let total = 0;
  for (const child of element.childNodes) {
    total += visualLengthOfNode(child);
  }
  return total;
}

/** 编辑区当前内容的视觉长度。 */
export function cellVisualLength(editor: HTMLElement): number {
  return visualLengthOfNode(editor);
}

/** `node` 之前的全部视觉长度（沿父链累加前置兄弟）。 */
function visualOffsetBefore(editor: HTMLElement, node: Node): number {
  let offset = 0;
  let current: Node | null = node;
  while (current && current !== editor) {
    const parent: Node | null = current.parentNode;
    if (!parent) {
      return offset;
    }
    for (const sibling of parent.childNodes) {
      if (sibling === current) {
        break;
      }
      offset += visualLengthOfNode(sibling);
    }
    current = parent;
  }
  return offset;
}

/** 把 DOM 边界 (node, offset) 换算成视觉坐标。 */
function boundaryOffset(editor: HTMLElement, node: Node, offset: number): number | null {
  if (node !== editor && !editor.contains(node)) {
    return null;
  }
  let position = visualOffsetBefore(editor, node);
  if (node.nodeType === NODE_TEXT) {
    return position + Math.min(offset, (node.textContent ?? "").length);
  }
  if (node.nodeType === NODE_ELEMENT) {
    const limit = Math.min(offset, node.childNodes.length);
    for (let index = 0; index < limit; index += 1) {
      const child = node.childNodes[index];
      if (child) {
        position += visualLengthOfNode(child);
      }
    }
    return position;
  }
  return null;
}

/** 读取编辑区当前选区的视觉坐标（保持 anchor/head 方向）。 */
export function readCellVisualSelection(
  editor: HTMLElement,
): { readonly anchor: number; readonly head: number } | null {
  const selection = editor.ownerDocument.defaultView?.getSelection?.() ?? null;
  if (
    !selection ||
    typeof selection.getRangeAt !== "function" ||
    (selection.rangeCount ?? 0) === 0
  ) {
    return null;
  }
  let range: Range;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }
  if (!range) {
    return null;
  }
  const anchorNode = selection.anchorNode ?? range.startContainer;
  const anchorOffset =
    selection.anchorNode === null || selection.anchorNode === undefined
      ? range.startOffset
      : selection.anchorOffset;
  const focusNode = selection.focusNode ?? range.endContainer;
  const focusOffset =
    selection.focusNode === null || selection.focusNode === undefined
      ? range.endOffset
      : selection.focusOffset;
  if (!anchorNode || !focusNode) {
    return null;
  }
  const anchor = boundaryOffset(editor, anchorNode, anchorOffset);
  const head = boundaryOffset(editor, focusNode, focusOffset);
  if (anchor === null || head === null) {
    return null;
  }
  return { anchor, head };
}

/** 在节点内按视觉坐标定位 DOM 边界。 */
function locateVisualOffset(
  node: Node,
  target: number,
  state: { position: number },
): { readonly node: Node; readonly offset: number } | null {
  if (node.nodeType === NODE_TEXT) {
    const length = (node.textContent ?? "").length;
    if (target >= state.position && target <= state.position + length) {
      return { node, offset: target - state.position };
    }
    state.position += length;
    return null;
  }
  if (node.nodeType !== NODE_ELEMENT) {
    return null;
  }
  const element = node as HTMLElement;
  const tag = element.tagName?.toUpperCase?.() ?? "";
  if (tag === "BR") {
    if (isLineBoxFiller(element)) {
      return null;
    }
    if (target === state.position) {
      const parent = element.parentNode;
      if (!parent) {
        return null;
      }
      const index = Array.prototype.indexOf.call(parent.childNodes, element);
      return { node: parent, offset: index };
    }
    state.position += 1;
    return null;
  }
  for (const child of element.childNodes) {
    const found = locateVisualOffset(child, target, state);
    if (found) {
      return found;
    }
  }
  return null;
}

/** 内容末尾的 DOM 边界（跳过填充 `<br>`，优先落在最后一个真实节点之后）。 */
function locateContentEnd(node: Node): { readonly node: Node; readonly offset: number } | null {
  for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
    const child = node.childNodes[index];
    if (!child) {
      continue;
    }
    if (child.nodeType === NODE_TEXT) {
      return { node: child, offset: (child.textContent ?? "").length };
    }
    if (child.nodeType !== NODE_ELEMENT) {
      continue;
    }
    const element = child as HTMLElement;
    const tag = element.tagName?.toUpperCase?.() ?? "";
    if (tag === "BR") {
      if (isLineBoxFiller(element)) {
        continue;
      }
      const parent = element.parentNode;
      if (parent) {
        return {
          node: parent,
          offset: Array.prototype.indexOf.call(parent.childNodes, element) + 1,
        };
      }
      continue;
    }
    const nested = locateContentEnd(element);
    if (nested) {
      return nested;
    }
  }
  return null;
}

/** 按视觉坐标写入选区（anchor→head，保留方向）。 */
export function writeCellVisualSelection(
  editor: HTMLElement,
  anchor: number,
  head: number,
): boolean {
  const document = editor.ownerDocument;
  const selection = document.defaultView?.getSelection?.() ?? null;
  if (!selection) {
    return false;
  }
  const total = cellVisualLength(editor);
  const clamp = (value: number): number => Math.max(0, Math.min(total, Math.round(value)));
  const resolve = (target: number): { readonly node: Node; readonly offset: number } | null => {
    const clamped = clamp(target);
    if (clamped >= total) {
      return locateContentEnd(editor) ?? { node: editor, offset: editor.childNodes.length };
    }
    return locateVisualOffset(editor, clamped, { position: 0 });
  };
  const anchorPosition = resolve(anchor);
  const headPosition = resolve(head);
  if (!anchorPosition || !headPosition) {
    return false;
  }
  try {
    selection.removeAllRanges();
    const baseAndExtent = selection as Selection & {
      setBaseAndExtent?: (aNode: Node, aOffset: number, fNode: Node, fOffset: number) => void;
    };
    if (typeof baseAndExtent.setBaseAndExtent === "function") {
      baseAndExtent.setBaseAndExtent(
        anchorPosition.node,
        anchorPosition.offset,
        headPosition.node,
        headPosition.offset,
      );
      return true;
    }
    const range = document.createRange();
    range.setStart(anchorPosition.node, anchorPosition.offset);
    range.collapse(true);
    selection.addRange(range);
    if (
      (anchor !== head || anchorPosition.node !== headPosition.node) &&
      typeof selection.extend === "function"
    ) {
      selection.extend(headPosition.node, headPosition.offset);
    }
    return true;
  } catch {
    return false;
  }
}
