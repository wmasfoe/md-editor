/**
 * @file container-line-break-syntax.ts
 * @description 容器硬换行的纯语法协作者：解析当前行的容器路径、生成续行前缀，
 * 以及为嵌套容器构造保留实际祖先的最小解析上下文（避免每次回扫外层长列表/长文档）。
 */
import { ensureSyntaxTree, language, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type ContainerKind = "quote" | "list-item" | "task";

function containerKind(node: SyntaxNode): ContainerKind | null {
  if (node.name === "Blockquote") return "quote";
  if (node.name === "ListItem") return "list-item";
  if (node.name === "Task") return "task";
  return null;
}
function directChild(node: SyntaxNode, name: string): SyntaxNode | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) return child;
  }
  return null;
}
export function hasAncestorName(node: SyntaxNode, name: string): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current.name === name) return true;
  }
  return false;
}
/** Markdown 列宽：制表符按 4 列停靠展开。 */
function columnsAt(lineText: string, offset: number): number {
  let columns = 0;
  const limit = Math.max(0, Math.min(offset, lineText.length));
  for (let index = 0; index < limit; index += 1) {
    columns += lineText[index] === "\t" ? 4 - (columns % 4) : 1;
  }
  return columns;
}
/** 解析用语法树：读已推进的快照，没有时退回 `syntaxTree`（与正文硬换行同口径）。 */
function analysisTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
}
export interface ContainerOwnerTarget {
  readonly owner: SyntaxNode;
  /** 由外到内的容器节点（含 Task 自身）。 */
  readonly containers: readonly SyntaxNode[];
  readonly signature: string;
  /** 最内层容器起始行的行首偏移：校验片段解析上下文起点。 */
  readonly anchor: number;
  /** 补齐最内层起始行未包含的外层容器标记所生成的合成上文（可为空）。 */
  readonly contextPrefix: string;
  readonly contentStart: number;
}
function buildOwnerChain(
  owner: SyntaxNode,
): Omit<ContainerOwnerTarget, "anchor" | "contextPrefix" | "contentStart"> | null {
  const innerToOuter: SyntaxNode[] = owner.name === "Task" ? [owner] : [];
  let reachedDocument = false;
  for (let ancestor = owner.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.name === "Document") {
      reachedDocument = true;
      break;
    }
    if (containerKind(ancestor)) {
      innerToOuter.push(ancestor);
      continue;
    }
    if (
      ancestor.name === "Paragraph" ||
      ancestor.name === "BulletList" ||
      ancestor.name === "OrderedList"
    ) {
      continue;
    }
    return null;
  }
  if (!reachedDocument || innerToOuter.length === 0) return null;
  const containers = innerToOuter.toReversed();
  const signatures = containers.map((node) => containerKind(node)!);
  if (!signatures.some((kind) => kind === "quote" || kind === "list-item")) return null;
  return { owner, containers, signature: signatures.join("/") };
}
function horizontalSpaceEnd(state: EditorState, from: number, lineTo: number): number {
  let end = from;
  while (end < lineTo) {
    const char = state.sliceDoc(end, end + 1);
    if (char !== " " && char !== "\t") break;
    end += 1;
  }
  return end;
}
/** 容器在自己的起始行上的起始前缀（含外列缩进 / 引用标记 / 列表 marker 与间隔）。 */
function containerStartPrefix(state: EditorState, container: SyntaxNode): string | null {
  const kind = containerKind(container);
  if (!kind) return null;
  const markerName =
    kind === "quote" ? "QuoteMark" : kind === "list-item" ? "ListMark" : "TaskMarker";
  const marker = directChild(container, markerName);
  if (!marker) return null;
  const line = state.doc.lineAt(marker.from);
  if (kind === "quote") {
    const following = state.sliceDoc(marker.to, marker.to + 1);
    const end = marker.to + (following === " " || following === "\t" ? 1 : 0);
    return state.sliceDoc(line.from, end);
  }
  return state.sliceDoc(line.from, horizontalSpaceEnd(state, marker.to, line.to));
}
function presentContainersOnLine(
  state: EditorState,
  tree: ReturnType<typeof analysisTree>,
  containers: readonly SyntaxNode[],
  lineFrom: number,
  lineTo: number,
): Set<SyntaxNode> {
  const present = new Set<SyntaxNode>();
  for (const container of containers) {
    const kind = containerKind(container);
    if (kind === "quote") continue;
    const markerName = kind === "list-item" ? "ListMark" : "TaskMarker";
    const marker = directChild(container, markerName);
    if (marker && state.doc.lineAt(marker.from).from === lineFrom) present.add(container);
  }
  tree.iterate({
    from: lineFrom,
    to: lineTo,
    enter(ref) {
      if (ref.name !== "QuoteMark" || state.doc.lineAt(ref.from).from !== lineFrom) return;
      let parent: SyntaxNode | null = ref.node.parent;
      while (parent && parent.name !== "Blockquote") parent = parent.parent;
      if (parent && containers.includes(parent)) present.add(parent);
    },
  });
  return present;
}
function buildContainerContextPrefix(
  state: EditorState,
  tree: ReturnType<typeof analysisTree>,
  containers: readonly SyntaxNode[],
  anchorLineFrom: number,
): string | null {
  const anchorLine = state.doc.lineAt(anchorLineFrom);
  const present = presentContainersOnLine(state, tree, containers, anchorLine.from, anchorLine.to);
  const prefixes: string[] = [];
  for (const container of containers) {
    if (present.has(container)) continue;
    const prefix = containerStartPrefix(state, container);
    if (!prefix) return null;
    prefixes.push(prefix);
  }
  return prefixes.join("\n");
}
export function resolveContainerOwner(
  state: EditorState,
  caret: number,
): ContainerOwnerTarget | null {
  const tree = analysisTree(state);
  const line = state.doc.lineAt(Math.max(0, Math.min(caret, state.doc.length)));
  const candidates: SyntaxNode[] = [];
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (
        (node.name === "Paragraph" || node.name === "Task") &&
        node.from <= caret &&
        caret <= node.to
      ) {
        candidates.push(node.node);
      }
    },
  });
  candidates.sort((left, right) => left.to - left.from - (right.to - right.from));
  for (const owner of candidates) {
    const chain = buildOwnerChain(owner);
    if (!chain) continue;
    let contentStart = owner.from;
    if (owner.name === "Task") {
      const taskMarker = directChild(owner, "TaskMarker");
      if (!taskMarker) continue;
      const markerLine = state.doc.lineAt(taskMarker.to);
      contentStart = horizontalSpaceEnd(state, taskMarker.to, markerLine.to);
      if (caret < contentStart || caret > owner.to) continue;
      if (state.sliceDoc(contentStart, owner.to).trim().length === 0) continue;
    } else {
      if (caret < owner.from || caret > owner.to) continue;
      if (state.sliceDoc(owner.from, owner.to).trim().length === 0) continue;
    }
    const innermost = chain.containers[chain.containers.length - 1];
    const anchorLine = state.doc.lineAt(innermost.from);
    const contextPrefix = buildContainerContextPrefix(
      state,
      tree,
      chain.containers,
      anchorLine.from,
    );
    if (contextPrefix === null) continue;
    return { ...chain, anchor: anchorLine.from, contextPrefix, contentStart };
  }
  return null;
}
/**
 * 按实际容器路径生成续行前缀：
 * - 引用层保留 `>` 标记（含至多一个水平分隔空白）；
 * - 列表 / 任务层把 marker 及其后水平空白替换为同列宽的空格（任务不复制复选框）。
 */
