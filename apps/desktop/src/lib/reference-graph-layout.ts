/**
 * @file reference-graph-layout.ts
 * @description 视图模型 → 画布坐标（纯函数，无随机数，同样输入必得同样输出）。
 *
 * 布局是确定性的径向同心环：
 * - depth 0 且只有一个节点时它独占画布中心（半径 0）；
 * - 其余按 depth 分环，环半径取 `depth × RING_GAP` 与该环节点数所需最小半径（弧长 132 px/节点）的较大者，
 *   同环节点按 path 升序从正上方开始均分；
 * - 总览没有中心（多个 depth 0 节点），此时所有节点从第一环开始，避免叠在圆心。
 *
 * 画布尺寸取「宿主给的视口」与「装得下最外环 + 节点留白」的较大者，因此坐标永远落在
 * `[0, width] × [0, height]` 内；容器变宽/变窄只需重新调用一次，无需保存任何状态。
 */

import type { ReferenceGraphView } from "./reference-graph-view";

/** 相邻环之间的基准半径差（px）：必须 ≥ 节点框对角线，否则跨环节点会相交。 */
const RING_GAP = 140;
/** 最外环之外留给节点方框与标签的留白（px）。 */
const RING_PADDING = 64;
/** 唯一的中心节点：半径 0，坐标即画布中心。 */
const CENTER_RING = 0;
/**
 * 节点点击框的对角线（px）。
 *
 * 节点框约 120 × 52，键要对角线长度才能保证**任意方向**相邻节点都不相交——按弧长算会让
 * 8 个节点时弦长只有 129 px，横向够、纵向不够。
 */
const NODE_BOX_DIAGONAL = 132;

/** 相邻两环之间的最小径向间距（px）：按对角线留，跨环才不会相交。 */
const RING_SPACING = 140;

/** 让 `count` 个节点在同一环上互不重叠所需的最小半径（弦长 ≥ 对角线）。 */
function ringRadiusForCount(count: number): number {
  if (count <= 1) return 0;
  return NODE_BOX_DIAGONAL / 2 / Math.sin(Math.PI / count);
}

export interface ReferenceGraphLayoutOptions {
  /** 宿主提供的视口宽度（侧栏容器实测宽度）。 */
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
}

function sanitizeSize(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 保留两位小数：避免浮点尾数让「同样输入、同样输出」的断言变脆。 */
function roundCoordinate(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function comparePaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** 按 depth 分组，组内按 path 排序（同环顺序的唯一决定因素）。 */
function groupByDepth(view: ReferenceGraphView): Map<number, string[]> {
  const rings = new Map<number, string[]>();
  for (const node of view.nodes) {
    const ring = rings.get(node.depth);
    if (ring) ring.push(node.path);
    else rings.set(node.depth, [node.path]);
  }
  for (const ring of rings.values()) ring.sort(comparePaths);
  return rings;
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

  const rings = groupByDepth(view);
  const shallowest = Math.min(...rings.keys());
  // 只有一个 depth 0 节点时它才是「中心」；总览的多个 depth 0 节点整体外推一环。
  const hasCenter = shallowest === 0 && (rings.get(0)?.length ?? 0) === 1;
  const ringOffset = hasCenter ? 0 : 1;
  const ringIndexOf = (depth: number): number => depth + ringOffset;

  // 环半径由三件事共同决定：基准间距、同环节点数（弦长 ≥ 节点框对角线）、上一环的半径
  // （跨环径向间距 ≥ 节点框高度）。逐环累加才能同时避免同环与跨环重叠。
  const sortedRings = [...rings.entries()].toSorted(([left], [right]) => left - right);
  const radiusByRing = new Map<number, number>();
  let previousRadius = -RING_SPACING;
  for (const [depth, paths] of sortedRings) {
    const ring = ringIndexOf(depth);
    const count = paths.length;
    const baseline = ring === CENTER_RING ? ringRadiusForCount(count) : ring * RING_GAP;
    const required = Math.max(baseline, ringRadiusForCount(count), previousRadius + RING_SPACING);
    radiusByRing.set(ring, required);
    previousRadius = required;
  }
  const radiusFor = (ring: number): number => radiusByRing.get(ring) ?? 0;
  const outermostRadius = Math.max(...radiusByRing.values(), 0);
  const needed = Math.max(outermostRadius + RING_PADDING, 0) * 2;

  const width = Math.max(viewportWidth, needed);
  const height = Math.max(viewportHeight, needed);
  const centerX = width / 2;
  const centerY = height / 2;

  const positions: ReferenceGraphLayoutNode[] = [];
  for (const [depth, paths] of sortedRings) {
    const ring = ringIndexOf(depth);
    const radius = radiusFor(ring);
    const step = (Math.PI * 2) / paths.length;
    paths.forEach((path, index) => {
      // 从正上方（-90°）顺时针均分，第一个节点永远落在同一位置。
      const angle = -Math.PI / 2 + index * step;
      positions.push({
        path,
        x: roundCoordinate(centerX + radius * Math.cos(angle)),
        y: roundCoordinate(centerY + radius * Math.sin(angle)),
      });
    });
  }

  return {
    nodes: positions.toSorted((left, right) => comparePaths(left.path, right.path)),
    width,
    height,
  };
}
