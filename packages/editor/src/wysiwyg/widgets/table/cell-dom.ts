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

/**
 * `<br>` 元素 → 原始标签写法（私有，不进 DOM 属性）。
 *
 * §6.1 例外（已登记）：弱键生命周期元数据。标签写法属于「这个 DOM 节点自己」的事实，
 * 必须随节点销毁一起消失（写进 dataset 会污染内容、也会被外部 DOM 复制带走）；owner 仍是
 * `TableGridWidget`，本模块只在把源码渲染成 DOM 时写入、读取时取回。重置条件：节点被回收；
 * 弱引用回收由引擎保证；不跨文档共享。
 */
const breakSourceByElement = new WeakMap<Element, string>();

/**
 * 为撑出末尾空行而补的填充 `<br>`（读取时跳过，不算换行）。
 *
 * §6.1 例外（已登记）：弱键生命周期元数据。填充节点与真实换行节点在 DOM 上完全同形，
 * 只能靠侧表区分；随节点回收自动消失，不产生跨文档泄漏。
 */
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
 * 浏览器在 contenteditable 里合成的块级元素（视觉行边界）。
 * 见 `readCellEditorContent` 的视觉行分隔规则。
 */
function isBlockElementTag(tag: string): boolean {
  return BLOCK_TAGS.has(tag);
}

/** 子树是否含有会产出内容的节点（非空文本、语义 `<br>` 或块元素）。 */
function subtreeHasEmittedContent(element: Element): boolean {
  for (const child of element.childNodes) {
    if (child.nodeType === NODE_TEXT) {
      if ((child.textContent ?? "").length > 0) {
        return true;
      }
      continue;
    }
    if (child.nodeType !== NODE_ELEMENT) {
      continue;
    }
    const el = child as HTMLElement;
    const tag = el.tagName?.toUpperCase?.() ?? "";
    if (tag === "BR") {
      if (!isLineBoxFiller(el)) {
        return true;
      }
      continue;
    }
    if (isBlockElementTag(tag) || subtreeHasEmittedContent(el)) {
      return true;
    }
  }
  return false;
}

/**
 * 空行盒占位判定：块级元素里唯一的内容是一个语义 `<br>`（其余只有空文本/行盒填充），
 * 且没有嵌套块级元素。浏览器用 `<div><br></div>` 表示一个空视觉行：这个 BR 只负责
 * 撑出行盒，不能算作真实换行。
 */
function isSinglePlaceholderBrBlock(block: Element): boolean {
  let semanticBrCount = 0;
  const visit = (node: Node): boolean => {
    if (node.nodeType === NODE_TEXT) {
      return (node.textContent ?? "").length === 0;
    }
    if (node.nodeType !== NODE_ELEMENT) {
      return true;
    }
    const el = node as HTMLElement;
    const tag = el.tagName?.toUpperCase?.() ?? "";
    if (tag === "BR") {
      if (isLineBoxFiller(el)) {
        return true;
      }
      semanticBrCount += 1;
      return semanticBrCount <= 1;
    }
    if (isBlockElementTag(tag)) {
      return false;
    }
    for (const child of el.childNodes) {
      if (!visit(child)) {
        return false;
      }
    }
    return true;
  };
  for (const child of block.childNodes) {
    if (!visit(child)) {
      return false;
    }
  }
  return semanticBrCount === 1;
}

interface WeightedAnchor {
  readonly node: Node;
  readonly offset: number;
  readonly priority: number;
}

interface CellDomFlow {
  readonly content: string;
  readonly visualLength: number;
  readonly textStart: Map<Node, number>;
  readonly boundaryVisual: Map<Node, readonly number[]>;
  readonly anchors: readonly (WeightedAnchor | undefined)[];
}

/**
 * 统一的 DOM → 视觉行遍历（`readCellEditorContent` 与全部选区坐标共用，避免语义漂移）。
 *
 * ## 视觉行分隔规则（明确、可单测）
 *
 * 1. 文本节点原样保留（含文本 LF、U+200B、竖线）；每个字符占 1 个视觉单位。
 * 2. 语义 `<br>` 是真实换行（1 个视觉单位），写回它自己的原始标签文本；行盒填充
 *    `<br>`（模块私有标记）不产生内容也不占视觉单位。
 * 3. 浏览器合成的块级元素（DIV/P/LI/TR）：
 *    - 块与相邻行内内容之间插入一行分隔；
 *    - 连续块之间各占一行（相邻块之间插入一行分隔）；
 *    - 文档开头/结尾没有额外空行分隔；
 *    - 块内部按同一规则递归（例如 `<div>甲<br>乙</div>` → `甲<br>乙`）。
 * 4. 空行盒：块子树没有其它内容、仅含一个用于占位的 `<br>`（`<div><br></div>`）时，
 *    该 BR **不**变成真实换行；块本身代表一个空视觉行，因此该块与相邻内容/块之间
 *    的分隔会自然形成真实空行（相邻占位块 → 多个空行）。
 * 5. 空块（无子节点/只剩空文本）同样代表一个空视觉行。
 * 6. 不解析 HTML、不注入 innerHTML；所有标签写法来自私有 WeakMap 或受控 `<br>`。
 */
