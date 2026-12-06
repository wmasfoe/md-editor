/**
 * @file reference-graph-view.ts
 * @description 引用索引 → 图谱视图模型（纯函数，不做 I/O，也不做布局）。
 *
 * 视图模型是「面板画什么」的唯一事实来源，两种模式共享同一结构：
 * - `overview`：工作区全部 Markdown，孤立文档也在图里；边直接来自索引；
 * - `local`：以 `centerPath` 为中心，出链与入链都是 depth 1；只有 `expandedPaths` 里的文档
 *   才继续把自己的邻居带入 depth+1。同一文档在图中只出现一次（环与重复展开复用节点），
 *   因此反复展开不会产生副本。
 *
 * 边一律按 `(from, to)` 合并并累加 `count`：索引已经按对合并过，这里再合并一次是为了让
 * 视图模型对自己的输出负责（宿主传入任何索引形态都得到同一条边）。
 *
 * 自引用（文档引用自己）不进边：图上不画自环，但两端的计数仍然按索引统计，
 * 所以节点上的「引用/被引用」篇数不会因为这里丢掉自环而失真。
 */

import { basename } from "@md-editor/file-system";
import type { ReferenceEdge, ReferenceLocation } from "../app/references/reference-index";

/** 视图模式：工作区总览 / 以某篇文档为中心的局部图。 */
export type ReferenceGraphMode = "overview" | "local";

/** 图上的一篇文档。`path` 是身份（唯一键），`depth` 是它离中心的跳数。 */
export interface ReferenceGraphViewNode {
  readonly path: string;
  /** 展示名（路径末段）。 */
  readonly name: string;
  /** 总览里一律为 0；局部图里中心为 0，出链与入链为 1，展开后继续递增。 */
  readonly depth: number;
  readonly isCenter: boolean;
  /** 工作区内既没有引用别人、也没被别人引用。 */
  readonly isIsolated: boolean;
  /** 引用这篇文档的文档数（按文档去重，不是引用处数）。 */
  readonly incomingCount: number;
  /** 这篇文档引用的文档数（按文档去重，不是引用处数）。 */
  readonly outgoingCount: number;
}

/** 图上的一条有向边：`from` 引用 `to`。 */
export interface ReferenceGraphViewEdge {
  readonly from: string;
  readonly to: string;
  /** 引用处数。 */
  readonly count: number;
  /** 每一处引用的源内位置，供面板列出「引用位置」。 */
  readonly locations: readonly ReferenceLocation[];
}

/** 图谱视图模型。 */
export interface ReferenceGraphView {
  readonly mode: ReferenceGraphMode;
  /** 局部图的中心；总览（或中心不在工作区文档里）为 `null`。 */
  readonly centerPath: string | null;
  /** 按 depth 升序、同 depth 按 path 升序。 */
  readonly nodes: readonly ReferenceGraphViewNode[];
  /** 按 `(from, to)` 升序。 */
  readonly edges: readonly ReferenceGraphViewEdge[];
}

/**
 * 视图模型需要的索引切片。
 *
 * 只声明真正用到的三张表，因此 `ReferenceIndex` 与 `reference-index-store` 的状态都能直接传入，
 * 视图层不需要知道扫描、附件与未解析引用。
 */
export interface ReferenceGraphViewIndex {
  readonly documents: readonly { readonly path: string }[];
  readonly forward: ReadonlyMap<string, readonly ReferenceEdge[]>;
  readonly reverse: ReadonlyMap<string, readonly ReferenceEdge[]>;
}

export interface BuildReferenceGraphViewInput {
  readonly index: ReferenceGraphViewIndex;
  readonly mode: ReferenceGraphMode;
  /** 局部图的中心文档；总览忽略。 */
  readonly centerPath?: string | null;
  /** 已经展开过邻居的文档路径；总览忽略。 */
  readonly expandedPaths?: readonly string[];
}

const EMPTY_VIEW_NODES: readonly ReferenceGraphViewNode[] = [];
const EMPTY_VIEW_EDGES: readonly ReferenceGraphViewEdge[] = [];

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function nameOf(path: string): string {
  return basename(path);
}

function createNode(
  path: string,
  depth: number,
  centerPath: string | null,
  index: ReferenceGraphViewIndex,
): ReferenceGraphViewNode {
  const incomingCount = (index.reverse.get(path) ?? []).length;
  const outgoingCount = (index.forward.get(path) ?? []).length;
  return {
    path,
    name: nameOf(path),
    depth,
    isCenter: path === centerPath,
    isIsolated: incomingCount === 0 && outgoingCount === 0,
    incomingCount,
    outgoingCount,
  };
}

