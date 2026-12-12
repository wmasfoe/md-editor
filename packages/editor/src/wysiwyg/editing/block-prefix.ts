/**
 * @file block-prefix.ts
 * @description WYSIWYG 块级 Enter 的容器层与前缀合成（引用 / 列表 / 任务）。
 *
 * 这一层只做「结构 → 行首前缀」的纯计算：容器层来自 Lezer 语法树，列号按 tab（4 列栅格）
 * 展开成**视觉列**，因此 `9.` → `10.` 的 marker 宽度变化、tab、嵌套、引用与列表互嵌
 * 都走同一套列计算。语义决策（分段 / 新项 / 退出 / 标题）在 `enter-semantics.ts`。
 */

import type { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

/** 不可被 Enter 切成两段的容器节点名（也是容器层的来源）。 */
export const CONTAINER_NAMES: ReadonlySet<string> = new Set(["Blockquote", "ListItem", "Task"]);

/** 容器 marker 节点名：定位内容起始列时跳过它们。 */
const MARKER_NAMES: ReadonlySet<string> = new Set([
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "HeaderMark",
]);

export type LayerKind = "quote" | "item" | "task";

/**
 * 容器层（外层 → 内层）。`markerColumn` / `contentColumn` 是行内绝对列，
 * 直接由容器首个 marker 行上的语法树节点位置得出。
 */
export interface ContainerLayer {
  readonly kind: LayerKind;
  readonly node: SyntaxNode;
  readonly marker: SyntaxNode;
  /** marker 起始位置（字符偏移，相对行首），用于按原文切片。 */
  readonly markerOffset: number;
  /** 内容起始位置（字符偏移，相对行首），用于按原文切片。 */
  readonly contentOffset: number;
  /** marker 起始的视觉列（tab 展开到 4 列栅格）。 */
  readonly markerColumn: number;
  /** 内容起始的视觉列（tab 展开到 4 列栅格）。 */
  readonly contentColumn: number;
  readonly markerText: string;
  /** marker 与内容之间的分隔空白原文（如 `" "` / `"  "` / `"\t"`）。 */
  readonly separator: string;
  readonly ordered?: { readonly number: number; readonly delimiter: string };
}

/** CommonMark 的 tab 宽度（4 列栅格）：缩进 / 内容列都按视觉列对齐。 */
const TAB_SIZE = 4;

/** 把 `text` 从 `startColumn` 起按 tab 栅格推进后的视觉列。 */
function advanceColumn(text: string, startColumn: number): number {
  let column = startColumn;
  for (const character of text) {
    column += character === "\t" ? TAB_SIZE - (column % TAB_SIZE) : 1;
  }
  return column;
}

/** 行内某个字符偏移对应的视觉列。 */
function columnAt(
  state: EditorState,
  line: ReturnType<EditorState["doc"]["lineAt"]>,
  offset: number,
): number {
  return advanceColumn(state.sliceDoc(line.from, offset), 0);
}

export /**
 * 解析光标所在节点：`resolveInner(pos, -1)` 在块的 `from` 边界会解析到**前一个兄弟节点**
 * （例如嵌套列表行首解析到上一行的段落），导致容器层与叶子块缺失、把子项 marker 当正文。
 * 此时改用 `+1` 侧解析，拿到真正包含/起始于该位置的节点。
 */
function resolveNode(
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>>,
  pos: number,
): SyntaxNode {
  const left = tree.resolveInner(pos, -1);
  const right = tree.resolveInner(pos, 1);
  // 右侧有一个**真正起始于该位置**、且被左侧节点包含的更内层节点（下一列表项 / 子项
  // marker / 段落内容节点）时优先右侧：`-1` 在该边界会退回外层容器，丢掉子项层级。
  // 文末、块尾、换行边界上右侧不满足条件，保留左侧（否则引用/列表会退化成正文）。
  if (
    right.name !== "Document" &&
    right !== left &&
    right.from === pos &&
    right.to > pos &&
    left.from <= right.from &&
    right.to <= left.to
  ) {
    return right;
  }
  if (left.to < pos) {
    return right;
  }
  if (left.to === pos && right.name !== "Document" && right.from === pos && right.to > pos) {
    return right;
  }
  return left;
}

export function buildLayers(
  state: EditorState,
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>>,
  pos: number,
): ContainerLayer[] {
  const nodes: SyntaxNode[] = [];
  for (let node: SyntaxNode | null = resolveNode(tree, pos); node; node = node.parent) {
    if (CONTAINER_NAMES.has(node.name)) {
      nodes.unshift(node);
    }
  }
  const layers: ContainerLayer[] = [];
  for (const node of nodes) {
    const layer = layerForNode(state, node);
    if (layer) {
      layers.push(layer);
    }
  }
  return layers;
}

function layerForNode(state: EditorState, node: SyntaxNode): ContainerLayer | null {
  const kind: LayerKind | null =
    node.name === "Blockquote" ? "quote" : node.name === "Task" ? "task" : "item";
  if (!kind) {
    return null;
  }
  const markerName = kind === "quote" ? "QuoteMark" : kind === "task" ? "TaskMarker" : "ListMark";
  const marker = firstChildNamed(node, markerName);
  if (!marker) {
    return null;
  }
  const firstLine = state.doc.lineAt(node.from);
  const markerOffset = marker.from - firstLine.from;
  const contentNode = firstNodeAfter(node, marker.to);
  const contentOffset = contentNode
    ? contentNode.from - firstLine.from
    : separatorEndOffset(state, marker, firstLine.to);
  const separator = state.sliceDoc(marker.to, firstLine.from + contentOffset);
  const ordered =
    kind === "item" && node.parent?.name === "OrderedList" ? orderedInfo(state, marker) : undefined;
  return {
    kind,
    node,
    marker,
    markerOffset,
    contentOffset,
    markerColumn: columnAt(state, firstLine, marker.from),
    contentColumn: columnAt(state, firstLine, firstLine.from + contentOffset),
    markerText: state.sliceDoc(marker.from, marker.to),
    separator,
    ...(ordered ? { ordered } : {}),
  };
}

function orderedInfo(
  state: EditorState,
  marker: SyntaxNode,
): { readonly number: number; readonly delimiter: string } | undefined {
  const match = /^(\d{1,9})([.)])$/u.exec(state.sliceDoc(marker.from, marker.to));
  return match ? { number: Number(match[1]), delimiter: match[2] } : undefined;
}

