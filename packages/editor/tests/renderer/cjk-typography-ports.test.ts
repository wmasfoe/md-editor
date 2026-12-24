import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import {
  applyCjkTypography,
  planCjkTypography,
  type TypographyPortContext,
} from "../../src/renderer/controller/typography-ports.ts";
import { isolatedViewEditTransaction } from "../../src/renderer/controller/isolated-edit-commit.ts";
import type { CjkTypographyPlan } from "../../src/typography/cjk-typography.ts";

const VERSIONS = { documentGeneration: 1, contentRevision: 1 };

/** 状态级视图适配器：只保留控制器真正用到的 `state` / `dispatch`。 */
function createAdapter(
  doc: string,
  anchor = 0,
  head = doc.length,
  options: { readonly composing?: boolean } = {},
) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(anchor, head),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      markdownRangeIndexField,
      history(),
    ],
  });
  const dispatched: Transaction[] = [];
  const view = {
    get state() {
      return state;
    },
    get isComposing() {
      return options.composing ?? false;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      const transaction = "state" in spec && spec.state ? spec : state.update(spec as never);
      state = transaction.state;
      dispatched.push(transaction);
    },
  } as unknown as TypographyPortContext["view"];
  const adapter: TypographyPortContext = {
    clientId: "test-cjk",
    commitIsolatedEdit(spec) {
      view.dispatch(isolatedViewEditTransaction(spec));
      return true;
    },
    get view() {
      return view;
    },
    compositionActive: false,
    documentGeneration: VERSIONS.documentGeneration,
    contentRevision: VERSIONS.contentRevision,
    destroyed: false,
  };
  return { adapter, dispatched, getState: () => state };
}

function planThrough(adapter: TypographyPortContext): CjkTypographyPlan {
  const result = planCjkTypography(adapter);
  if (result.status !== "planned") {
    throw new Error(`expected a plan, got ${result.status}`);
  }
  return result.plan;
}

describe("renderer CJK typography port", () => {
  it("applies every approved edit in one undoable transaction", () => {
    const doc = "中文English,混排";
    const { adapter, dispatched, getState } = createAdapter(doc);
    const plan = planThrough(adapter);
    expect(plan.edits.length).toBe(2);

    expect(applyCjkTypography(adapter, plan)).toEqual({
      status: "applied",
      appliedCount: 2,
    });
    expect(getState().doc.toString()).toBe("中文 English，混排");
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].annotation(Transaction.addToHistory)).toBe(true);
    // 一个事务里带 2 处变更 = 一次撤销即可全部回退。
    let changedRanges = 0;
    dispatched[0].changes.iterChanges(() => {
      changedRanges += 1;
    });
    expect(changedRanges).toBe(2);
  });

  it("refuses to apply after the document changed under the preview", () => {
    const doc = "中文English";
    const { adapter, dispatched, getState } = createAdapter(doc);
    const plan = planThrough(adapter);

    // 模拟预览期间用户继续输入：文档变了，旧偏移不再可信。
    adapter.view.dispatch({ changes: { from: 0, insert: "前言" } });
    const before = getState().doc.toString();
    dispatched.length = 0;

    expect(applyCjkTypography(adapter, plan)).toEqual({
      status: "stale",
      reason: "document",
    });
    expect(getState().doc.toString()).toBe(before);
    expect(dispatched).toHaveLength(0);
  });

  it("refuses to apply after the selection moved under the preview", () => {
    const doc = "中文English";
    const { adapter, dispatched } = createAdapter(doc);
    const plan = planThrough(adapter);

    adapter.view.dispatch({ selection: EditorSelection.single(0, 2) });
    dispatched.length = 0;

    expect(applyCjkTypography(adapter, plan)).toEqual({
      status: "stale",
      reason: "selection",
    });
    expect(dispatched).toHaveLength(0);
  });

  it("reports an empty selection instead of guessing a target", () => {
    const { adapter } = createAdapter("中文English", 2, 2);
    expect(planCjkTypography(adapter)).toEqual({ status: "no-selection" });
  });

  it("keeps edits in source order and applies each one exactly once", () => {
    const doc = "中文a中文b中文";
    const { adapter, dispatched, getState } = createAdapter(doc);
    const plan = planThrough(adapter);

    const froms = plan.edits.map((edit) => edit.from);
    expect(froms).toEqual(froms.toSorted((left, right) => left - right));
    expect(plan.edits).toHaveLength(4);

    applyCjkTypography(adapter, plan);
    // 计划自带的 updated 就是权威结果：单事务应用后全文必须与它逐字一致。
    expect(getState().doc.toString()).toBe(plan.updated);
    expect(dispatched).toHaveLength(1);
  });

  it("undoes every applied edit in a single step", () => {
    const doc = "中文English混排,测试";
    const { adapter, getState } = createAdapter(doc);
    const plan = planThrough(adapter);
    applyCjkTypography(adapter, plan);
    expect(getState().doc.toString()).toBe("中文 English 混排，测试");

    expect(
      undo({ state: getState(), dispatch: (transaction) => adapter.view.dispatch(transaction) }),
    ).toBe(true);
    expect(getState().doc.toString()).toBe(doc);
  });

  it("refuses to plan while an IME composition is in progress", () => {
    const { adapter } = createAdapter("中文English", 0, 7, { composing: true });
    expect(planCjkTypography(adapter)).toEqual({ status: "composing" });
  });

  it("also refuses to plan when only the controller flags the composition", () => {
    const { adapter } = createAdapter("中文English");
    expect(planCjkTypography({ ...adapter, compositionActive: true })).toEqual({
      status: "composing",
    });
  });

  it("refuses to apply while composing and leaves the document untouched", () => {
    const doc = "中文English";
    const plan = planThrough(createAdapter(doc).adapter);
    const { adapter, dispatched, getState } = createAdapter(doc, 0, doc.length, {
      composing: true,
    });

    expect(applyCjkTypography(adapter, plan)).toEqual({ status: "composing" });
    expect(getState().doc.toString()).toBe(doc);
    expect(dispatched).toHaveLength(0);
  });
});