/**
 * 合并同一对文档的多处引用。
 *
 * `visible` 之外的端点、以及自引用都会被剔除：视图里只有「图上两个节点之间」的边。
 */
function mergeEdges(
  edges: Iterable<ReferenceEdge>,
  visible: ReadonlySet<string>,
): ReferenceGraphViewEdge[] {
  const merged = new Map<
    string,
    { from: string; to: string; count: number; locations: ReferenceLocation[] }
  >();
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    if (!visible.has(edge.from) || !visible.has(edge.to)) continue;
    const key = `${edge.from}\u0000${edge.to}`;
    const existing = merged.get(key);
    if (existing) {
      existing.count += edge.count;
      existing.locations.push(...edge.locations);
      continue;
    }
    merged.set(key, {
      from: edge.from,
      to: edge.to,
      count: edge.count,
      locations: [...edge.locations],
    });
  }
  return [...merged.values()].toSorted(
    (left, right) => comparePaths(left.from, right.from) || comparePaths(left.to, right.to),
  );
}

/** 与某篇文档直接相连的文档（出链目标 ∪ 入链来源），按 path 稳定排序。 */
function adjacentPaths(index: ReferenceGraphViewIndex, path: string): string[] {
  const adjacent = new Set<string>();
  for (const edge of index.forward.get(path) ?? []) adjacent.add(edge.to);
  for (const edge of index.reverse.get(path) ?? []) adjacent.add(edge.from);
  return [...adjacent].toSorted(comparePaths);
}

/**
 * 局部图的跳数：中心 0，中心与已展开文档的邻居 1、2……
 *
 * 只有 `centerPath` 与 `expandedPaths` 里的文档会继续展开，其余节点只是被显示。
 * 已收录的节点不再入队，因此环（A ↔ B）与重复展开都只留下一份节点。
 */
function collectLocalDepths(
  index: ReferenceGraphViewIndex,
  documentPaths: ReadonlySet<string>,
  centerPath: string,
  expandedPaths: ReadonlySet<string>,
): Map<string, number> {
  const depths = new Map<string, number>([[centerPath, 0]]);
  const queue = [centerPath];
  while (queue.length > 0) {
    const path = queue.shift()!;
    const expands = path === centerPath || expandedPaths.has(path);
    if (!expands) continue;
    const depth = depths.get(path)!;
    for (const adjacent of adjacentPaths(index, path)) {
      if (depths.has(adjacent) || !documentPaths.has(adjacent)) continue;
      depths.set(adjacent, depth + 1);
      queue.push(adjacent);
    }
  }
  return depths;
}

/**
 * 由引用索引构建视图模型。
 *
 * 中心文档不在工作区文档集合里（刚被删除、或被忽略）时返回空视图而不是「只有一个假节点」：
 * 调用方据此落到「暂无引用」状态。
 */
export function buildReferenceGraphView(input: BuildReferenceGraphViewInput): ReferenceGraphView {
  const { index, mode } = input;
  const documentPaths = new Set(index.documents.map((document) => document.path));

  if (mode === "overview") {
    const nodes = index.documents
      .map((document) => createNode(document.path, 0, null, index))
      .toSorted((left, right) => comparePaths(left.path, right.path));
    const allEdges = [...index.forward.values()].flat();
    return { mode, centerPath: null, nodes, edges: mergeEdges(allEdges, documentPaths) };
  }

  const centerPath = input.centerPath ?? null;
  if (!centerPath || !documentPaths.has(centerPath)) {
    return { mode, centerPath: null, nodes: EMPTY_VIEW_NODES, edges: EMPTY_VIEW_EDGES };
  }

  const expandedPaths = new Set(input.expandedPaths ?? []);
  const depths = collectLocalDepths(index, documentPaths, centerPath, expandedPaths);
  const nodes = [...depths.entries()]
    .map(([path, depth]) => createNode(path, depth, centerPath, index))
    .toSorted((left, right) => left.depth - right.depth || comparePaths(left.path, right.path));

  const visible = new Set(depths.keys());
  const allEdges = [...visible].flatMap((path) => index.forward.get(path) ?? []);
  return { mode, centerPath, nodes, edges: mergeEdges(allEdges, visible) };
}