/** 取 marker 之后的第一个非 marker 子节点（容器内容节点的起点）。 */
function firstNodeAfter(node: SyntaxNode, position: number): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from >= position && !MARKER_NAMES.has(child.name)) {
      return child;
    }
  }
  return null;
}

function firstChildNamed(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) {
      return child;
    }
  }
  return null;
}

/** 容器首行 marker 之后没有内容节点（空项 / 空引用行）时的内容起始偏移兜底。 */
function separatorEndOffset(state: EditorState, marker: SyntaxNode, lineTo: number): number {
  const line = state.doc.lineAt(marker.to);
  let position = marker.to;
  const limit = Math.min(lineTo, line.to);
  while (position < limit && /[ \t]/u.test(state.sliceDoc(position, position + 1))) {
    position += 1;
  }
  return position - line.from;
}

export function innermostLeaf(
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>>,
  pos: number,
): SyntaxNode | null {
  for (let node: SyntaxNode | null = resolveNode(tree, pos); node; node = node.parent) {
    if (!isLeafBlockName(node.name)) {
      continue;
    }
    const parentName = node.parent?.name ?? "";
    if (parentName === "Document" || CONTAINER_NAMES.has(parentName)) {
      return node;
    }
  }
  return null;
}

function isLeafBlockName(name: string): boolean {
  return (
    name === "Paragraph" ||
    name === "Task" ||
    name === "FencedCode" ||
    name === "CodeBlock" ||
    /^(?:ATXHeading|SetextHeading)[1-6]$/u.test(name)
  );
}

/** ATX 标题内容起始列（跳过 opening HeaderMark 与其后的空白）。 */
export function headingContentStart(state: EditorState, leaf: SyntaxNode | null): number | null {
  if (!leaf || !leaf.name.startsWith("ATXHeading")) {
    return null;
  }
  const header = firstChildNamed(leaf, "HeaderMark");
  if (!header) {
    return null;
  }
  const line = state.doc.lineAt(header.from);
  let position = header.to;
  while (position < line.to && /[ \t]/u.test(state.sliceDoc(position, position + 1))) {
    position += 1;
  }
  return position;
}

/**
 * 按容器层合成行首前缀。
 *
 * - `quote` 层永远写出 `>`（引用标记不能省略，否则容器断开），其后用空格补齐到内容列。
 * - `item` / `task` 层：`markerAt` 命中时写出该层的 marker（新项 / 当前行实际 marker）；
 *   否则用空格补齐到内容列（续行、分隔行、外层容器的空位）。
 * - 写出的 marker 宽度与原 marker 不同时（`9.` → `10.`），后续层的列号按差值平移。
 */