function buildCellDomFlow(editor: HTMLElement, withMap: boolean): CellDomFlow {
  const parts: string[] = [];
  let visualPosition = 0;
  // 当前已输出文本末尾连续字面反斜杠数（换行会重置），用于给新换行补配对反斜杠。
  let trailingBackslashes = 0;
  const textStart = new Map<Node, number>();
  const boundaryVisual = new Map<Node, readonly number[]>();
  const anchors: (WeightedAnchor | undefined)[] = [];

  const setAnchor = (position: number, node: Node, offset: number, priority: number): void => {
    if (!withMap) {
      return;
    }
    const current = anchors[position];
    if (!current || priority > current.priority) {
      anchors[position] = { node, offset, priority };
    }
  };

  const appendTextNode = (node: Text, text: string): void => {
    const startPosition = visualPosition;
    if (withMap) {
      textStart.set(node, startPosition);
      for (let offset = 0; offset <= text.length; offset += 1) {
        setAnchor(startPosition + offset, node, offset, 2);
      }
    }
    parts.push(text);
    visualPosition += text.length;
    let trailingRun = 0;
    for (let index = text.length - 1; index >= 0 && text[index] === "\\"; index -= 1) {
      trailingRun += 1;
    }
    trailingBackslashes =
      trailingRun === text.length ? trailingBackslashes + trailingRun : trailingRun;
  };

  /**
   * 换行标签源码写法：配对反斜杠按**当前**尾部反斜杠奇偶重算 —— 奇数则补 1 个
   * （`\` + `<br>`，反斜杠凑成偶数对、`<` 不被转义），偶数则不补；存着的旧配对前缀
   * 先剥掉再算（用户又敲/删了一个反斜杠时不会多出一个转义）。
   * 该反斜杠只属于换行源码跨度，不进入 DOM 文本/视觉选区/普通复制。
   */
  const guardedBreakRaw = (raw: string): string => {
    const bare = raw.startsWith("\\") ? raw.slice(1) : raw;
    return trailingBackslashes % 2 === 1 ? `\\${bare}` : bare;
  };

  const appendNativeBreak = (element: Element, parent: Node, index: number): void => {
    const raw = guardedBreakRaw(breakSourceByElement.get(element) ?? LINE_BREAK_SOURCE);
    setAnchor(visualPosition, parent, index, 1);
    parts.push(raw);
    trailingBackslashes = 0;
    visualPosition += 1;
    setAnchor(visualPosition, parent, index + 1, 1);
  };

  const appendBlockSeparator = (container: Node, childIndex: number): void => {
    setAnchor(visualPosition, container, childIndex, 1);
    parts.push(guardedBreakRaw(LINE_BREAK_SOURCE));
    trailingBackslashes = 0;
    visualPosition += 1;
    setAnchor(visualPosition, container, childIndex, 1);
  };

  const recordSkippedElement = (element: Element): void => {
    if (!withMap) {
      return;
    }
    const bounds = Array.from({ length: element.childNodes.length + 1 }, () => visualPosition);
    boundaryVisual.set(element, bounds);
    for (const child of element.childNodes) {
      if (child.nodeType === NODE_TEXT) {
        textStart.set(child, visualPosition);
      } else if (child.nodeType === NODE_ELEMENT) {
        recordSkippedElement(child as Element);
      }
    }
  };

  const emitChildren = (container: Node): void => {
    const children = container.childNodes;
    const bounds = withMap
      ? Array.from({ length: children.length + 1 }, () => visualPosition)
      : null;
    if (bounds) {
      boundaryVisual.set(container, bounds);
    }
    let lastKind: "block" | "inline" | null = null;

    for (let index = 0; index < children.length; index += 1) {
      const child = children[index]!;
      if (bounds) {
        bounds[index] = visualPosition;
      }
      if (child.nodeType === NODE_TEXT) {
        const text = child.textContent ?? "";
        if (text.length === 0) {
          if (withMap) {
            textStart.set(child, visualPosition);
          }
          continue;
        }
        if (lastKind === "block") {
          appendBlockSeparator(container, index);
        }
        appendTextNode(child as Text, text);
        lastKind = "inline";
        continue;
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
        if (lastKind === "block") {
          appendBlockSeparator(container, index);
        }
        const parent = element.parentNode ?? container;
        const elementIndex = Array.prototype.indexOf.call(parent.childNodes, element);
        appendNativeBreak(element, parent, elementIndex);
        lastKind = "inline";
        continue;
      }
      if (isBlockElementTag(tag)) {
        if (lastKind !== null) {
          appendBlockSeparator(container, index);
        }
        emitBlock(element);
        lastKind = "block";
        continue;
      }
      // 行内元素：透明展开；没有任何可产出内容时整体忽略，避免制造幽灵行。
      if (!subtreeHasEmittedContent(element)) {
        recordSkippedElement(element);
        continue;
      }
      if (lastKind === "block") {
        appendBlockSeparator(container, index);
      }
      emitChildren(element);
      lastKind = "inline";
    }
    if (bounds) {
      bounds[children.length] = visualPosition;
    }
  };

  const emitBlock = (block: HTMLElement): void => {
    const bounds = withMap
      ? Array.from({ length: block.childNodes.length + 1 }, () => visualPosition)
      : null;
    if (bounds) {
      boundaryVisual.set(block, bounds);
    }
    if (isSinglePlaceholderBrBlock(block) || !subtreeHasEmittedContent(block)) {
      // 空行盒：占位 BR 不成为真实换行；块本身提供一个空视觉行（位置在当前分隔之后）。
      setAnchor(visualPosition, block, 0, 2);
      return;
    }
    emitChildren(block);
  };

  emitChildren(editor);
  if (withMap && anchors[0] === undefined) {
    anchors[0] = { node: editor, offset: 0, priority: 0 };
  }
  return {
    content: parts.join(""),
    visualLength: visualPosition,
    textStart,
    boundaryVisual,
    anchors,
  };
}

