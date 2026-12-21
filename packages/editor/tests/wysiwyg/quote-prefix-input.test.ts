// @vitest-environment jsdom
import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { paragraphSeparatorField } from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import { pendingQuotePrefixField } from "../../src/wysiwyg/editing/quote-prefix-input.ts";
import {
  handleBlockquoteEnter,
  handlePendingQuoteEnter,
} from "../../src/wysiwyg/editing/blockquote-enter.ts";
import { createMarkdownStructuredCommandExtensions } from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  endWysiwygCompositionGuardEffect,
  refreshWysiwygProjectionEffect,
  startWysiwygCompositionGuardEffect,
} from "../../src/wysiwyg/state/types.ts";

function createState(
  doc = "",
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
  extra: readonly Extension[] = [],
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions("wysiwyg"),
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      pendingQuotePrefixField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      paragraphSeparatorField,
      wysiwygChangeProtection,
      createMarkdownStructuredCommandExtensions(),
      ...extra,
    ],
  });
}

interface Harness {
  readonly view: EditorView;
  readonly state: () => EditorState;
  readonly transactions: () => readonly Transaction[];
}

function createHarness(initial: EditorState, composing = false): Harness {
  let current = initial;
  const transactions: Transaction[] = [];
  const view = {
    get state() {
      return current;
    },
    composing,
    dispatch(spec: Transaction | Parameters<EditorState["update"]>[0]) {
      const transaction =
        spec instanceof Object && "startState" in spec
          ? (spec as Transaction)
          : current.update(spec as Parameters<EditorState["update"]>[0]);
      current = transaction.state;
      transactions.push(transaction);
    },
  } as unknown as EditorView;
  return { view, state: () => current, transactions: () => transactions };
}

function typeText(state: EditorState, text: string, userEvent = "input.type"): EditorState {
  let next = state;
  for (const char of text) {
    const head = next.selection.main.head;
    next = next.update({
      changes: { from: head, insert: char },
      selection: EditorSelection.cursor(head + char.length),
      userEvent,
    }).state;
  }
  return next;
}

function collectRoles(state: EditorState): { from: number; to: number; role: string }[] {
  const out: { from: number; to: number; role: string }[] = [];
  state
    .field(wysiwygProjectionField)
    .layoutDecorations.between(0, state.doc.length, (from, to, value) => {
      out.push({ from, to, role: String(value.spec.wysiwygRole ?? "") });
    });
  return out;
}

function quoteRoles(state: EditorState): { from: number; to: number; role: string }[] {
  return collectRoles(state).filter(
    (item) => item.role === "quote-marker-hidden" || item.role === "quote-line",
  );
}

function runUndo(state: EditorState): EditorState {
  let next = state;
  undo({
    state,
    dispatch(transaction) {
      next = transaction.state;
    },
  });
  return next;
}

function structuredEnterBinding(state: EditorState) {
  const bindings = (
    state.facet(keymap) as unknown as readonly (readonly {
      readonly key?: string;
      readonly run?: (view: EditorView) => boolean;
    }[])[]
  ).flat();
  return bindings.find((binding) => binding.key === "Enter" && typeof binding.run === "function");
}

function runStructuredEnter(state: EditorState) {
  let nextState = state;
  let transactionCount = 0;
  const view = {
    get state() {
      return nextState;
    },
    composing: false,
    dispatch(spec: Transaction | Parameters<EditorState["update"]>[0]) {
      const transaction =
        spec instanceof Object && "startState" in spec
          ? (spec as Transaction)
          : nextState.update(spec as Parameters<EditorState["update"]>[0]);
      transactionCount += 1;
      nextState = transaction.state;
    },
  } as unknown as EditorView;
  const handled = structuredEnterBinding(state)?.run?.(view) ?? false;
  return { handled, state: nextState, transactionCount };
}

