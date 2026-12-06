/**
 * @file reference-graph-view.test.ts
 * @description 引用索引 → 图谱视图模型的契约：总览含孤立节点、局部图一跳、展开多跳、环复用、
 * 同对文档多处引用合并计数，以及稳定排序与「中心不在工作区」的降级。
 *
 * 夹具固定为 A→B、C→B、B→D、E 仅引用图片（E 没有任何文档连线，必须是孤立节点）。
 */
import { describe, expect, it } from "vitest";
import { extractMarkdownReferences } from "@md-editor/editor";
import { buildReferenceIndex } from "../../src/app/references/reference-index";
import type { ReferenceIndex } from "../../src/app/references/reference-index";
import { buildReferenceGraphView } from "../../src/lib/reference-graph-view";

const WORKSPACE_ROOT = "/ws";

const A = `${WORKSPACE_ROOT}/a.md`;
const B = `${WORKSPACE_ROOT}/b.md`;
const C = `${WORKSPACE_ROOT}/c.md`;
const D = `${WORKSPACE_ROOT}/d.md`;
const E = `${WORKSPACE_ROOT}/e.md`;

const WORKSPACE_FILES: Readonly<Record<string, string>> = {
  [A]: "[b](./b.md)",
  [B]: "[d](./d.md)",
  [C]: "[b](./b.md)",
  [D]: "# d\n\n没有引用。",
  [E]: "![pic](./pic.png)",
};

function createIndex(files: Readonly<Record<string, string>> = WORKSPACE_FILES): ReferenceIndex {
  return buildReferenceIndex(
    Object.entries(files).map(([path, markdown]) => ({
      path,
      markdown,
      references: extractMarkdownReferences(markdown),
      source: "disk" as const,
    })),
    { workspaceRoot: WORKSPACE_ROOT },
  );
}

function pathsOf(view: ReturnType<typeof buildReferenceGraphView>): string[] {
  return view.nodes.map((node) => `${node.path}@${node.depth}`);
}

function edgePairs(view: ReturnType<typeof buildReferenceGraphView>): string[] {
  return view.edges.map((edge) => `${edge.from}->${edge.to}`);
}

describe("buildReferenceGraphView 工作区总览", () => {
  it("包含全部 Markdown（含只引用图片的孤立节点），边来自索引", () => {
    const view = buildReferenceGraphView({ index: createIndex(), mode: "overview" });

    expect(view.mode).toBe("overview");
    expect(view.centerPath).toBeNull();
    expect(view.nodes.map((node) => node.path)).toEqual([A, B, C, D, E]);
    expect(view.nodes.every((node) => node.depth === 0 && !node.isCenter)).toBe(true);
    expect(edgePairs(view)).toEqual([`${A}->${B}`, `${B}->${D}`, `${C}->${B}`]);
  });

  it("孤立节点只引用图片时仍留一个节点，但不产生边", () => {
    const view = buildReferenceGraphView({ index: createIndex(), mode: "overview" });
    const isolated = view.nodes.find((node) => node.path === E);

    expect(isolated?.isIsolated).toBe(true);
    expect(isolated?.incomingCount).toBe(0);
    expect(isolated?.outgoingCount).toBe(0);
    expect(view.edges.some((edge) => edge.from === E || edge.to === E)).toBe(false);
  });

  it("节点计数按文档去重（B 被 A、C 引用，自己引用 D）", () => {
    const view = buildReferenceGraphView({ index: createIndex(), mode: "overview" });
    const b = view.nodes.find((node) => node.path === B);

    expect(b?.incomingCount).toBe(2);
    expect(b?.outgoingCount).toBe(1);
    expect(b?.isIsolated).toBe(false);
  });

  it("同一对文档的多处引用合并成一条边并累加计数", () => {
    const index = createIndex({
      [A]: "[b](./b.md) 与 [b 再来一次](./b.md)",
      [B]: "# b",
    });
    const view = buildReferenceGraphView({ index, mode: "overview" });

    expect(view.edges).toHaveLength(1);
    expect(view.edges[0]?.from).toBe(A);
    expect(view.edges[0]?.to).toBe(B);
    expect(view.edges[0]?.count).toBe(2);
    expect(view.edges[0]?.locations).toHaveLength(2);
  });
});

describe("buildReferenceGraphView 局部图", () => {
  it("中心 depth 0，出链与入链都在 depth 1，其余文档不入图", () => {
    const view = buildReferenceGraphView({ index: createIndex(), mode: "local", centerPath: A });

    expect(view.mode).toBe("local");
    expect(view.centerPath).toBe(A);
    expect(pathsOf(view)).toEqual([`${A}@0`, `${B}@1`]);
    expect(view.nodes[0]?.isCenter).toBe(true);
    expect(edgePairs(view)).toEqual([`${A}->${B}`]);
  });

  it("展开 B 后把 C、D 带进 depth 2，并新增 C→B 与 B→D", () => {
    const view = buildReferenceGraphView({
      index: createIndex(),
      mode: "local",
      centerPath: A,
      expandedPaths: [B],
    });

    expect(pathsOf(view)).toEqual([`${A}@0`, `${B}@1`, `${C}@2`, `${D}@2`]);
    expect(view.nodes.filter((node) => node.isCenter).map((node) => node.path)).toEqual([A]);
    expect(edgePairs(view)).toEqual([`${A}->${B}`, `${B}->${D}`, `${C}->${B}`]);
  });

  it("环上反复展开只复用同一个节点，不产生副本", () => {
    const cyclic = createIndex({ [A]: "[b](./b.md)", [B]: "[a](./a.md)" });
    const view = buildReferenceGraphView({
      index: cyclic,
      mode: "local",
      centerPath: A,
      expandedPaths: [B, A, B],
    });

    expect(pathsOf(view)).toEqual([`${A}@0`, `${B}@1`]);
    expect(edgePairs(view)).toEqual([`${A}->${B}`, `${B}->${A}`]);
  });

  it("未展开的邻居只是显示：它的其它关系不进入视图", () => {
    const view = buildReferenceGraphView({ index: createIndex(), mode: "local", centerPath: D });

    // D 只有入链 B→D；B 未展开，所以 A、C 与 B→D 之外的边都不该出现。
    expect(pathsOf(view)).toEqual([`${D}@0`, `${B}@1`]);
    expect(edgePairs(view)).toEqual([`${B}->${D}`]);
  });

  it("中心不在工作区文档集合里时降级为空视图", () => {
    const view = buildReferenceGraphView({
      index: createIndex(),
      mode: "local",
      centerPath: `${WORKSPACE_ROOT}/missing.md`,
    });

    expect(view.centerPath).toBeNull();
    expect(view.nodes).toEqual([]);
    expect(view.edges).toEqual([]);
  });
});