export function buildContinuationPrefix(
  state: EditorState,
  containers: readonly SyntaxNode[],
): string | null {
  let prefix = "";
  let columns = 0;
  for (const node of containers) {
    const kind = containerKind(node);
    if (!kind) return null;
    const markerName =
      kind === "quote" ? "QuoteMark" : kind === "list-item" ? "ListMark" : "TaskMarker";
    const marker = directChild(node, markerName);
    if (!marker) return null;
    const line = state.doc.lineAt(marker.from);
    const markerOffset = marker.from - line.from;
    const markerColumn = columnsAt(line.text, markerOffset);
    if (markerColumn > columns) {
      prefix += " ".repeat(markerColumn - columns);
      columns = markerColumn;
    }
    if (kind === "quote") {
      const markerText = state.sliceDoc(marker.from, marker.to);
      const following = state.sliceDoc(marker.to, marker.to + 1);
      const token =
        following === " " || following === "\t" ? `${markerText}${following}` : markerText;
      prefix += token;
      columns = columnsAt(line.text, markerOffset + token.length);
      continue;
    }
    const targetColumn = columnsAt(
      line.text,
      horizontalSpaceEnd(state, marker.to, line.to) - line.from,
    );
    if (targetColumn < columns) return null;
    if (targetColumn > columns) {
      prefix += " ".repeat(targetColumn - columns);
      columns = targetColumn;
    }
  }
  return prefix.length > 0 ? prefix : null;
}
function containerSignatureOfNode(node: SyntaxNode): string | null {
  const kinds: ContainerKind[] = [];
  for (let current = node.parent; current; current = current.parent) {
    const kind = containerKind(current);
    if (kind) {
      kinds.push(kind);
      continue;
    }
    if (
      current.name === "Paragraph" ||
      current.name === "BulletList" ||
      current.name === "OrderedList" ||
      current.name === "Document"
    ) {
      continue;
    }
    return null;
  }
  return kinds.toReversed().join("/");
}
export function fragmentHasContainerHardBreak(
  state: EditorState,
  fragment: string,
  backslashOffset: number,
  expectedSignature: string,
): boolean {
  const parser = state.facet(language)?.parser;
  if (!parser) return false;
  let found = false;
  parser.parse(fragment).iterate({
    enter(node) {
      if (found || node.name !== "HardBreak") return;
      if (node.from !== backslashOffset || node.to !== backslashOffset + 2) return;
      if (fragment.slice(node.from, node.from + 1) !== "\\") return;
      if (containerSignatureOfNode(node.node) === expectedSignature) found = true;
    },
  });
  return found;
}
