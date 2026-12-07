/**
 * @file reference-graph-layout.test.ts
 * @description 两种布局的确定性契约：
 * - 总览按目录分组成网格（列数随视口、组内按 path 排序、组标题锚点）；
 * - 局部图按引用方向分层（出链向右、入链向左、同层纵向居中）；
 * - 任意两个节点框不相交、坐标落在画布内、画布不小于视口、同输入同输出。
 */
import { describe, expect, it } from "vitest";
import { GRAPH_NODE_HEIGHT, graphNodeWidth } from "../../src/lib/reference-graph-node-size";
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

function edge(from: string, to: string) {
  return {
    from,
    to,
    count: 1,
    locations: [],
  };
}

/** 局部图：A 是中心，A→B，C→B，B→D；E 与中心无连线（兜底列）。 */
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
  edges: [edge(A, B), edge(C, B), edge(B, D)],
};

/** 总览：工作区根 ws 下有两个文件夹，docs 里还有一层 guides。 */
const OVERVIEW_VIEW: ReferenceGraphView = {
  mode: "overview",
  centerPath: null,
  nodes: [
    { ...createNode("/ws/docs/a.md", 0), name: "a.md" },
    { ...createNode("/ws/docs/b.md", 0), name: "b.md" },
    { ...createNode("/ws/docs/guides/x.md", 0), name: "x.md" },
    { ...createNode("/ws/notes/idea.md", 0), name: "idea.md" },
    { ...createNode("/ws/root.md", 0), name: "root.md" },
  ],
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

/** 每个节点的轴对齐框（宽度按胶囊估算），用于证明任意两个框不相交。 */
function boxes(
  layout: ReturnType<typeof layoutReferenceGraph>,
  view: ReferenceGraphView,
): { path: string; left: number; right: number; top: number; bottom: number }[] {
  const nameByPath = new Map(view.nodes.map((node) => [node.path, node.name]));
  return layout.nodes.map((node) => {
    const width = graphNodeWidth(nameByPath.get(node.path) ?? node.path);
    return {
      path: node.path,
      left: node.x - width / 2,
      right: node.x + width / 2,
      top: node.y - GRAPH_NODE_HEIGHT / 2,
      bottom: node.y + GRAPH_NODE_HEIGHT / 2,
    };
  });
}

function overlappingPairs(
  layout: ReturnType<typeof layoutReferenceGraph>,
  view: ReferenceGraphView,
): string[] {
  const entries = boxes(layout, view);
  const overlaps: string[] = [];
  for (let left = 0; left < entries.length; left += 1) {
    for (let right = left + 1; right < entries.length; right += 1) {
      const a = entries[left]!;
      const b = entries[right]!;
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
        overlaps.push(`${a.path} ∩ ${b.path}`);
      }
    }
  }
  return overlaps;
}

describe("layoutReferenceGraph 确定性", () => {
  it("同一输入得到完全相同的坐标、分组与画布尺寸", () => {
    for (const view of [LOCAL_VIEW, OVERVIEW_VIEW]) {
      const first = layoutReferenceGraph(view, { width: 320, height: 320 });
      const second = layoutReferenceGraph(view, { width: 320, height: 320 });
      expect(second).toEqual(first);
    }
    expect(
      layoutReferenceGraph(LOCAL_VIEW, { width: 320, height: 320 }).nodes.map((node) => node.path),
    ).toEqual([A, B, C, D, E]);
  });

  it("节点永远不重叠，坐标落在画布内，画布不小于视口", () => {
    for (const view of [LOCAL_VIEW, OVERVIEW_VIEW]) {
      for (const viewport of [
        { width: 0, height: 0 },
        { width: 220, height: 260 },
        { width: 272, height: 480 },
        { width: 900, height: 700 },
      ]) {
        const layout = layoutReferenceGraph(view, viewport);
        expect(overlappingPairs(layout, view)).toEqual([]);
        expect(layout.width).toBeGreaterThanOrEqual(viewport.width);
        expect(layout.height).toBeGreaterThanOrEqual(viewport.height);
        for (const entry of layout.nodes) {
          expect(entry.x).toBeGreaterThanOrEqual(0);
          expect(entry.y).toBeGreaterThanOrEqual(0);
          expect(entry.x).toBeLessThanOrEqual(layout.width);
          expect(entry.y).toBeLessThanOrEqual(layout.height);
        }
      }
    }
  });
});

