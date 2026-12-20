/**
 * @file line-break-widget.ts
 * @description 硬换行投影的受控 DOM 挂件与坐标计算（独立于节点扫描与区间规划）。
 *
 * 挂件外层统一 `display: contents` 避免参与 `posAtCoords` 命中；坐标按断行前/后
 * 与下一物理行行盒计算，确保行中/行尾/独占行 `<br>` 与硬换行标记的光标落行一致。
 */

import { WidgetType, type EditorView } from "@codemirror/view";

interface SimpleRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface TextRowMetrics {
  /** 文本盒顶部相对所在 `.cm-line` 顶部的偏移 */
  readonly offset: number;
  /** 文本盒高度 */
  readonly height: number;
}

/**
 * 受控的换行挂件：DOM 里只有一个 `<br>`，不携带任何用户属性。
 *
 * 外层用 `display: contents` 去掉自身的盒子：这样
 * - `getClientRects()` 为空，`posAtCoords` 不会把行尾空白区的点击吸附到挂件右侧（行尾）；
 * - 光标坐标由 `coordsAt` 按“断行前/后”给出，避免 `.cm-cursor` 停在上一行。
 */
export class HardBreakWidget extends WidgetType {
  constructor(readonly trailing = false) {
    super();
  }

  override eq(other: HardBreakWidget): boolean {
    return other.trailing === this.trailing;
  }

  override get lineBreaks(): number {
    return 1;
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-hard-break";
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.appendChild(document.createElement("br"));
    if (this.trailing) {
      // 文末没有后文时，`<br>` 自己不撑出第二行（浏览器行尾 br 不占高）；
      // 补一个零宽空格让第二行的行盒存在，光标才能落在真实的新行上。
      const anchor = document.createElement("span");
      anchor.setAttribute("aria-hidden", "true");
      anchor.textContent = "\u200b";
      wrapper.appendChild(anchor);
    }
    return wrapper;
  }

  override coordsAt(dom: HTMLElement, pos: number, _side: number) {
    const marker = dom.firstElementChild;
    const rect = (marker ?? dom).getBoundingClientRect();
    if (pos <= 0) {
      return { left: rect.right, right: rect.right, top: rect.top, bottom: rect.bottom };
    }
    const lineElement = dom.closest(".cm-line");
    const lineHeight = lineHeightOf(dom);
    const top = rect.top + lineHeight;
    const next = nextVisibleRectInLine(dom);
    const left = next?.left ?? lineElement?.getBoundingClientRect().left ?? rect.left;
    return { left, right: left, top, bottom: top + rect.height };
  }
}

/**
 * 仅隐藏标记时使用的挂件（硬换行标记 / 行首行尾 `<br>`）。
 * 同样 `display: contents` 避免参与 `posAtCoords` 命中；坐标按标记是否存在视觉断行给出。
 */
export class HiddenBreakMarkerWidget extends WidgetType {
  constructor(readonly after: "stay" | "next-row" = "stay") {
    super();
  }

  override eq(other: HiddenBreakMarkerWidget): boolean {
    return other.after === this.after;
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = view.dom.ownerDocument.createElement("span");
    wrapper.className = "cm-md-hard-break-hidden";
    wrapper.setAttribute("aria-hidden", "true");
    return wrapper;
  }

  override coordsAt(dom: HTMLElement, pos: number, _side: number): SimpleRect | null {
    const line = dom.closest(".cm-line");
    if (!line) {
      return null;
    }
    if (pos <= 0) {
      return beforeMarkerRect(dom, line);
    }
    if (this.after === "next-row") {
      return nextRowRect(dom, line);
    }
    const next = nextVisibleRectInLine(dom);
    if (next) {
      return { left: next.left, right: next.left, top: next.top, bottom: next.bottom };
    }
    const prev = previousVisibleRect(dom);
    if (prev) {
      return { left: prev.right, right: prev.right, top: prev.top, bottom: prev.bottom };
    }
    return lineRowRect(dom, line);
  }
}

function lineHeightOf(dom: HTMLElement): number {
  const line = dom.closest(".cm-line");
  if (line) {
    const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight);
    if (Number.isFinite(lineHeight) && lineHeight > 0) {
      return lineHeight;
    }
  }
  return dom.firstElementChild?.getBoundingClientRect().height || 0;
}

