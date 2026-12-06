/**
 * @file reference-graph-store.test.ts
 * @description 关系视图状态：默认总览、切中心进局部图、展开幂等、收起与回总览的清理语义。
 */
import { describe, expect, it } from "vitest";
import { createReferenceGraphStore } from "../../../src/app/stores/reference-graph-store";

const A = "/ws/a.md";
const B = "/ws/b.md";

describe("reference-graph-store", () => {
  it("默认是工作区总览：没有中心也没有展开集合", () => {
    const store = createReferenceGraphStore();
    const state = store.getState();

    expect(state.mode).toBe("overview");
    expect(state.centerPath).toBeNull();
    expect(state.expandedPaths).toEqual([]);
  });

  it("setCenter 进入局部图并清空上一轮展开", () => {
    const store = createReferenceGraphStore();
    store.getState().expand(A);
    store.getState().setCenter(B);

    const state = store.getState();
    expect(state.mode).toBe("local");
    expect(state.centerPath).toBe(B);
    expect(state.expandedPaths).toEqual([]);
  });

  it("expand 只增不重：同一篇文档重复展开是幂等的", () => {
    const store = createReferenceGraphStore({ mode: "local", centerPath: A });
    store.getState().expand(B);
    const afterFirst = store.getState().expandedPaths;
    store.getState().expand(B);

    expect(store.getState().expandedPaths).toEqual([B]);
    expect(store.getState().expandedPaths).toBe(afterFirst);
  });

  it("collapseAll 只收起展开，保留当前中心", () => {
    const store = createReferenceGraphStore({ mode: "local", centerPath: A, expandedPaths: [B] });
    store.getState().collapseAll();

    expect(store.getState().mode).toBe("local");
    expect(store.getState().centerPath).toBe(A);
    expect(store.getState().expandedPaths).toEqual([]);
  });

  it("selectOverview 清空中心与展开集合", () => {
    const store = createReferenceGraphStore({ mode: "local", centerPath: A, expandedPaths: [B] });
    store.getState().selectOverview();

    const state = store.getState();
    expect(state.mode).toBe("overview");
    expect(state.centerPath).toBeNull();
    expect(state.expandedPaths).toEqual([]);
  });
});