describe("局部图按引用方向分层", () => {
  it("中心在最左列，出链逐列向右、入链在同列或左侧", () => {
    const layout = layoutReferenceGraph(LOCAL_VIEW, { width: 900, height: 600 });
    const center = positionOf(layout, A);

    // A→B 与 B→D：每一跳都向右一列。
    const b = positionOf(layout, B);
    const d = positionOf(layout, D);
    expect(b.x).toBeGreaterThan(center.x);
    expect(d.x).toBeGreaterThan(b.x);

    // C→B 是入链：C 位于 B 左侧（与中心同列，纵向错开）。
    const c = positionOf(layout, C);
    expect(c.x).toBeLessThan(b.x);
    expect(c.x).toBe(center.x);
    expect(c.y).not.toBe(center.y);

    // 同一列的节点 x 相同、纵向均匀分开。
    expect(Math.abs(c.x - center.x)).toBeLessThan(0.01);
    expect(Math.abs(c.y - center.y)).toBeGreaterThan(GRAPH_NODE_HEIGHT);
  });

  it("同列按 path 稳定排序，中心排在所在列的第一位", () => {
    const layout = layoutReferenceGraph(LOCAL_VIEW, { width: 480, height: 640 });
    const firstColumn = layout.nodes
      .filter((node) => node.path === A || node.path === C || node.path === E)
      .toSorted((left, right) => left.y - right.y);

    expect(firstColumn.map((node) => node.path)).toEqual([A, C, E]);
  });

  it("宽视口下画布等于视口，图在垂直方向居中", () => {
    const layout = layoutReferenceGraph(LOCAL_VIEW, { width: 900, height: 700 });
    expect(layout.width).toBe(900);
    const ys = layout.nodes.map((node) => node.y);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    expect((top + bottom) / 2).toBeCloseTo(layout.height / 2, 0);
  });
});