export function composePrefix(
  layers: readonly ContainerLayer[],
  markerPlans: readonly { readonly index: number; readonly text: string | null }[] = [],
  options: { readonly trimTrailing?: boolean } = {},
): string {
  let out = "";
  let column = 0;
  let delta = 0;
  for (let index = 0; index < layers.length; index += 1) {
    const layer = layers[index];
    const markerColumn = layer.markerColumn + delta;
    const contentColumn = layer.contentColumn + delta;
    out += " ".repeat(Math.max(0, markerColumn - column));
    column = Math.max(column, markerColumn);
    const plan = markerPlans.find((candidate) => candidate.index === index);
    if (layer.kind === "quote") {
      // 引用 marker 不能省略；本行实际分隔（含 tab）优先，续行时用空格补齐到内容列。
      const text = plan && plan.text !== null ? plan.text : ">";
      out += text;
      const written = advanceColumn(text, column);
      if (!plan || plan.text === null) {
        out += " ".repeat(Math.max(0, contentColumn - written));
      }
      column = Math.max(written, plan && plan.text !== null ? written : contentColumn);
      continue;
    }
    if (!plan || plan.text === null) {
      out += " ".repeat(Math.max(0, contentColumn - column));
      column = Math.max(column, contentColumn);
      continue;
    }
    out += plan.text;
    const newContentColumn = advanceColumn(plan.text, markerColumn);
    column = Math.max(column, newContentColumn);
    delta += newContentColumn - contentColumn;
  }
  return options.trimTrailing ? out.replace(/[ \t]+$/u, "") : out;
}

/** 续行前缀：引用保留 `>`，列表 / 任务项用空格对齐到内容起始列。 */
export function continuationPrefix(layers: readonly ContainerLayer[]): string {
  return composePrefix(layers);
}

/** 行首前缀之后是否只剩空白（引用 `>` 行 / 裸空行）—— 间隙 / 段边界的空行判定。 */
export function isBlankishLineText(text: string): boolean {
  return /^[ \t>]*$/u.test(text);
}

/**
 * 某一行的内容在给定容器深度下是否为空（只有引用 marker / 空白）。
 *
 * `depth` 是引用层数：0 = 正文（只允许空白），n = 消耗掉前 n 层 `>` 之后只剩空白。
 * 分隔行判定、临时分隔标记的行失效判定共用这一条口径（按结构而不是按形状猜）。
 */
export function isBlankContentLine(text: string, depth: number): boolean {
  let rest = text;
  for (let index = 0; index < depth; index += 1) {
    const match = /^[ \t]*>/u.exec(rest);
    if (!match) {
      return false;
    }
    rest = rest.slice(match[0].length);
  }
  return /^[ \t]*$/u.test(rest);
}

/** 某个节点（列表项）外层引用前缀原文：`> ` / `> > ` …；无引用时为空串。 */
export function quotePrefixForNode(state: EditorState, node: SyntaxNode): string {
  const quotes: ContainerLayer[] = [];
  for (let current: SyntaxNode | null = node.parent; current; current = current.parent) {
    if (current.name !== "Blockquote") {
      continue;
    }
    const layer = layerForNode(state, current);
    if (layer) {
      quotes.unshift(layer);
    }
  }
  return quotes.length > 0 ? composePrefix(quotes) : "";
}

/** 当前行真实前缀：本行写出 marker 的层用原文 marker，其余层用空格占位。 */
export function lineContentStart(
  state: EditorState,
  line: ReturnType<EditorState["doc"]["lineAt"]>,
  layers: readonly ContainerLayer[],
): number {
  const plans = layers.flatMap((layer, index) => {
    const markerLine = state.doc.lineAt(layer.marker.from);
    if (markerLine.from !== line.from) {
      return [];
    }
    if (
      line.text.slice(layer.markerOffset, layer.markerOffset + layer.markerText.length) !==
      layer.markerText
    ) {
      return [];
    }
    return [{ index, text: `${layer.markerText}${layer.separator}` }];
  });
  const prefix = composePrefix(layers, plans);
  if (line.text.startsWith(prefix)) {
    return line.from + prefix.length;
  }
  // 惰性续行（lazy continuation）：行首没有结构 marker，内容从行首空白之后开始。
  const leading = /^[ \t]*/u.exec(line.text)?.[0] ?? "";
  return line.from + leading.length;
}
