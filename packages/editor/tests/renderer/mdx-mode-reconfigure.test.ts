import { preloadOptionalModules } from "../../src/module-loader.ts";
import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  markdownRangeIndexField,
  mdxAutoModeFacet,
  mdxModeFacet,
} from "../../src/markdown/range-index.ts";
import { applyMdxMode, mdxModeCompartment } from "../../src/renderer/controller/mdx-mode.ts";
import type { RendererViewAdapter } from "../../src/renderer/types.ts";

/**
 * MDX 模式配置槽的运行时重配语义。
 *
 * 这里用与渲染器同一套「Compartment + 纯配置事务」结构验证：宿主按当前文档判定
 * `mdxMode` 后重配，必须让 range-index 按当前文档重算，同时不产生文档变化、
 * 不进历史、不丢选区。渲染器侧只是把这套结构装进 `controller.setMdxMode`。
 */
beforeAll(async () => {
  // MDX 解析器是懒加载的可选模块：组件记录需要它就绪后才产出。
  await preloadOptionalModules();
});

function createHarness(doc: string, mdx: boolean) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(2),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      history(),
      markdownRangeIndexField,
      mdxModeCompartment.of(mdxModeFacet.of(mdx)),
    ],
  });
  const dispatched: Transaction[] = [];
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec | Transaction) {
      const transaction: Transaction = spec instanceof Transaction ? spec : state.update(spec);
      state = transaction.state;
      dispatched.push(transaction);
    },
  } as unknown as RendererViewAdapter;
  const reconfigure = (enabled: boolean | "auto"): boolean =>
    applyMdxMode(view, enabled, false).status === "applied";
  return { view, dispatched, reconfigure, state: () => state };
}

function mdxNames(state: EditorState): readonly string[] {
  return state
    .field(markdownRangeIndexField)
    .byKind("mdx-jsx")
    .map((record) => record.nodeName);
}