describe("已解析无空格引用的显示投影（不改写旧源码）", () => {
  it.each([
    [">123", 1],
    [">中文", 1],
    [">>nested", 2],
    [">123\n>456", 2],
    ["- >123", 1],
    ["  >123", 1],
    [">\tfoo", 1],
    ["> \tfoo", 1],
  ])("%j 投影 %i 个引用 marker 且保存字节不变", (doc, hiddenCount) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const roles = quoteRoles(state);
    expect(roles.filter((item) => item.role === "quote-marker-hidden")).toHaveLength(hiddenCount);
    expect(roles.filter((item) => item.role === "quote-line")).toHaveLength(hiddenCount);
    expect(state.doc.toString()).toBe(doc);
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
  });

  it("占位裸 >、转义、普通正文与特殊块保持原有解析", () => {
    for (const doc of [
      ">",
      "5>3",
      "\\>123",
      "`>123`",
      "    >123",
      "```\n>123\n```",
      "<div>\n>123\n</div>",
    ]) {
      const state = createState(doc, EditorSelection.cursor(doc.length));
      expect(quoteRoles(state)).toEqual([]);
      expect(state.doc.toString()).toBe(doc);
    }
  });

  it("仅移动光标与切换源码/所见即所得均不改写旧引用字节", () => {
    const doc = ">123";
    let state = createState(doc, EditorSelection.cursor(doc.length));
    state = state.update({ selection: EditorSelection.cursor(1) }).state;
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    expect(state.doc.toString()).toBe(doc);
    state = state.update({ effects: setEditorModeEffect.of("source") }).state;
    expect(quoteRoles(state)).toEqual([]);
    expect(state.doc.toString()).toBe(doc);
    state = state.update({ effects: setEditorModeEffect.of("wysiwyg") }).state;
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    expect(state.doc.toString()).toBe(doc);
  });

  it("旧文档无空格引用的 lazy continuation 按已解析归属投影，Enter 保留无空格 marker 形状", () => {
    const doc = ">123\nbeta";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    expect(quoteRoles(state).filter((item) => item.role === "quote-line")).toHaveLength(2);
    expect(quoteRoles(state).filter((item) => item.role === "quote-marker-hidden")).toHaveLength(1);
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(state.doc.toString()).toBe(doc);

    const entered = runStructuredEnter(state);
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe(">123\nbeta\n>\n>");
    expect(entered.state.selection.main.head).toBe(">123\nbeta\n>\n>".length);
  });

  it("旧文档缩进无空格引用的 lazy continuation 保留缩进前缀且不改写旧字节", () => {
    const doc = "  >123\nbeta";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    expect(quoteRoles(state).filter((item) => item.role === "quote-line")).toHaveLength(2);
    expect(state.doc.toString()).toBe(doc);
    const entered = runStructuredEnter(state);
    expect(entered.state.doc.toString()).toBe("  >123\nbeta\n  >\n  >");
  });

  it("编辑已有引用中的文字不自动格式化旧前缀，Enter 也保留原 marker 形状", () => {
    const state = typeText(createState(">123", EditorSelection.cursor(4)), "x");
    expect(state.doc.toString()).toBe(">123x");
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    const entered = runStructuredEnter(state);
    expect(entered.handled).toBe(true);
    expect(entered.state.doc.toString()).toBe(">123x\n>\n>");
    expect(entered.state.doc.toString()).not.toContain("> 123");
  });

  it("粘贴既有原始 Markdown 的 >123 立刻按引用显示且不进入 pending", () => {
    const pasted = createState().update({
      changes: { from: 0, insert: ">123" },
      selection: EditorSelection.cursor(4),
      userEvent: "input.paste",
    }).state;
    expect(pasted.doc.toString()).toBe(">123");
    expect(pasted.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(pasted).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
  });
});

