/**
 * @file reference-graph-layout.ts
 * @description 视图模型 → 画布坐标（纯函数，无随机数，同样输入必得同样输出）。
 *
 * 两种视图用两种排布：
 *
 * - **工作区总览**（无中心）：按文件夹圆环聚类。每个文件夹是一个圆圈，子文件夹是父圆里
 *   更小的圆圈，节点（文件名胶囊）排在所属文件夹的圆内。圆的大小由子项网格的对角线决定，
 *   目录层级因此一眼可见，而节点不会互相重叠。
 * - **局部图**（有中心）：按引用方向分层。从中心出发，沿出链向右、沿入链向左做 BFS，
 *   每条边都从左指向右；同层节点按 path 排序后纵向居中排列。方向因此可以直接读出来，
 *   多跳关系沿列展开，循环与回边只是个别反向箭头，不会打乱整体。
 *
 * 两种排布都不使用随机数，也不保存历史状态：视口尺寸变化只重算坐标。
 */

import { GRAPH_NODE_HEIGHT, graphNodeWidth } from "./reference-graph-node-size";
import type { ReferenceGraphView, ReferenceGraphViewNode } from "./reference-graph-view";

/** 画布四周留白（px）。 */
const CANVAS_PADDING = 40;
/** 节点（胶囊）与所在文件夹圆之间的留白。 */
const NODE_PADDING = 8;
/** 同一个文件夹里相邻子项的间距。 */
const ITEM_GAP = 14;
/** 行与行之间的间距。 */
const ROW_GAP = 16;
/** 文件夹圆与其内容之间的留白（父圆包住子圆）。 */
const CLUSTER_PADDING = 14;
/** 局部图：相邻列的额外间距与同行节点间距。 */
const LAYER_GAP_X = 120;
const MIN_COLUMN_PITCH = 132;
const LAYER_ROW_HEIGHT = 56;