describe("mdx mode runtime reconfigure", () => {
  it("recomputes component records for the current document on both directions", () => {
    const doc = "<Callout>body</Callout>\n\n后文";
    const harness = createHarness(doc, false);
    expect(mdxNames(harness.state())).toEqual([]);

    expect(harness.reconfigure(true)).toBe(true);
    expect(mdxNames(harness.state())).toEqual(["mdx-jsx:Callout"]);

    expect(harness.reconfigure(false)).toBe(true);
    expect(mdxNames(harness.state())).toEqual([]);
  });

  it("keeps the document, history and selection intact and adds no revision", () => {
    const doc = "甲<Callout/>乙\n\n后文";
    const harness = createHarness(doc, false);
    const before = harness.state();
    expect(harness.reconfigure(true)).toBe(true);
    const after = harness.state();

    // 纯配置事务：文档不变、选区不变、不进历史。
    expect(after.doc.toString()).toBe(before.doc.toString());
    expect(after.selection.main.head).toBe(before.selection.main.head);
    expect(after.doc.length).toBe(before.doc.length);

    // 一次撤销不得回退到"重配前"的状态（配置事务没进历史）。
    const undoTransaction = undo({
      state: after,
      dispatch: () => undefined,
    });
    expect(undoTransaction).toBe(false);
  });

  it("skips the transaction entirely when the value does not change", () => {
    const harness = createHarness("甲乙", true);
    expect(harness.reconfigure(true)).toBe(false);
    expect(harness.dispatched).toHaveLength(0);
  });

  it("keeps br-only documents free of component records across a round trip", () => {
    const doc = Array.from({ length: 12 }, (_, index) => `第${index}段。甲<Br/>乙`).join("\n\n");
    const harness = createHarness(doc, false);
    expect(harness.reconfigure(true)).toBe(true);
    expect(mdxNames(harness.state())).toEqual([]);
    expect(harness.state().field(markdownRangeIndexField).mdxCandidateRanges).toEqual([]);
    expect(harness.reconfigure(false)).toBe(true);
    expect(mdxNames(harness.state())).toEqual([]);
  });

  it("keeps two independently living views isolated in opposite initial states", () => {
    // 两个并存视图：一个初值 false、一个初值 true。只切换其中一个，
    // 另一个的 facet、组件记录、选区与内容都必须不受影响。
    const docA = "<Callout>body</Callout>\n\n甲";
    const docB = '<Card title="新行" />\n\n乙';
    const a = createHarness(docA, false);
    const b = createHarness(docB, true);
    const aBefore = a.state();
    const bBefore = b.state();
    expect(mdxNames(aBefore)).toEqual([]);
    expect(mdxNames(bBefore)).toEqual(["mdx-jsx:Card"]);

    // 只切 a。
    expect(a.reconfigure(true)).toBe(true);
    expect(mdxNames(a.state())).toEqual(["mdx-jsx:Callout"]);

    // b 完全不受影响：facet、组件、选区、内容逐项核对。
    const bAfter = b.state();
    expect(bAfter.facet(mdxModeFacet)).toBe(true);
    expect(mdxNames(bAfter)).toEqual(["mdx-jsx:Card"]);
    expect(bAfter.doc.toString()).toBe(bBefore.doc.toString());
    expect(bAfter.selection.main.head).toBe(bBefore.selection.main.head);

    // 把 a 关回去，b 仍然不变。
    expect(a.reconfigure(false)).toBe(true);
    expect(mdxNames(a.state())).toEqual([]);
    expect(mdxNames(b.state())).toEqual(["mdx-jsx:Card"]);
    expect(b.state().facet(mdxModeFacet)).toBe(true);
  });

  it("does not leak state into a freshly created view after destroy and recreate", () => {
    // 销毁重建：新视图的初值只取自己构造时的参数，不继承上一个视图的重配结果。
    const doc = "<Callout>body</Callout>";
    const first = createHarness(doc, false);
    expect(first.reconfigure(true)).toBe(true);
    expect(mdxNames(first.state())).toEqual(["mdx-jsx:Callout"]);

    // 模拟销毁后重建：同一份正文、初值仍为 false。
    const second = createHarness(doc, false);
    expect(second.state().facet(mdxModeFacet)).toBe(false);
    expect(mdxNames(second.state())).toEqual([]);
  });
});

describe("mdx auto mode reconfigure", () => {
  it("recomputes active records without touching explicit facet when switched to auto", () => {
    const doc = "<Callout>body</Callout>\n\n后文";
    const harness = createHarness(doc, false);
    expect(mdxNames(harness.state())).toEqual([]);
    expect(harness.state().field(markdownRangeIndexField).mdxModeActive).toBe(false);

    expect(harness.reconfigure("auto")).toBe(true);
    expect(harness.state().facet(mdxModeFacet)).toBe(false);
    expect(harness.state().facet(mdxAutoModeFacet)).toBe(true);
    expect(harness.state().field(markdownRangeIndexField).mdxModeActive).toBe(true);
    expect(mdxNames(harness.state())).toEqual(["mdx-jsx:Callout"]);

    expect(harness.reconfigure("auto")).toBe(false);
    expect(harness.dispatched).toHaveLength(1);

    expect(harness.reconfigure(false)).toBe(true);
    expect(harness.state().facet(mdxAutoModeFacet)).toBe(false);
    expect(mdxNames(harness.state())).toEqual([]);
  });

  it("keeps br-only auto documents inactive while still tracking candidates", () => {
    const doc = "甲<Br/>乙\n\n纯正文";
    const harness = createHarness(doc, false);
    expect(harness.reconfigure("auto")).toBe(true);
    expect(harness.state().field(markdownRangeIndexField).mdxModeActive).toBe(false);
    expect(harness.state().field(markdownRangeIndexField).mdxCandidateRanges).toEqual([]);
    expect(mdxNames(harness.state())).toEqual([]);
  });
});