/**
 * 从编辑区读回单元格源码单元文本。
 *
 * 视觉行分隔规则见 `buildCellDomFlow`：块级 DIV/P 与相邻行内内容之间、连续块之间
 * 各产生一个 `<br>` 视觉行分隔；`<div><br></div>` 这类空行盒里的占位 BR 不产生
 * 额外换行；原生 `<br>`（保留原始写法）与文本 LF 不丢失、不重复；文本竖线、U+200B
 * 原样保留；不执行 HTML、不用 innerHTML。
 */
export function readCellEditorContent(editor: HTMLElement): string {
  return buildCellDomFlow(editor, false).content;
}

/** 编辑区当前内容的视觉长度（文本逐字符计 1，有效换行计 1，行盒填充/占位不计）。 */
export function cellVisualLength(editor: HTMLElement): number {
  return buildCellDomFlow(editor, false).visualLength;
}

/** 把 DOM 边界 (node, offset) 换算成视觉坐标（与读取同一套视觉行规则）。 */
function boundaryOffset(
  editor: HTMLElement,
  flow: CellDomFlow,
  node: Node,
  offset: number,
): number | null {
  if (node !== editor && !editor.contains(node)) {
    return null;
  }
  if (node.nodeType === NODE_TEXT) {
    const start = flow.textStart.get(node);
    if (start === undefined) {
      return null;
    }
    return start + Math.min(offset, (node.textContent ?? "").length);
  }
  if (node.nodeType === NODE_ELEMENT) {
    const bounds = flow.boundaryVisual.get(node);
    if (!bounds) {
      return null;
    }
    const clamped = Math.max(0, Math.min(offset, (node as Element).childNodes.length));
    return bounds[clamped] ?? null;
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
  const flow = buildCellDomFlow(editor, true);
  const anchor = boundaryOffset(editor, flow, anchorNode, anchorOffset);
  const head = boundaryOffset(editor, flow, focusNode, focusOffset);
  if (anchor === null || head === null) {
    return null;
  }
  return { anchor, head };
}

/** 内容末尾的 DOM 边界兜底（跳过行盒填充，优先落在最后一个真实节点之后）。 */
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

/** 按视觉坐标写入选区（anchor→head，保留方向；与读取共用视觉行规则）。 */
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
  const flow = buildCellDomFlow(editor, true);
  const total = flow.visualLength;
  const clamp = (value: number): number => Math.max(0, Math.min(total, Math.round(value)));
  const resolve = (target: number): { readonly node: Node; readonly offset: number } | null => {
    const clamped = clamp(target);
    const anchorEntry = flow.anchors[clamped];
    if (anchorEntry) {
      return { node: anchorEntry.node, offset: anchorEntry.offset };
    }
    if (clamped >= total) {
      return locateContentEnd(editor) ?? { node: editor, offset: editor.childNodes.length };
    }
    return null;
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