/** 总览里的文件夹圆圈：父圆包住子圆。 */
export interface ReferenceGraphLayoutCluster {
  /** 文件夹绝对路径（规范化）。 */
  readonly key: string;
  /** 文件夹名（最后一段）。 */
  readonly label: string;
  /** 嵌套层级：工作区根为 0，子文件夹递增。 */
  readonly depth: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export interface ReferenceGraphLayoutOptions {
  /** 宿主提供的视口宽度（画布容器实测宽度）。 */
  readonly width: number;
  readonly height: number;
}

export interface ReferenceGraphLayoutNode {
  readonly path: string;
  readonly x: number;
  readonly y: number;
}

export interface ReferenceGraphLayout {
  /** 按 path 升序，便于调用方直接建索引。 */
  readonly nodes: readonly ReferenceGraphLayoutNode[];
  /** 实际画布尺寸：不小于视口，且一定装得下所有坐标。 */
  readonly width: number;
  readonly height: number;
  /** 仅总览：文件夹圆圈（局部图为空）。 */
  readonly clusters?: readonly ReferenceGraphLayoutCluster[];
}

function sanitizeSize(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function comparePaths(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

/** 目录前缀（规范化路径用 `/`）；根级文件的前缀是 `/`。 */
function directoryOf(path: string): string {
  const index = path.lastIndexOf("/");
  if (index < 0) return "";
  return index === 0 ? "/" : path.slice(0, index);
}

/** 文件夹名取路径最后一段；根目录返回空串。 */
function directoryLabel(prefix: string): string {
  if (!prefix) return "";
  const segments = prefix.split("/").filter(Boolean);
  return segments.at(-1) ?? "";
}

/* -------------------------------------------------------------------------- */
/* 总览：文件夹圆环聚类                                                         */
/* -------------------------------------------------------------------------- */

interface FolderNode {
  readonly key: string;
  readonly label: string;
  readonly files: ReferenceGraphViewNode[];
  readonly children: FolderNode[];
}

function pathSegments(value: string): string[] {
  return value.split("/").filter(Boolean);
}

/** 所有文档目录的最长公共前缀：通常是打开的工作区根。 */
function commonDirectory(directories: readonly string[]): string {
  if (directories.length === 0) return "";
  const [first, ...rest] = directories.map(pathSegments);
  let shared = first ?? [];
  for (const segments of rest) {
    let length = 0;
    while (length < shared.length && shared[length] === segments[length]) length += 1;
    shared = shared.slice(0, length);
  }
  return `/${shared.join("/")}`;
}

/** 把文档路径组织成目录树：根是公共目录，子文件夹层层嵌套。 */
function buildFolderTree(nodes: readonly ReferenceGraphViewNode[]): FolderNode {
  const rootKey = commonDirectory(nodes.map((node) => directoryOf(node.path)));
  const root: FolderNode = {
    key: rootKey,
    label: directoryLabel(rootKey),
    files: [],
    children: [],
  };
  const folders = new Map<string, FolderNode>([[rootKey, root]]);

  const ensureFolder = (directory: string): FolderNode => {
    const existing = folders.get(directory);
    if (existing) return existing;
    const relative = directory === rootKey ? "" : directory.slice(rootKey.length);
    let current = root;
    let prefix = rootKey;
    for (const segment of relative.split("/").filter(Boolean)) {
      prefix = prefix === "/" ? `/${segment}` : `${prefix}/${segment}`;
      let child = folders.get(prefix);
      if (!child) {
        child = { key: prefix, label: segment, files: [], children: [] };
        folders.set(prefix, child);
        current.children.push(child);
      }
      current = child;
    }
    return current;
  };

  for (const node of nodes) ensureFolder(directoryOf(node.path)).files.push(node);
  const sortFolder = (folder: FolderNode): void => {
    folder.files.sort((left, right) => comparePaths(left.path, right.path));
    folder.children.sort((left, right) => comparePaths(left.key, right.key));
    for (const child of folder.children) sortFolder(child);
  };
  sortFolder(root);
  return root;
}

/** 已定位的图元：节点或文件夹圆圈（子文件夹的图元会平铺展开）。 */
type Placement =
  | { readonly kind: "node"; readonly path: string; readonly x: number; readonly y: number }
  | {
      readonly kind: "cluster";
      readonly key: string;
      readonly label: string;
      readonly depth: number;
      readonly x: number;
      readonly y: number;
      readonly radius: number;
    };

interface FolderLayout {
  readonly placements: readonly Placement[];
  readonly radius: number;
}

interface PackEntry {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly build: (x: number, y: number) => readonly Placement[];
}

function shiftPlacement(placement: Placement, dx: number, dy: number): Placement {
  return { ...placement, x: placement.x + dx, y: placement.y + dy };
}

/**
 * 一个文件夹的布局：子文件夹与文件先按半径/路径排序，再按「接近方形」的行宽换行，
 * 文件夹圆的半径取内容矩形的对角线 + 留白。父圆因此一定包住每个子圆的整圆。
 */
function layoutFolder(folder: FolderNode, childDepth: number): FolderLayout {
  const entries: PackEntry[] = [];

  for (const child of folder.children) {
    const layout = layoutFolder(child, childDepth + 1);
    entries.push({
      key: child.key,
      width: layout.radius * 2,
      height: layout.radius * 2,
      radius: layout.radius,
      build: (x, y) => [
        {
          kind: "cluster",
          key: child.key,
          label: child.label,
          depth: childDepth,
          x,
          y,
          radius: layout.radius,
        },
        ...layout.placements.map((placement) => shiftPlacement(placement, x, y)),
      ],
    });
  }

  for (const file of folder.files) {
    const width = graphNodeWidth(file.name) + NODE_PADDING * 2;
    const height = GRAPH_NODE_HEIGHT + NODE_PADDING * 2;
    entries.push({
      key: file.path,
      width,
      height,
      radius: Math.hypot(width / 2, height / 2),
      build: (x, y) => [{ kind: "node", path: file.path, x, y }],
    });
  }

  if (entries.length === 0) return { placements: [], radius: 0 };

  // 大项先放，再放小项：结果稳定，且大圆不会被挤到角落。
  entries.sort((left, right) => right.radius - left.radius || comparePaths(left.key, right.key));

  const totalArea = entries.reduce((sum, entry) => sum + entry.width * entry.height, 0);
  const targetWidth = Math.max(...entries.map((entry) => entry.width), Math.sqrt(totalArea) * 1.25);

  const rows: PackEntry[][] = [];
  let row: PackEntry[] = [];
  let rowWidth = 0;
  for (const entry of entries) {
    const nextWidth = row.length === 0 ? entry.width : rowWidth + ITEM_GAP + entry.width;
    if (row.length > 0 && nextWidth > targetWidth) {
      rows.push(row);
      row = [entry];
      rowWidth = entry.width;
    } else {
      row.push(entry);
      rowWidth = nextWidth;
    }
  }
  if (row.length > 0) rows.push(row);

  const rowWidths = rows.map(
    (items) => items.reduce((sum, entry) => sum + entry.width, 0) + ITEM_GAP * (items.length - 1),
  );
  const rowHeights = rows.map((items) => Math.max(...items.map((entry) => entry.height)));
  const contentWidth = Math.max(...rowWidths);
  const contentHeight =
    rowHeights.reduce((sum, height) => sum + height, 0) + ROW_GAP * (rows.length - 1);

  const placements: Placement[] = [];
  let cursorY = -contentHeight / 2;
  rows.forEach((items, rowIndex) => {
    const height = rowHeights[rowIndex]!;
    let cursorX = -rowWidths[rowIndex]! / 2;
    for (const entry of items) {
      // 行内按单元格左上角排布，胶囊/子圆在单元格里居中。
      placements.push(...entry.build(cursorX + entry.width / 2, cursorY + height / 2));
      cursorX += entry.width + ITEM_GAP;
    }
    cursorY += height + ROW_GAP;
  });

  return {
    placements,
    radius: Math.hypot(contentWidth / 2, contentHeight / 2) + CLUSTER_PADDING,
  };
}

function layoutOverview(
  view: ReferenceGraphView,
  viewportWidth: number,
  viewportHeight: number,
): ReferenceGraphLayout {
  const tree = buildFolderTree(view.nodes);
  // 根圆是 0 层，它的子文件夹从 1 层开始（子圆虚线、逐层嵌套）。
  const layout = layoutFolder(tree, 1);

  const width = Math.max(viewportWidth, (layout.radius + CANVAS_PADDING) * 2);
  const height = Math.max(viewportHeight, (layout.radius + CANVAS_PADDING) * 2);
  const shiftX = width / 2;
  const shiftY = height / 2;

  const clusters: ReferenceGraphLayoutCluster[] = [
    {
      key: tree.key,
      label: tree.label,
      depth: 0,
      x: shiftX,
      y: shiftY,
      radius: layout.radius,
    },
  ];
  const nodes: ReferenceGraphLayoutNode[] = [];
  for (const placement of layout.placements) {
    if (placement.kind === "node") {
      nodes.push({ path: placement.path, x: placement.x + shiftX, y: placement.y + shiftY });
    } else {
      clusters.push({ ...placement, x: placement.x + shiftX, y: placement.y + shiftY });
    }
  }

  return {
    nodes: nodes.toSorted((left, right) => comparePaths(left.path, right.path)),
    width,
    height,
    clusters,
  };
}

/* -------------------------------------------------------------------------- */
/* 局部图：按引用方向分层                                                       */
/* -------------------------------------------------------------------------- */

/** 节点宽度与列宽：列宽取最宽的节点 + 间距。 */
function columnMetrics(nodes: readonly ReferenceGraphViewNode[]): {
  readonly widest: number;
  readonly pitch: number;
} {
  const widest = nodes.reduce((max, node) => Math.max(max, graphNodeWidth(node.name)), 0);
  return { widest, pitch: Math.max(MIN_COLUMN_PITCH, widest + LAYER_GAP_X) };
}

/**
 * 局部图分层：从中心出发做 BFS，沿出链加到右一列、沿入链减到左一列。
 *
 * `columns` 以中心为 0；同一列里中心排第一，其余按 path 排序。未连到中心的节点
 * （视图模型违约或数据竞争）落在中心列，靠纵向错位避免与中心重叠。
 */
function layerColumns(view: ReferenceGraphView, centerPath: string | null): Map<string, number> {
  const columns = new Map<string, number>();
  const start =
    centerPath && view.nodes.some((node) => node.path === centerPath)
      ? centerPath
      : (view.nodes[0]?.path ?? null);
  if (!start) return columns;
  columns.set(start, 0);

  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  const edges = [...view.edges].toSorted(
    (left, right) => comparePaths(left.from, right.from) || comparePaths(left.to, right.to),
  );
  for (const edge of edges) {
    const tos = outgoing.get(edge.from);
    if (tos) tos.push(edge.to);
    else outgoing.set(edge.from, [edge.to]);
    const froms = incoming.get(edge.to);
    if (froms) froms.push(edge.from);
    else incoming.set(edge.to, [edge.from]);
  }

  const queue = [start];
  while (queue.length > 0) {
    const path = queue.shift()!;
    const column = columns.get(path)!;
    for (const target of outgoing.get(path) ?? []) {
      if (columns.has(target)) continue;
      columns.set(target, column + 1);
      queue.push(target);
    }
    for (const source of incoming.get(path) ?? []) {
      if (columns.has(source)) continue;
      columns.set(source, column - 1);
      queue.push(source);
    }
  }

  for (const node of view.nodes) {
    if (!columns.has(node.path)) columns.set(node.path, 0);
  }
  return columns;
}

function layoutLocal(
  view: ReferenceGraphView,
  viewportWidth: number,
  viewportHeight: number,
  centerPath: string | null,
): ReferenceGraphLayout {
  const columns = layerColumns(view, centerPath);
  const { widest } = columnMetrics(view.nodes);
  const columnPitch = Math.max(MIN_COLUMN_PITCH, widest + LAYER_GAP_X);

  const byColumn = new Map<number, ReferenceGraphViewNode[]>();
  for (const node of view.nodes) {
    const column = columns.get(node.path) ?? 0;
    const bucket = byColumn.get(column);
    if (bucket) bucket.push(node);
    else byColumn.set(column, [node]);
  }
  for (const bucket of byColumn.values()) {
    bucket.sort((left, right) => {
      const leftCenter = left.path === centerPath ? 0 : 1;
      const rightCenter = right.path === centerPath ? 0 : 1;
      return leftCenter - rightCenter || comparePaths(left.path, right.path);
    });
  }

  const sortedColumns = [...byColumn.keys()].toSorted((left, right) => left - right);
  const minColumn = sortedColumns[0] ?? 0;
  const maxColumn = sortedColumns.at(-1) ?? 0;
  const maxRows = Math.max(1, ...[...byColumn.values()].map((bucket) => bucket.length));
  const height = Math.max(viewportHeight, maxRows * LAYER_ROW_HEIGHT + CANVAS_PADDING * 2);
  const width = Math.max(
    viewportWidth,
    (maxColumn - minColumn + 1) * columnPitch + CANVAS_PADDING * 2,
  );

  const positions: ReferenceGraphLayoutNode[] = [];
  // 整块分层图水平居中：宽窗口里不会贴在左边缘，窄窗口仍保留最小留白。
  const spanWidth = (maxColumn - minColumn + 1) * columnPitch;
  const originX = (width - spanWidth) / 2;
  for (const column of sortedColumns) {
    const bucket = byColumn.get(column)!;
    const columnHeight = bucket.length * LAYER_ROW_HEIGHT;
    const startY = (height - columnHeight) / 2;
    bucket.forEach((node, index) => {
      positions.push({
        path: node.path,
        x: originX + (column - minColumn) * columnPitch + columnPitch / 2,
        y: startY + index * LAYER_ROW_HEIGHT + LAYER_ROW_HEIGHT / 2,
      });
    });
  }

  return {
    nodes: positions.toSorted((left, right) => comparePaths(left.path, right.path)),
    width,
    height,
  };
}

/**
 * 计算图谱坐标。
 *
 * `view.nodes` 为空时原样返回视口尺寸与空坐标表。
 */
export function layoutReferenceGraph(
  view: ReferenceGraphView,
  options: ReferenceGraphLayoutOptions,
): ReferenceGraphLayout {
  const viewportWidth = sanitizeSize(options.width);
  const viewportHeight = sanitizeSize(options.height);
  if (view.nodes.length === 0) {
    return { nodes: [], width: viewportWidth, height: viewportHeight };
  }

  return view.mode === "overview" && view.centerPath === null
    ? layoutOverview(view, viewportWidth, viewportHeight)
    : layoutLocal(view, viewportWidth, viewportHeight, view.centerPath);
}
