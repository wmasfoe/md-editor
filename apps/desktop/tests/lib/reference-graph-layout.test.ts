/**
 * @file reference-graph-layout.test.ts
 * @description 径向布局的确定性契约：中心居中、同 depth 同环、同环按 path 稳定排序、
 * 画布尺寸装得下所有坐标，且宽度变化只重算布局（不依赖随机数或历史状态）。
 */
import { describe, expect, it } from "vitest";
import type {
  ReferenceGraphView,
  ReferenceGraphViewNode,
} from "../../src/lib/reference-graph-view";
import { layoutReferenceGraph } from "../../src/lib/reference-graph-layout";

const A = "/ws/a.md";
const B = "/ws/b.md";
const C = "/ws/c.md";
const D = "/ws/d.md";
const E = "/ws/e.md";

function createNode(path: string, depth: number, isCenter = false): ReferenceGraphViewNode {
  return {
    path,
    name: path.split("/").pop() ?? path,
    depth,
    isCenter,
    isIsolated: false,
    incomingCount: 0,
    outgoingCount: 0,
  };
}

/** 局部图：中心 A(0)，B(1)，C/D/E(2)。 */
const LOCAL_VIEW: ReferenceGraphView = {
  mode: "local",
  centerPath: A,
  nodes: [
    createNode(A, 0, true),
    createNode(B, 1),
    createNode(C, 2),
    createNode(D, 2),
    createNode(E, 2),
  ],
  edges: [],
};

/** 总览：没有中心，所有节点都是 depth 0。 */
const OVERVIEW_VIEW: ReferenceGraphView = {
  mode: "overview",
  centerPath: null,
  nodes: [createNode(A, 0), createNode(B, 0), createNode(C, 0), createNode(D, 0), createNode(E, 0)],
  edges: [],
};

function positionOf(
  layout: ReturnType<typeof layoutReferenceGraph>,
  path: string,
): { x: number; y: number } {
  const found = layout.nodes.find((entry) => entry.path === path);
  if (!found) throw new Error(`missing layout node: ${path}`);
  return { x: found.x, y: found.y };
}

function radiusFrom(center: { x: number; y: number }, point: { x: number; y: number }): number {
  return Math.hypot(point.x - center.x, point.y - center.y);
}

describe("layoutReferenceGraph 确定性", () => {
  it("同一输入得到完全相同的坐标与画布尺寸", () => {
    const first = layoutReferenceGraph(LOCAL_VIEW, { width: 320, height: 320 });
    const second = layoutReferenceGraph(LOCAL_VIEW, { width: 320, height: 320 });

    expect(second).toEqual(first);
    expect(first.nodes.map((entry) => entry.path)).toEqual([A, B, C, D, E]);
  });

  it("宽度变化只重算：宽视口下画布等于视口，中心仍在正中", () => {
    const narrow = layoutReferenceGraph(LOCAL_VIEW, { width: 240, height: 320 });
    const wide = layoutReferenceGraph(LOCAL_VIEW, { width: 900, height: 320 });

    expect(wide.width).toBe(900);
    expect(wide.width).toBeGreaterThan(narrow.width);
    expect(positionOf(wide, A)).toEqual({ x: 450, y: wide.height / 2 });
  });
});

describe("layoutReferenceGraph 环半径", () => {
  it("中心在画布中心，同 depth 同半径，depth 越大半径越大", () => {
    const layout = layoutReferenceGraph(LOCAL_VIEW, { width: 320, height: 320 });
    const center = positionOf(layout, A);

    expect(center).toEqual({ x: layout.width / 2, y: layout.height / 2 });

    const firstRing = radiusFrom(center, positionOf(layout, B));
    const secondRing = [C, D, E].map((path) => radiusFrom(center, positionOf(layout, path)));

    expect(firstRing).toBeGreaterThan(0);
    // 坐标保留两位小数，环半径只允许在这种量化误差内浮动。
    for (const radius of secondRing) expect(radius).toBeCloseTo(secondRing[0]!, 1);
    expect(secondRing[0]).toBeGreaterThan(firstRing);
  });

  it("同一环按 path 排序，第一个节点固定在正上方", () => {
    const layout = layoutReferenceGraph(LOCAL_VIEW, { width: 320, height: 320 });
    const center = positionOf(layout, A);

    // depth 2 环上 C、D、E 依次相隔 120°：C 在正上方（-90°），D 落在右侧，E 落在左侧。
    expect(positionOf(layout, C).x).toBe(center.x);
    expect(positionOf(layout, C).y).toBeLessThan(center.y);
    expect(positionOf(layout, D).x).toBeGreaterThan(center.x);
    expect(positionOf(layout, E).x).toBeLessThan(center.x);
  });

  it("总览没有中心：所有节点从第一环开始，不会叠在圆心", () => {
    const layout = layoutReferenceGraph(OVERVIEW_VIEW, { width: 320, height: 320 });
    const center = { x: layout.width / 2, y: layout.height / 2 };
    const points = layout.nodes.map((entry) => `${entry.x},${entry.y}`);

    expect(new Set(points).size).toBe(OVERVIEW_VIEW.nodes.length);
    for (const entry of layout.nodes) {
      expect(radiusFrom(center, entry)).toBeGreaterThan(0);
    }
  });
});