describe("总览按文件夹圆环聚类", () => {
  it("每个文件夹一个圆圈：工作区根最外层，子文件夹逐层嵌套", () => {
    const layout = layoutReferenceGraph(OVERVIEW_VIEW, { width: 900, height: 700 });
    const clusters = layout.clusters ?? [];
    const labels = clusters.map((cluster) => cluster.label);
    expect(labels).toContain("ws");
    expect(labels).toContain("docs");
    expect(labels).toContain("guides");
    expect(labels).toContain("notes");
    expect(clusters.find((cluster) => cluster.key === "/ws")?.depth).toBe(0);
    expect(clusters.find((cluster) => cluster.key === "/ws/docs")?.depth).toBe(1);
    expect(clusters.find((cluster) => cluster.key === "/ws/docs/guides")?.depth).toBe(2);
  });

  it("父圆完整包住子圆，根圆包住全部节点", () => {
    const layout = layoutReferenceGraph(OVERVIEW_VIEW, { width: 900, height: 700 });
    const clusters = layout.clusters ?? [];
    const root = clusters.find((cluster) => cluster.depth === 0)!;
    const docs = clusters.find((cluster) => cluster.key === "/ws/docs")!;
    const guides = clusters.find((cluster) => cluster.key === "/ws/docs/guides")!;

    expect(Math.hypot(guides.x - docs.x, guides.y - docs.y) + guides.radius).toBeLessThanOrEqual(
      docs.radius + 0.5,
    );
    for (const cluster of clusters) {
      expect(
        Math.hypot(cluster.x - root.x, cluster.y - root.y) + cluster.radius,
      ).toBeLessThanOrEqual(root.radius + 0.5);
    }
    // 每个节点都落在最内层的那个圆里。
    for (const node of layout.nodes) {
      const innermost = clusters
        .filter(
          (cluster) => Math.hypot(node.x - cluster.x, node.y - cluster.y) <= cluster.radius + 0.5,
        )
        .toSorted((left, right) => right.depth - left.depth)[0];
      expect(innermost, `${node.path} must be inside a folder circle`).toBeDefined();
    }
  });

  it("同一文件夹内的节点按 path 填充，不因视口变宽而重叠", () => {
    for (const viewport of [
      { width: 272, height: 480 },
      { width: 1200, height: 800 },
    ]) {
      const layout = layoutReferenceGraph(OVERVIEW_VIEW, viewport);
      expect(overlappingPairs(layout, OVERVIEW_VIEW)).toEqual([]);
      expect(layout.width).toBeGreaterThanOrEqual(viewport.width);
      expect(layout.height).toBeGreaterThanOrEqual(viewport.height);
    }
  });

  it("12 个节点的窄总览也保持可点击间距", () => {
    const nodes = Array.from({ length: 12 }, (_, index) => ({
      path: "/ws/docs/doc-" + index + ".md",
      name: "doc-" + index + ".md",
      depth: 0,
      isCenter: false,
      isIsolated: true,
      incomingCount: 0,
      outgoingCount: 0,
    }));
    const view: ReferenceGraphView = { mode: "overview", centerPath: null, nodes, edges: [] };
    const layout = layoutReferenceGraph(view, { width: 272, height: 480 });

    expect(overlappingPairs(layout, view)).toEqual([]);
    let closest = Number.POSITIVE_INFINITY;
    for (let left = 0; left < layout.nodes.length; left += 1) {
      for (let right = left + 1; right < layout.nodes.length; right += 1) {
        const a = layout.nodes[left]!;
        const b = layout.nodes[right]!;
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    expect(closest).toBeGreaterThanOrEqual(40);
  });
});

describe("总览规模", () => {
  it("300 篇文档、三层文件夹仍然不重叠且父子圆完整包含", () => {
    const nodes = [
      ...Array.from({ length: 120 }, (_, index) => ({
        path: `/ws/a/doc-${String(index).padStart(3, "0")}-with-a-long-name.md`,
        name: `doc-${String(index).padStart(3, "0")}-with-a-long-name.md`,
        depth: 0,
        isCenter: false,
        isIsolated: true,
        incomingCount: 0,
        outgoingCount: 0,
      })),
      ...Array.from({ length: 120 }, (_, index) => ({
        path: `/ws/b/archive/doc-${String(index).padStart(3, "0")}.md`,
        name: `doc-${String(index).padStart(3, "0")}.md`,
        depth: 0,
        isCenter: false,
        isIsolated: true,
        incomingCount: 0,
        outgoingCount: 0,
      })),
      ...Array.from({ length: 60 }, (_, index) => ({
        path: `/ws/c/doc-${String(index).padStart(3, "0")}.md`,
        name: `doc-${String(index).padStart(3, "0")}.md`,
        depth: 0,
        isCenter: false,
        isIsolated: true,
        incomingCount: 0,
        outgoingCount: 0,
      })),
    ];
    const view: ReferenceGraphView = { mode: "overview", centerPath: null, nodes, edges: [] };
    const layout = layoutReferenceGraph(view, { width: 900, height: 700 });

    expect(layout.nodes).toHaveLength(300);
    expect(overlappingPairs(layout, view)).toEqual([]);

    const clusters = layout.clusters ?? [];
    const root = clusters.find((cluster) => cluster.depth === 0)!;
    const archive = clusters.find((cluster) => cluster.key === "/ws/b/archive")!;
    const folderB = clusters.find((cluster) => cluster.key === "/ws/b")!;
    expect(archive.depth).toBe(2);
    expect(
      Math.hypot(archive.x - folderB.x, archive.y - folderB.y) + archive.radius,
    ).toBeLessThanOrEqual(folderB.radius + 0.5);
    for (const cluster of clusters) {
      expect(
        Math.hypot(cluster.x - root.x, cluster.y - root.y) + cluster.radius,
      ).toBeLessThanOrEqual(root.radius + 0.5);
    }
    // 每个节点都落在某个文件夹圆内。
    for (const node of layout.nodes) {
      expect(
        clusters.some(
          (cluster) => Math.hypot(node.x - cluster.x, node.y - cluster.y) <= cluster.radius + 0.5,
        ),
      ).toBe(true);
    }
  });
});

describe("layoutReferenceGraph 空视图", () => {
  it("空视图返回视口尺寸与空坐标表", () => {
    const layout = layoutReferenceGraph(
      { mode: "local", centerPath: null, nodes: [], edges: [] },
      { width: 260, height: 300 },
    );

    expect(layout).toEqual({ nodes: [], width: 260, height: 300 });
  });
});
