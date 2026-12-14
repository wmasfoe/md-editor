/**
 * @file inline-content.ts
 * @description GFM 表格单元格的行内内容渲染：`<br>` 换行片段切分 + 非激活态行内 Markdown 格式 DOM。
 *
 * 为什么单独成文件：
 * 1. 表格单元格在 GFM 里只有**一条物理行**，`<br>` 是唯一合法的单元格内换行（见 `<br>` 识别规则）；
 * 2. 非激活态要显示粗体 / 斜体 / 删除线 / 行内代码 / 普通链接等行内格式，激活编辑时切回精确源码。
 *    两条路径共用同一个 Lezer 解析器（与正文同一套 M1 扩展，含 CJK 友好强调判定），不手写正则。
 *
 * 安全约束：所有文本一律走 `createTextNode`，不拼接 HTML 字符串；链接 URL 必须通过
 * `isSafeLinkTarget` 协议白名单（javascript: / data: / vbscript: 等 fail-closed，只留标签文本）。
 * 未识别的行内节点按**源码字面**输出（fail-closed），绝不把不可信字符串交给浏览器解析。
 */
import { parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { M1_MARKDOWN_EXTENSIONS } from "../../../markdown/extensions.ts";
import { isSafeLinkTarget } from "../../view/link-interaction.ts";

/**
 * 解析时给正文加一个无语义前缀 `x `，让单元格内容走「行内」解析路径；节点偏移减去前缀长度
 * 即映射回单元格原始位置（与 `splitCellSource` 共用同一解析器实例）。
 */
const CELL_INLINE_PREFIX = "x ";
/** 单元格内唯一合法的换行标记：无属性的 `<br>` / `<br/>` / `<br />`（大小写不敏感）。 */
const CELL_BREAK_TAG = /^<br\s*\/?>$/iu;
/** 可能含行内 Markdown 语法时的快速跳过判据（绝大多数单元格是纯文本）。 */
const CELL_INLINE_HINT = /[*_~`[<\\!]/u;
/** 行内格式化节点里需要隐藏的源码定界符节点。 */
const CELL_INLINE_MARKERS: ReadonlySet<string> = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "LinkMark",
]);
const cellSourceParser = parser.configure(M1_MARKDOWN_EXTENSIONS);

/**
 * `data-md-cell-line-break`：本模块写入的真实换行节点。
 * 没有该属性（浏览器 filler `<br>` / 富文本粘贴带入的 `<br>`）不按换行回写，
 * 与基线「换行压成空格」的提交语义保持一致。
 */
export const CELL_LINE_BREAK_ATTRIBUTE = "data-md-cell-line-break";
/** 真实换行在源码里的原始拼写（`<br />` / `<BR>` …）：只改相邻文字时不得改写旧字节。 */
export const CELL_LINE_BREAK_SOURCE_ATTRIBUTE = "data-md-cell-line-break-source";

export type CellSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "break"; readonly source: string };

/** 把单元格源码切成「字面文本 / 内联换行」片段（真换行按解析出的 HTMLTag 判定）。 */
export function splitCellSource(text: string): readonly CellSegment[] {
  // 绝大多数单元格没有 `<`：连解析都不启动（渲染 300 篇文档时这是热路径）。
  if (!text.includes("<")) {
    return [{ kind: "text", value: text }];
  }
  const breaks: { readonly from: number; readonly to: number; readonly source: string }[] = [];
  const tree = cellSourceParser.parse(CELL_INLINE_PREFIX + text);
  tree.iterate({
    enter(node) {
      if (node.name !== "HTMLTag") {
        return;
      }
      const from = node.from - CELL_INLINE_PREFIX.length;
      const to = node.to - CELL_INLINE_PREFIX.length;
      if (from < 0 || to > text.length) {
        return;
      }
      const source = text.slice(from, to);
      if (CELL_BREAK_TAG.test(source)) {
        breaks.push({ from, to, source });
      }
    },
  });
  if (breaks.length === 0) {
    return [{ kind: "text", value: text }];
  }
  const segments: CellSegment[] = [];
  let cursor = 0;
  for (const lineBreak of breaks) {
    if (lineBreak.from < cursor) {
      continue;
    }
    if (lineBreak.from > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, lineBreak.from) });
    }
    segments.push({ kind: "break", source: lineBreak.source });
    cursor = lineBreak.to;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }
  return segments;
}

export function createCellLineBreakElement(document: Document, source: string): HTMLBRElement {
  const br = document.createElement("br");
  br.setAttribute(CELL_LINE_BREAK_ATTRIBUTE, "true");
  br.setAttribute(CELL_LINE_BREAK_SOURCE_ATTRIBUTE, source);
  return br;
}

/**
 * 把单元格源码渲染为行内格式 DOM 节点（非激活显示态）。
 *
 * 返回的节点只包含文本节点与安全白名单元素（`strong` / `em` / `del` / `code` / `a` / `br`），
 * 不保留任何 Markdown 定界符；调用方负责替换编辑区内容。源码本身另存于 DOM WeakMap，
 * 激活编辑时再切回精确源码，绝不把这里显示后的文本回写原文。
 */
export function buildFormattedCellNodes(document: Document, text: string): readonly Node[] {
  if (!CELL_INLINE_HINT.test(text)) {
    return text.length > 0 ? [document.createTextNode(text)] : [];
  }
  const source = CELL_INLINE_PREFIX + text;
  const tree = cellSourceParser.parse(source);
  const paragraph = findFirstNode(tree.topNode, "Paragraph") ?? tree.topNode;
  const nodes: Node[] = [];
  appendInlineRange(document, nodes, paragraph, CELL_INLINE_PREFIX.length, source.length, source);
  return nodes;
}

function findFirstNode(root: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = root.firstChild; child; child = child.nextSibling) {
    if (child.name === name) {
      return child;
    }
  }
  return null;
}

/** 渲染语法树节点内 [from, to) 区间的行内内容；跳过定界符节点，保留其它文本。 */
function appendInlineRange(
  document: Document,
  out: Node[],
  parent: SyntaxNode,
  from: number,
  to: number,
  source: string,
): void {
  let cursor = from;
  for (let child = parent.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) {
      continue;
    }
    const childFrom = Math.max(child.from, from);
    const childTo = Math.min(child.to, to);
    if (childFrom > cursor) {
      appendTextNode(document, out, source.slice(cursor, childFrom));
    }
    if (CELL_INLINE_MARKERS.has(child.name)) {
      cursor = Math.max(cursor, childTo);
      continue;
    }
    if (childFrom === child.from && childTo === child.to) {
      appendInlineNode(document, out, child, source);
    } else {
      // 只部分落入区间的节点不做格式猜测，按源码字面输出（fail-closed）。
      appendTextNode(document, out, source.slice(childFrom, childTo));
    }
    cursor = Math.max(cursor, childTo);
  }
  if (cursor < to) {
    appendTextNode(document, out, source.slice(cursor, to));
  }
}

function appendInlineNode(document: Document, out: Node[], node: SyntaxNode, source: string): void {
  switch (node.name) {
    case "StrongEmphasis":
      appendWrapped(document, out, node, source, "strong", ["cm-md-inline", "cm-md-bold"]);
      return;
    case "Emphasis":
      appendWrapped(document, out, node, source, "em", ["cm-md-inline", "cm-md-italic"]);
      return;
    case "Strikethrough":
      appendWrapped(document, out, node, source, "del", ["cm-md-inline", "cm-md-strikethrough"]);
      return;
    case "InlineCode":
      appendInlineCode(document, out, node, source);
      return;
    case "Link":
      appendLink(document, out, node, source);
      return;
    case "HTMLTag": {
      const raw = source.slice(node.from, node.to);
      if (CELL_BREAK_TAG.test(raw)) {
        out.push(createCellLineBreakElement(document, raw));
      } else {
        appendTextNode(document, out, raw);
      }
      return;
    }
    default:
      // 图片 / 数学 / 引用式链接 / 未知插件节点：按源码字面显示，不注入 HTML 也不丢字符。
      appendTextNode(document, out, source.slice(node.from, node.to));
  }
}

function appendWrapped(
  document: Document,
  out: Node[],
  node: SyntaxNode,
  source: string,
  tagName: "strong" | "em" | "del",
  classNames: readonly string[],
): void {
  const element = document.createElement(tagName);
  element.className = classNames.join(" ");
  element.setAttribute("data-markdown-kind", node.name.toLowerCase());
  const children: Node[] = [];
  appendInlineRange(document, children, node, node.from, node.to, source);
  element.append(...children);
  out.push(element);
}

function appendInlineCode(document: Document, out: Node[], node: SyntaxNode, source: string): void {
  const marks: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "CodeMark") {
      marks.push(child);
    }
  }
  const from = marks[0]?.to ?? node.from;
  const to = marks.length > 1 ? marks[marks.length - 1]!.from : node.to;
  const code = document.createElement("code");
  code.className = "cm-md-inline cm-md-inline-code";
  code.setAttribute("data-markdown-kind", "inline-code");
  code.textContent = codeContent(source.slice(from, Math.max(from, to)));
  out.push(code);
}

/**
 * CommonMark 代码跨度内容规则：若首尾都有空格且不全是空格，剥掉各一个空格。
 * 源码里的反斜杠/实体在代码跨度里是字面文本，原样显示。
 */
function codeContent(raw: string): string {
  if (raw.length >= 2 && raw.startsWith(" ") && raw.endsWith(" ") && /\S/u.test(raw)) {
    return raw.slice(1, -1);
  }
  return raw;
}

function appendLink(document: Document, out: Node[], node: SyntaxNode, source: string): void {
  const marks: SyntaxNode[] = [];
  let destination: string | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === "LinkMark") {
      marks.push(child);
    } else if (child.name === "URL") {
      destination = source.slice(child.from, child.to).trim();
    }
  }
  if (marks.length < 3) {
    // 非内联形态（引用式等）：按源码字面显示（fail-closed）。
    appendTextNode(document, out, source.slice(node.from, node.to));
    return;
  }
  const labelFrom = marks[0]!.to;
  const labelTo = marks[1]!.from;
  const anchor = document.createElement("a");
  anchor.className = "cm-md-inline cm-md-link cm-md-link-label";
  anchor.setAttribute("data-markdown-kind", "link");
  const safeTarget = destination !== null && isSafeLinkTarget(destination) ? destination : null;
  if (safeTarget !== null) {
    anchor.setAttribute("href", safeTarget);
    anchor.setAttribute("draggable", "false");
    anchor.setAttribute("tabindex", "-1");
  }
  const children: Node[] = [];
  appendInlineRange(document, children, node, labelFrom, labelTo, source);
  anchor.append(...children);
  out.push(anchor);
}

function appendTextNode(document: Document, out: Node[], value: string): void {
  if (value.length > 0) {
    out.push(document.createTextNode(value));
  }
}