describe("用户直接键入的新引用前缀：确认前保持待输入，Enter 同事务规范并分段", () => {
  it.each([
    [">123", "> 123\n>\n> ", 4],
    [">中文", "> 中文\n>\n> ", 3],
    [">>nested", "> > nested\n> >\n> > ", 8],
    ["  >123", "  > 123\n  >\n  > ", 6],
  ])("键入 %j 未提交前不投影，Enter 后得 %j", (source, expected, sourceLength) => {
    const state = typeText(createState(), source);
    expect(state.doc.toString()).toBe(source);
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    expect(quoteRoles(state)).toEqual([]);

    const entered = runStructuredEnter(state);
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe(expected);
    expect(entered.state.selection.main.head).toBe(expected.length);

    const undone = runUndo(entered.state);
    expect(undone.doc.toString()).toBe(source);
    expect(undone.selection.main.head).toBe(sourceLength);
  });

  it("`> ` 加空格立即投影，随后键入正文与 Enter 走既有引用行为", () => {
    let state = typeText(createState(), "> ");
    expect(state.doc.toString()).toBe("> ");
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    state = typeText(state, "中文");
    const harness = createHarness(state);
    expect(handleBlockquoteEnter(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("> 中文\n>\n> ");
    expect(harness.state().selection.main.head).toBe("> 中文\n>\n> ".length);
  });

  it("裸 > 加 Enter 保持既有门控（普通正文空行分段）", () => {
    const state = typeText(createState(), ">");
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    expect(quoteRoles(state)).toEqual([]);
    const entered = runStructuredEnter(state);
    expect(entered.handled).toBe(true);
    expect(entered.state.doc.toString()).toBe(">\n\n");
    expect(entered.state.selection.main.head).toBe(3);
  });

  it("转义文本 \\>123 按普通正文 Enter 分段", () => {
    const state = typeText(createState(), "\\>123");
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state)).toEqual([]);
    const entered = runStructuredEnter(state);
    expect(entered.handled).toBe(true);
    expect(entered.state.doc.toString()).toBe("\\>123\n\n");
  });

  it("输入法组合中不触发；组合结束仍保留 pending 并可正常确认", () => {
    let state = typeText(createState(), ">");
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    state = state.update({
      changes: { from: 1, insert: "中" },
      selection: EditorSelection.cursor(2),
      userEvent: "input.type.compose",
    }).state;
    expect(state.doc.toString()).toBe(">中");
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    expect(quoteRoles(state)).toEqual([]);

    state = state.update({
      effects: [
        startWysiwygCompositionGuardEffect.of([{ from: 0, to: 2 }]),
        refreshWysiwygProjectionEffect.of(null),
      ],
    }).state;
    expect(handlePendingQuoteEnter(createHarness(state).view)).toBe(false);
    expect(quoteRoles(state)).toEqual([]);

    state = state.update({
      effects: [endWysiwygCompositionGuardEffect.of(null), refreshWysiwygProjectionEffect.of(null)],
    }).state;
    const entered = runStructuredEnter(state);
    expect(entered.handled).toBe(true);
    expect(entered.state.doc.toString()).toBe("> 中\n>\n> ");
  });

  it("切模式后旧的无空格引用按已有文档显示，不再作为 pending 规范化", () => {
    let state = typeText(createState(), ">123");
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    state = state.update({ effects: setEditorModeEffect.of("source") }).state;
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    state = state.update({ effects: setEditorModeEffect.of("wysiwyg") }).state;
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    const entered = runStructuredEnter(state);
    expect(entered.state.doc.toString()).toBe(">123\n>\n>");
  });

  it("替换文档清空 pending，新的无空格引用按旧文档显示", () => {
    let state = typeText(createState(), ">123");
    expect(state.field(pendingQuotePrefixField)).toHaveLength(1);
    state = state.update({
      changes: { from: 0, to: state.doc.length, insert: ">456" },
      selection: EditorSelection.cursor(4),
      userEvent: "input",
    }).state;
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    expect(state.doc.toString()).toBe(">456");
  });

  it("源码模式直接键入不建立 pending，切回所见即所得按旧引用显示", () => {
    let state = createState().update({ effects: setEditorModeEffect.of("source") }).state;
    state = typeText(state, ">123");
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state)).toEqual([]);
    state = state.update({ effects: setEditorModeEffect.of("wysiwyg") }).state;
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
    expect(state.doc.toString()).toBe(">123");
  });

  it("多选区不触发 pending 规范化", () => {
    let state = typeText(createState(), ">123");
    state = state.update({
      selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)]),
    }).state;
    const harness = createHarness(state);
    expect(handlePendingQuoteEnter(harness.view)).toBe(false);
    expect(harness.state().doc.toString()).toBe(">123");
  });

  it("旧文档与编辑无关行不会触发新引用改写", () => {
    let state = createState(">123\n\nalpha", EditorSelection.cursor(11));
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    state = typeText(state, "!");
    expect(state.field(pendingQuotePrefixField)).toEqual([]);
    expect(state.doc.toString()).toBe(">123\n\nalpha!");
    expect(quoteRoles(state).filter((r) => r.role === "quote-marker-hidden")).toHaveLength(1);
  });
});
