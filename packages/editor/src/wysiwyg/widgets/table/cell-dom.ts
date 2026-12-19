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