describe("layoutReferenceGraph 画布尺寸", () => {
  it("坐标永远落在画布内，画布不小于视口", () => {
    for (const view of [LOCAL_VIEW, OVERVIEW_VIEW]) {
      const layout = layoutReferenceGraph(view, { width: 220, height: 260 });
      expect(layout.width).toBeGreaterThanOrEqual(220);
      expect(layout.height).toBeGreaterThanOrEqual(260);
      for (const entry of layout.nodes) {
        expect(entry.x).toBeGreaterThanOrEqual(0);
        expect(entry.y).toBeGreaterThanOrEqual(0);
        expect(entry.x).toBeLessThanOrEqual(layout.width);
        expect(entry.y).toBeLessThanOrEqual(layout.height);
      }
    }
  });

  it("空视图返回视口尺寸与空坐标表", () => {
    const layout = layoutReferenceGraph(
      { mode: "local", centerPath: null, nodes: [], edges: [] },
      { width: 260, height: 300 },
    );

    expect(layout).toEqual({ nodes: [], width: 260, height: 300 });
  });

  it("spaces overview nodes far enough apart to stay clickable", () => {
    const nodes = Array.from({ length: 12 }, (_, index) => ({
      path: `/ws/doc-${index}.md`,
      name: `doc-${index}.md`,
      depth: 0,
      isCenter: false,
      isIsolated: true,
      incomingCount: 0,
      outgoingCount: 0,
    }));
    const layout = layoutReferenceGraph(
      { mode: "overview", centerPath: null, nodes, edges: [] },
      { width: 272, height: 480 },
    );

    let closest = Number.POSITIVE_INFINITY;
    for (let left = 0; left < layout.nodes.length; left += 1) {
      for (let right = left + 1; right < layout.nodes.length; right += 1) {
        const a = layout.nodes[left]!;
        const b = layout.nodes[right]!;
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    // 节点点击框约 120 × 52；中心距低于 100 px 时相邻文件名会叠在一起。
    expect(closest).toBeGreaterThan(100);
  });

  it("keeps eight overview nodes apart in every direction", () => {
    const nodes = Array.from({ length: 8 }, (_, index) => ({
      path: `/ws/doc-${index}.md`,
      name: `doc-${index}.md`,
      depth: 0,
      isCenter: false,
      isIsolated: true,
      incomingCount: 0,
      outgoingCount: 0,
    }));
    const layout = layoutReferenceGraph(
      { mode: "overview", centerPath: null, nodes, edges: [] },
      { width: 272, height: 480 },
    );

    let closest = Number.POSITIVE_INFINITY;
    for (let left = 0; left < layout.nodes.length; left += 1) {
      for (let right = left + 1; right < layout.nodes.length; right += 1) {
        const a = layout.nodes[left]!;
        const b = layout.nodes[right]!;
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    // 节点框 120 × 52，对角线约 130.8：中心距低于它就可能在某个方向重叠。
    expect(closest).toBeGreaterThan(130);
  });

  it("keeps neighbouring rings far enough apart to avoid cross-ring overlap", () => {
    const ring0 = {
      path: "/ws/center.md",
      name: "center.md",
      depth: 0,
      isCenter: true,
      isIsolated: false,
      incomingCount: 0,
      outgoingCount: 0,
    };
    const ring1 = Array.from({ length: 9 }, (_, index) => ({
      path: `/ws/a-${index}.md`,
      name: `a-${index}.md`,
      depth: 1,
      isCenter: false,
      isIsolated: false,
      incomingCount: 1,
      outgoingCount: 0,
    }));
    const ring2 = {
      path: "/ws/b-0.md",
      name: "b-0.md",
      depth: 2,
      isCenter: false,
      isIsolated: false,
      incomingCount: 1,
      outgoingCount: 0,
    };
    const layout = layoutReferenceGraph(
      {
        mode: "local",
        centerPath: ring0.path,
        nodes: [ring0, ...ring1, ring2],
        edges: [],
      },
      { width: 272, height: 480 },
    );

    const center = layout.nodes.find((node) => node.path === ring0.path)!;
    const radius = (path: string) => {
      const node = layout.nodes.find((candidate) => candidate.path === path)!;
      return Math.hypot(node.x - center.x, node.y - center.y);
    };
    const innerRadius = radius("/ws/a-0.md");
    const outerRadius = radius("/ws/b-0.md");
    // 环间距不得小于节点框高度 52，否则两环节点会叠在一起。
    expect(outerRadius - innerRadius).toBeGreaterThanOrEqual(52);
  });

  it("keeps four inner and four outer nodes from intersecting", () => {
    const center = {
      path: "/ws/center.md",
      name: "center.md",
      depth: 0,
      isCenter: true,
      isIsolated: false,
      incomingCount: 0,
      outgoingCount: 0,
    };
    const inner = Array.from({ length: 4 }, (_, index) => ({
      path: `/ws/in-${index}.md`,
      name: `in-${index}.md`,
      depth: 1,
      isCenter: false,
      isIsolated: false,
      incomingCount: 1,
      outgoingCount: 0,
    }));
    const outer = Array.from({ length: 4 }, (_, index) => ({
      path: `/ws/out-${index}.md`,
      name: `out-${index}.md`,
      depth: 2,
      isCenter: false,
      isIsolated: false,
      incomingCount: 1,
      outgoingCount: 0,
    }));
    const layout = layoutReferenceGraph(
      {
        mode: "local",
        centerPath: center.path,
        nodes: [center, ...inner, ...outer],
        edges: [],
      },
      { width: 272, height: 480 },
    );

    // 节点框 120 × 52：任意两个节点的轴对齐矩形都不得相交。
    const boxes = layout.nodes.map((node) => ({
      path: node.path,
      left: node.x - 60,
      right: node.x + 60,
      top: node.y - 26,
      bottom: node.y + 26,
    }));
    const overlaps: string[] = [];
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const a = boxes[left]!;
        const b = boxes[right]!;
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
          overlaps.push(`${a.path} ∩ ${b.path}`);
        }
      }
    }
    expect(overlaps).toEqual([]);
  });
});