/** 收集节点在布局中的可见矩形（跳过零宽挂件缓冲 img，递归 display:contents 子节点）。 */
function visibleRectsOf(node: Node): readonly DOMRect[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text;
    if (text.data.length === 0) {
      return [];
    }
    const range = text.ownerDocument.createRange();
    range.selectNodeContents(text);
    return Array.from(range.getClientRects()).filter((rect) => rect.height > 0);
  }
  if (!(node instanceof HTMLElement)) {
    return [];
  }
  if (node.classList.contains("cm-widgetBuffer")) {
    return [];
  }
  const own = Array.from(node.getClientRects()).filter((rect) => rect.height > 0);
  if (own.length > 0) {
    return own;
  }
  const out: DOMRect[] = [];
  for (const child of node.childNodes) {
    out.push(...visibleRectsOf(child));
  }
  return out;
}

function lineContentRects(line: Element): readonly DOMRect[] {
  const out: DOMRect[] = [];
  for (const child of line.childNodes) {
    out.push(...visibleRectsOf(child));
  }
  return out;
}

function previousVisibleRect(dom: HTMLElement): DOMRect | null {
  for (let sibling = dom.previousSibling; sibling; sibling = sibling.previousSibling) {
    const rects = visibleRectsOf(sibling);
    const last = rects[rects.length - 1];
    if (last) {
      return last;
    }
  }
  return null;
}

function nextVisibleRectInLine(dom: HTMLElement): DOMRect | null {
  for (let sibling = dom.nextSibling; sibling; sibling = sibling.nextSibling) {
    const rect = visibleRectsOf(sibling)[0];
    if (rect) {
      return rect;
    }
  }
  return null;
}

function nextLineElement(line: Element): Element | null {
  for (let sibling = line.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
    if (sibling.classList.contains("cm-line")) {
      return sibling;
    }
  }
  return null;
}

/** 取某个 `.cm-line` 第一段可见内容矩形（空行里是 CM 自带的 `<br>`）。 */
function firstContentRect(line: Element): DOMRect | null {
  return lineContentRects(line)[0] ?? null;
}

/** 采样编辑器里正常文本行的高度与顶部偏移，供没有可见内容的行推算行盒。 */
function sampleTextMetrics(dom: HTMLElement, line: Element): TextRowMetrics {
  const lineHeight = lineHeightOf(dom);
  const content = line.closest(".cm-content");
  if (content) {
    for (const candidate of content.querySelectorAll(".cm-line")) {
      const rect = firstContentRect(candidate);
      if (!rect) {
        continue;
      }
      const lineRect = candidate.getBoundingClientRect();
      return { offset: rect.top - lineRect.top, height: rect.height };
    }
  }
  return { offset: 0, height: lineHeight };
}

function lineRowRect(dom: HTMLElement, line: Element): SimpleRect {
  const lineRect = line.getBoundingClientRect();
  const metrics = sampleTextMetrics(dom, line);
  const top = lineRect.top + metrics.offset;
  return { left: lineRect.left, right: lineRect.left, top, bottom: top + metrics.height };
}

function beforeMarkerRect(dom: HTMLElement, line: Element): SimpleRect {
  const prev = previousVisibleRect(dom);
  if (prev) {
    return { left: prev.right, right: prev.right, top: prev.top, bottom: prev.bottom };
  }
  const next = nextVisibleRectInLine(dom);
  if (next) {
    return { left: next.left, right: next.left, top: next.top, bottom: next.bottom };
  }
  return lineRowRect(dom, line);
}

function nextRowRect(dom: HTMLElement, line: Element): SimpleRect {
  const metrics = sampleTextMetrics(dom, line);
  const nextLine = nextLineElement(line);
  if (nextLine) {
    // 用下一物理行的行盒顶部 + 正常文本偏移，而不是下一行内部（段落分隔行被压成 0.2 高）
    // 的内容矩形，避免硬换行后的光标取到被压缩分隔行的位置。
    const nextRect = nextLine.getBoundingClientRect();
    const top = nextRect.top + metrics.offset;
    return { left: nextRect.left, right: nextRect.left, top, bottom: top + metrics.height };
  }
  const lineRect = line.getBoundingClientRect();
  const lineHeight = lineHeightOf(dom);
  const top = lineRect.top + lineHeight + metrics.offset;
  return { left: lineRect.left, right: lineRect.left, top, bottom: top + metrics.height };
}
