import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { runScopeHandlers } from "@codemirror/view";
import { GFM, parser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { authorizeWysiwygProtectedChange } from "../../src/wysiwyg/state/change-authorization.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";
import { createMarkdownStructuredCommandExtensions } from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  deleteContainerContinuationBackward,
  pendingContainerHardBreak,
  trackedContainerHardBreaks,
} from "../../src/wysiwyg/editing/container-line-break.ts";

const markdownParser = parser.configure(M1_MARKDOWN_EXTENSIONS);
const gfmParser = parser.configure(GFM);

interface HardBreakContext {
  readonly at: number;
  readonly quoteDepth: number;
  readonly listItems: number;
  readonly task: boolean;
}

function hardBreakContexts(source: string): readonly HardBreakContext[] {
  const contexts: HardBreakContext[] = [];
  markdownParser.parse(source).iterate({
    enter(node) {
      if (node.name !== "HardBreak") {
        return;
      }
      let quoteDepth = 0;
      let listItems = 0;
      let task = false;
      for (let current = node.node.parent; current; current = current.parent) {
        if (current.name === "Blockquote") {
          quoteDepth += 1;
        } else if (current.name === "ListItem") {
          listItems += 1;
        } else if (current.name === "Task") {
          task = true;
        }
      }
      contexts.push({ at: node.from, quoteDepth, listItems, task });
    },
  });
  return contexts;
}

function gfmHardBreakContexts(source: string): readonly HardBreakContext[] {
  const contexts: HardBreakContext[] = [];
  gfmParser.parse(source).iterate({
    enter(node) {
      if (node.name !== "HardBreak") return;
      let quoteDepth = 0;
      let listItems = 0;
      let task = false;
      for (let current = node.node.parent; current; current = current.parent) {
        if (current.name === "Blockquote") quoteDepth += 1;
        else if (current.name === "ListItem") listItems += 1;
        else if (current.name === "Task") task = true;
      }
      contexts.push({ at: node.from, quoteDepth, listItems, task });
    },
  });
  return contexts;
}

function containerTotals(source: string): { quote: number; listItem: number; task: number } {
  let quote = 0;
  let listItem = 0;
  let task = 0;
  markdownParser.parse(source).iterate({
    enter(node) {
      if (node.name === "Blockquote") {
        quote += 1;
      } else if (node.name === "ListItem") {
        listItem += 1;
      } else if (node.name === "Task") {
        task += 1;
      }
    },
  });
  return { quote, listItem, task };
}

interface Harness {
  readonly state: EditorState;
  readonly view: EditorView;
  pressShiftEnter(): boolean;
  pressEnter(): boolean;
  pressBackspace(): boolean;
  type(text: string): void;
  transactionCount(): number;
  undo(): void;
  redo(): void;
  setCompositionActive(active: boolean): void;
}

function keydown(key: string, shiftKey: boolean): KeyboardEvent {
  return {
    key,
    keyCode: key === "Enter" ? 13 : key === "Backspace" ? 8 : 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey,
    altKey: false,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as KeyboardEvent;
}

function createHarness(
  doc: string,
  caret: number | EditorSelection = doc.length,
  mode: "wysiwyg" | "source" = "wysiwyg",
): Harness {
  let state = EditorState.create({
    doc,
    selection: typeof caret === "number" ? EditorSelection.cursor(caret) : caret,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions(mode),
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
      createMarkdownStructuredCommandExtensions(),
    ],
  });
  let transactionCount = 0;
  let composing = false;
  const view = {
    get state() {
      return state;
    },
    get composing() {
      return composing;
    },
    dispatch(spec: TransactionSpec | Transaction) {
      transactionCount += 1;
      state = spec instanceof Transaction ? spec.state : state.update(spec).state;
    },
    focus() {},
  } as unknown as EditorView;

  return {
    get state() {
      return state;
    },
    get view() {
      return view;
    },
    pressShiftEnter: () => runScopeHandlers(view, keydown("Enter", true), "editor"),
    pressEnter: () => runScopeHandlers(view, keydown("Enter", false), "editor"),
    pressBackspace: () => runScopeHandlers(view, keydown("Backspace", false), "editor"),
    type(text) {
      const main = state.selection.main;
      state = state.update({
        changes: { from: main.from, to: main.to, insert: text },
        selection: EditorSelection.cursor(main.from + text.length),
        userEvent: "input.type",
      }).state;
      transactionCount += 1;
    },
    transactionCount: () => transactionCount,
    undo: () => void undo(view),
    redo: () => void redo(view),
    setCompositionActive(active) {
      composing = active;
      state = state.update({
        effects: startWysiwygCompositionGuardEffect.of(
          active ? [{ from: state.selection.main.head, to: state.selection.main.head }] : [],
        ),
        annotations: Transaction.addToHistory.of(false),
      }).state;
    },
  };
}

describe("container Shift+Enter hard breaks", () => {
  it("continuation in a quote keeps the full quote marker and forms a HardBreak inside the same paragraph", () => {
    const h = createHarness("> 甲");
    expect(h.pressShiftEnter()).toBe(true);
    expect(h.state.doc.toString()).toBe("> 甲\n> ");
    expect(h.state.selection.main.head).toBe(6);

    h.type("乙");
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙");
    expect(h.state.selection.main.head).toBe(8);
    expect(hardBreakContexts(h.state.doc.toString())).toEqual([
      { at: 3, quoteDepth: 1, listItems: 0, task: false },
    ]);
    expect(containerTotals(h.state.doc.toString())).toEqual({ quote: 1, listItem: 0, task: 0 });
  });

  it.each([
    ["unordered list", "- 甲", "- 甲\n  ", "- 甲\\\n  乙", 0, 1, false],
    ["ordered list", "10. 甲", "10. 甲\n    ", "10. 甲\\\n    乙", 0, 1, false],
    ["multi-digit ordered list", "100) 甲", "100) 甲\n     ", "100) 甲\\\n     乙", 0, 1, false],
    ["nested unordered list", "- - 甲", "- - 甲\n    ", "- - 甲\\\n    乙", 0, 2, false],
    ["nested quote", "> > > 甲", "> > > 甲\n> > > ", "> > > 甲\\\n> > > 乙", 3, 0, false],
    ["nested quote without spaces", ">>甲", ">>甲\n>>", ">>甲\\\n>>乙", 2, 0, false],
    ["list inside quote", "> - 甲", "> - 甲\n>   ", "> - 甲\\\n>   乙", 1, 1, false],
    ["quote inside list", "- > 甲", "- > 甲\n  > ", "- > 甲\\\n  > 乙", 1, 1, false],
    ["ordered quote inside list", "1. > 甲", "1. > 甲\n   > ", "1. > 甲\\\n   > 乙", 1, 1, false],
    ["task item", "- [ ] 甲", "- [ ] 甲\n      ", "- [ ] 甲\\\n      乙", 0, 1, true],
    [
      "nested task inside quote",
      "> - [ ] 甲",
      "> - [ ] 甲\n>       ",
      "> - [ ] 甲\\\n>       乙",
      1,
      1,
      true,
    ],
  ])(
    "continuation in %s indents to the content column without creating a new item",
    (_name, source, afterShift, expected, quoteDepth, listItems, task) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShift.length);

      h.type("乙");
      expect(h.state.doc.toString()).toBe(expected);
      expect(hardBreakContexts(expected)).toEqual([
        { at: expected.indexOf("\\"), quoteDepth, listItems, task },
      ]);
      expect(h.state.selection.main.head).toBe(expected.length);
      expect(expected.match(/\[[ xX]\]/g) ?? (task ? [] : [])).toHaveLength(task ? 1 : 0);
    },
  );

  it("mid-paragraph Shift+Enter keeps the tail inside the same container", () => {
    const list = createHarness("- 甲乙", 3);
    expect(list.pressShiftEnter()).toBe(true);
    expect(list.state.doc.toString()).toBe("- 甲\\\n  乙");
    expect(list.state.selection.main.head).toBe(7);
    expect(hardBreakContexts(list.state.doc.toString())).toEqual([
      { at: 3, quoteDepth: 0, listItems: 1, task: false },
    ]);
    expect(containerTotals(list.state.doc.toString())).toEqual({
      quote: 0,
      listItem: 1,
      task: 0,
    });

    const quote = createHarness("> 甲乙", 3);
    expect(quote.pressShiftEnter()).toBe(true);
    expect(quote.state.doc.toString()).toBe("> 甲\\\n> 乙");
    expect(quote.state.selection.main.head).toBe(7);
    expect(containerTotals(quote.state.doc.toString())).toEqual({
      quote: 1,
      listItem: 0,
      task: 0,
    });

    const task = createHarness("- [ ] 甲乙", 7);
    expect(task.pressShiftEnter()).toBe(true);
    expect(task.state.doc.toString()).toBe("- [ ] 甲\\\n      乙");
    expect(task.state.selection.main.head).toBe(15);
    expect(hardBreakContexts(task.state.doc.toString())).toEqual([
      { at: 7, quoteDepth: 0, listItems: 1, task: true },
    ]);
    expect(containerTotals(task.state.doc.toString())).toEqual({
      quote: 0,
      listItem: 1,
      task: 1,
    });
  });

  it("does not hijack Shift+Enter during composition or guarded input", () => {
    const composing = createHarness("> 甲");
    composing.setCompositionActive(true);
    expect(composing.pressShiftEnter()).toBe(false);
    expect(composing.state.doc.toString()).toBe("> 甲");
    expect(composing.pressEnter()).toBe(false);
    expect(composing.state.doc.toString()).toBe("> 甲");

    const list = createHarness("- 甲");
    list.setCompositionActive(true);
    expect(list.pressShiftEnter()).toBe(false);
    expect(list.state.doc.toString()).toBe("- 甲");
    expect(list.pressEnter()).toBe(false);
    expect(list.state.doc.toString()).toBe("- 甲");
  });

  it("ignores selections, source mode, and non-container blocks", () => {
    const selected = createHarness("- 甲", EditorSelection.create([EditorSelection.range(2, 3)]));
    expect(selected.pressShiftEnter()).toBe(false);
    expect(selected.state.doc.toString()).toBe("- 甲");

    const sourceMode = createHarness("- 甲", 3, "source");
    expect(sourceMode.pressShiftEnter()).toBe(false);
    expect(sourceMode.state.doc.toString()).toBe("- 甲");

    const code = createHarness("```\n- 甲\n```", 8);
    expect(code.pressShiftEnter()).toBe(false);
    expect(code.state.doc.toString()).toBe("```\n- 甲\n```");
  });

  it("rolls back a container backslash when the continuation becomes a new block", () => {
    const quote = createHarness("> 甲");
    expect(quote.pressShiftEnter()).toBe(true);
    quote.type("*");
    expect(quote.state.doc.toString()).toBe("> 甲\\\n> *");
    quote.type(" x");
    expect(quote.state.doc.toString()).toBe("> 甲\n> * x");
    expect(hardBreakContexts(quote.state.doc.toString())).toEqual([]);

    const list = createHarness("- 甲乙", 3);
    expect(list.pressShiftEnter()).toBe(true);
    expect(list.state.doc.toString()).toBe("- 甲\\\n  乙");
    list.type("# ");
    expect(list.state.doc.toString()).toBe("- 甲\n  # 乙");
    expect(hardBreakContexts(list.state.doc.toString())).toEqual([]);
  });

  it("undo and redo cover immediate mid-paragraph and deferred end-of-paragraph breaks", async () => {
    const mid = createHarness("- 甲乙", 3);
    expect(mid.pressShiftEnter()).toBe(true);
    expect(mid.state.doc.toString()).toBe("- 甲\\\n  乙");
    mid.undo();
    expect(mid.state.doc.toString()).toBe("- 甲乙");
    expect(mid.state.selection.main.head).toBe(3);
    mid.redo();
    expect(mid.state.doc.toString()).toBe("- 甲\\\n  乙");
    expect(mid.state.selection.main.head).toBe(7);

    const end = createHarness("> 甲");
    expect(end.pressShiftEnter()).toBe(true);
    // Separate history events so the deferred commit can be undone independently.
    await new Promise((resolve) => setTimeout(resolve, 650));
    end.type("乙");
    expect(end.state.doc.toString()).toBe("> 甲\\\n> 乙");
    end.undo();
    expect(end.state.doc.toString()).toBe("> 甲\n> ");
    expect(end.state.selection.main.head).toBe(6);
    end.type("丙");
    expect(end.state.doc.toString()).toBe("> 甲\\\n> 丙");
    end.undo();
    expect(end.state.doc.toString()).toBe("> 甲\n> ");
    end.undo();
    expect(end.state.doc.toString()).toBe("> 甲");
    end.redo();
    expect(end.state.doc.toString()).toBe("> 甲\n> ");
  });

  it("heals a committed marker when continuation content is deleted, and history restores it", async () => {
    const h = createHarness("> 甲");
    expect(h.pressShiftEnter()).toBe(true);
    h.type("乙");
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙");
    expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 650));

    h.view.dispatch(
      h.state.update({
        changes: { from: 7, to: 8 },
        selection: EditorSelection.cursor(7),
        userEvent: "delete.backward",
      }),
    );
    expect(h.state.doc.toString()).toBe("> 甲\n> ");
    expect(trackedContainerHardBreaks(h.state)).toEqual([]);
    h.undo();
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙");
    expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
    h.redo();
    expect(h.state.doc.toString()).toBe("> 甲\n> ");
  });

  it("clears a pending marker when the empty continuation prefix is deleted", () => {
    const h = createHarness("> 甲");
    expect(h.pressShiftEnter()).toBe(true);
    expect(h.state.doc.toString()).toBe("> 甲\n> ");
    expect(pendingContainerHardBreak(h.state)).not.toBeNull();
    h.view.dispatch(
      h.state.update({
        changes: { from: 4, to: 6 },
        selection: EditorSelection.cursor(4),
        annotations: authorizeWysiwygProtectedChange.of(true),
        userEvent: "delete.backward",
      }),
    );
    expect(h.state.doc.toString()).toBe("> 甲\n");
    expect(pendingContainerHardBreak(h.state)).toBeNull();
  });

  it.each([
    {
      name: "unordered parent",
      source: "- 外\n  - 甲",
      afterShift: "- 外\n  - 甲\n    ",
      expected: "- 外\n  - 甲\\\n    乙",
    },
    {
      name: "ordered parent",
      source: "10. 外\n    - 甲",
      afterShift: "10. 外\n    - 甲\n      ",
      expected: "10. 外\n    - 甲\\\n      乙",
    },
  ])(
    "nested list parses actual outer ancestors for pending commit ($name)",
    ({ source, afterShift, expected }) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShift.length);
      h.type("乙");
      expect(h.state.doc.toString()).toBe(expected);
      expect(h.state.selection.main.head).toBe(expected.length);
      expect(gfmHardBreakContexts(expected)).toEqual([
        { at: expected.indexOf("\\"), quoteDepth: 0, listItems: 2, task: false },
      ]);
      expect(containerTotals(expected)).toEqual({ quote: 0, listItem: 2, task: 0 });
    },
  );

  it.each([
    {
      source: "> 甲",
      afterShift: "> 甲\n> ",
      afterType: "> 甲\\\n> 乙",
      afterDelete: "> 甲\n> ",
      afterRetype: "> 甲\\\n> 丙",
    },
    {
      source: "- 甲",
      afterShift: "- 甲\n  ",
      afterType: "- 甲\\\n  乙",
      afterDelete: "- 甲\n  ",
      afterRetype: "- 甲\\\n  丙",
    },
  ])(
    "deleting continuation content restores pending state safely for $source",
    async ({ source, afterShift, afterType, afterDelete, afterRetype }) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      h.type("乙");
      expect(h.state.doc.toString()).toBe(afterType);
      await new Promise((resolve) => setTimeout(resolve, 650));
      const end = h.state.doc.length;
      h.view.dispatch(
        h.state.update({
          changes: { from: end - 1, to: end },
          selection: EditorSelection.cursor(end - 1),
          annotations: [isolateHistory.of("full")],
          userEvent: "delete.backward",
        }),
      );
      expect(h.state.doc.toString()).toBe(afterDelete);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      expect(trackedContainerHardBreaks(h.state)).toEqual([]);
      h.type("丙");
      expect(h.state.doc.toString()).toBe(afterRetype);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      expect(pendingContainerHardBreak(h.state)).toBeNull();

      h.undo();
      expect(h.state.doc.toString()).toBe(afterDelete);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      h.undo();
      expect(h.state.doc.toString()).toBe(afterType);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      expect(pendingContainerHardBreak(h.state)).toBeNull();
      h.redo();
      expect(h.state.doc.toString()).toBe(afterDelete);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      h.redo();
      expect(h.state.doc.toString()).toBe(afterRetype);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
    },
  );

  it.each([
    {
      name: "quote",
      source: "> 甲\n> 后文",
      caret: 3,
      afterShift: "> 甲\n> \n> 后文",
      afterShiftCaret: 6,
      expected: "> 甲\\\n> 乙\n> 后文",
      context: { quoteDepth: 1, listItems: 0, task: false },
      totals: { quote: 1, listItem: 0, task: 0 },
    },
    {
      name: "list",
      source: "- 甲\n  后文",
      caret: 3,
      afterShift: "- 甲\n  \n  后文",
      afterShiftCaret: 6,
      expected: "- 甲\\\n  乙\n  后文",
      context: { quoteDepth: 0, listItems: 1, task: false },
      totals: { quote: 0, listItem: 1, task: 0 },
    },
  ])(
    "existing line break before following text is reused as pending boundary ($name)",
    ({ source, caret, afterShift, afterShiftCaret, expected, context, totals }) => {
      const h = createHarness(source, caret);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShiftCaret);
      h.type("乙");
      expect(h.state.doc.toString()).toBe(expected);
      expect(gfmHardBreakContexts(expected)).toEqual([{ at: expected.indexOf("\\"), ...context }]);
      expect(containerTotals(expected)).toEqual(totals);

      const yi = expected.indexOf("乙");
      h.view.dispatch(
        h.state.update({
          changes: { from: yi, to: yi + 1 },
          selection: EditorSelection.cursor(yi),
          userEvent: "delete.backward",
        }),
      );
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      h.type("丙");
      const retyped = expected.replace("乙", "丙");
      expect(h.state.doc.toString()).toBe(retyped);
      expect(h.state.doc.toString().match(/\\/g)).toHaveLength(1);
      expect(retyped.endsWith("\n> 后文") || retyped.endsWith("\n  后文")).toBe(true);
    },
  );

  it.each([
    {
      name: "quote",
      source: "> 甲乙",
      cut: 3,
      afterShift: "> 甲\\\n> 乙",
      afterShiftCaret: 7,
    },
    {
      name: "unordered list",
      source: "- 甲乙",
      cut: 3,
      afterShift: "- 甲\\\n  乙",
      afterShiftCaret: 7,
    },
    {
      name: "ordered list",
      source: "10. 甲乙",
      cut: 5,
      afterShift: "10. 甲\\\n    乙",
      afterShiftCaret: 11,
    },
    {
      name: "task item",
      source: "- [ ] 甲乙",
      cut: 7,
      afterShift: "- [ ] 甲\\\n      乙",
      afterShiftCaret: 15,
    },
    {
      name: "nested list",
      source: "- 外\n  - 甲乙",
      cut: 9,
      afterShift: "- 外\n  - 甲\\\n    乙",
      afterShiftCaret: 15,
    },
  ])(
    "one Backspace cancels an auto mid-paragraph continuation atomically ($name)",
    ({ source, cut, afterShift, afterShiftCaret }) => {
      const h = createHarness(source, cut);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShiftCaret);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      expect(h.pressBackspace()).toBe(true);
      expect(h.state.doc.toString()).toBe(source);
      expect(h.state.selection.main.head).toBe(cut);
      expect(trackedContainerHardBreaks(h.state)).toEqual([]);
      expect(pendingContainerHardBreak(h.state)).toBeNull();

      h.undo();
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShiftCaret);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      h.redo();
      expect(h.state.doc.toString()).toBe(source);
      expect(h.state.selection.main.head).toBe(cut);
    },
  );

  it.each([
    { name: "quote", source: "> 甲", prefix: "> " },
    { name: "unordered list", source: "- 甲", prefix: "  " },
    { name: "ordered list", source: "10. 甲", prefix: "    " },
    { name: "task item", source: "- [ ] 甲", prefix: "      " },
    { name: "nested list", source: "- 外\n  - 甲", prefix: "    " },
  ])(
    "immediate Backspace on an empty auto continuation restores the source without extra blank line ($name)",
    ({ source, prefix }) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      const afterShift = `${source}\n${prefix}`;
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(afterShift.length);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      expect(h.pressBackspace()).toBe(true);
      expect(h.state.doc.toString()).toBe(source);
      expect(h.state.selection.main.head).toBe(source.length);
      expect(pendingContainerHardBreak(h.state)).toBeNull();
      h.undo();
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      h.redo();
      expect(h.state.doc.toString()).toBe(source);
    },
  );

  it.each([
    { name: "quote", source: "> 甲\n> 尾", afterShift: "> 甲\n> \n> 尾" },
    { name: "list", source: "- 甲\n  尾", afterShift: "- 甲\n  \n  尾" },
  ])(
    "immediate Backspace reuses the existing LF before following text ($name)",
    ({ source, afterShift }) => {
      const h = createHarness(source, 3);
      expect(h.pressShiftEnter()).toBe(true);
      expect(h.state.doc.toString()).toBe(afterShift);
      expect(h.state.selection.main.head).toBe(6);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      expect(h.pressBackspace()).toBe(true);
      expect(h.state.doc.toString()).toBe(source);
      expect(h.state.selection.main.head).toBe(3);
      expect(pendingContainerHardBreak(h.state)).toBeNull();
    },
  );

  it.each([
    { source: "> 甲", afterType: "> 甲\\\n> 乙", afterDelete: "> 甲\n> " },
    { source: "- 甲", afterType: "- 甲\\\n  乙", afterDelete: "- 甲\n  " },
    { source: "- [ ] 甲", afterType: "- [ ] 甲\\\n      乙", afterDelete: "- [ ] 甲\n      " },
  ])(
    "deleting typed continuation content keeps pending; the next Backspace cancels it ($source)",
    ({ source, afterType, afterDelete }) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      h.type("乙");
      expect(h.state.doc.toString()).toBe(afterType);
      const end = h.state.doc.length;
      h.view.dispatch(
        h.state.update({
          changes: { from: end - 1, to: end },
          selection: EditorSelection.cursor(end - 1),
          userEvent: "delete.backward",
        }),
      );
      expect(h.state.doc.toString()).toBe(afterDelete);
      expect(pendingContainerHardBreak(h.state)).not.toBeNull();
      expect(h.pressBackspace()).toBe(true);
      expect(h.state.doc.toString()).toBe(source);
      expect(h.state.selection.main.head).toBe(source.length);
      expect(pendingContainerHardBreak(h.state)).toBeNull();
    },
  );

  it("typed continuation before an existing following line keeps the LF and cancels in one Backspace", () => {
    const source = "> 甲\n> 后文";
    const h = createHarness(source, 3);
    expect(h.pressShiftEnter()).toBe(true);
    h.type("乙");
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙\n> 后文");
    const yi = h.state.doc.toString().indexOf("乙");
    h.view.dispatch(
      h.state.update({
        changes: { from: yi, to: yi + 1 },
        selection: EditorSelection.cursor(yi),
        userEvent: "delete.backward",
      }),
    );
    expect(h.state.doc.toString()).toBe("> 甲\n> \n> 后文");
    expect(pendingContainerHardBreak(h.state)).not.toBeNull();
    expect(h.pressBackspace()).toBe(true);
    expect(h.state.doc.toString()).toBe(source);
    expect(h.state.selection.main.head).toBe(3);
    expect(pendingContainerHardBreak(h.state)).toBeNull();
  });

  it("does not treat hand-written or ordinary Enter text as an auto continuation", () => {
    const literal = createHarness("> 甲\\\n> 乙", 7);
    expect(deleteContainerContinuationBackward(literal.view)).toBe(false);
    expect(literal.state.doc.toString()).toBe("> 甲\\\n> 乙");
    literal.pressBackspace();
    expect(literal.state.doc.toString()).not.toBe("> 甲乙");

    const handwrittenQuote = createHarness("> 甲\n> 乙", 6);
    expect(deleteContainerContinuationBackward(handwrittenQuote.view)).toBe(false);
    handwrittenQuote.pressBackspace();
    expect(handwrittenQuote.state.doc.toString()).toBe("> 甲\n乙");
    expect(handwrittenQuote.state.selection.main.head).toBe(4);

    const normalQuoteEnter = createHarness("> 甲", 3);
    expect(normalQuoteEnter.pressEnter()).toBe(true);
    expect(normalQuoteEnter.state.doc.toString()).toBe("> 甲\n> ");
    expect(pendingContainerHardBreak(normalQuoteEnter.state)).toBeNull();
    expect(trackedContainerHardBreaks(normalQuoteEnter.state)).toEqual([]);
    expect(deleteContainerContinuationBackward(normalQuoteEnter.view)).toBe(false);
    normalQuoteEnter.pressBackspace();
    expect(normalQuoteEnter.state.doc.toString()).toBe("> 甲\n");

    const normalListEnter = createHarness("- 甲", 3);
    expect(normalListEnter.pressEnter()).toBe(true);
    expect(normalListEnter.state.doc.toString()).toBe("- 甲\n- ");
    expect(pendingContainerHardBreak(normalListEnter.state)).toBeNull();
    expect(trackedContainerHardBreaks(normalListEnter.state)).toEqual([]);
    expect(deleteContainerContinuationBackward(normalListEnter.view)).toBe(false);
  });

  it("stays out of source mode, compositions, selections, and invalidated identities", () => {
    const source = createHarness("> 甲", 3, "source");
    expect(source.pressShiftEnter()).toBe(false);
    expect(deleteContainerContinuationBackward(source.view)).toBe(false);
    expect(source.state.doc.toString()).toBe("> 甲");

    const selected = createHarness("> 甲乙", 3);
    expect(selected.pressShiftEnter()).toBe(true);
    selected.view.dispatch(
      selected.state.update({
        selection: EditorSelection.range(5, 7),
        annotations: [Transaction.addToHistory.of(false)],
      }),
    );
    expect(deleteContainerContinuationBackward(selected.view)).toBe(false);
    expect(selected.state.doc.toString()).toBe("> 甲\\\n> 乙");

    const multi = createHarness("> 甲乙", 3);
    expect(multi.pressShiftEnter()).toBe(true);
    multi.view.dispatch(
      multi.state.update({
        selection: EditorSelection.create([EditorSelection.cursor(7), EditorSelection.cursor(3)]),
        annotations: [Transaction.addToHistory.of(false)],
      }),
    );
    expect(deleteContainerContinuationBackward(multi.view)).toBe(false);

    const composing = createHarness("> 甲乙", 3);
    expect(composing.pressShiftEnter()).toBe(true);
    composing.setCompositionActive(true);
    expect(deleteContainerContinuationBackward(composing.view)).toBe(false);
    expect(composing.state.doc.toString()).toBe("> 甲\\\n> 乙");

    const invalidated = createHarness("> 甲乙", 3);
    expect(invalidated.pressShiftEnter()).toBe(true);
    invalidated.view.dispatch(
      invalidated.state.update({
        changes: { from: 5, to: 7, insert: "  " },
        selection: EditorSelection.cursor(7),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    expect(deleteContainerContinuationBackward(invalidated.view)).toBe(false);
  });

  it.each([
    {
      name: "quote",
      source: "> 甲",
      afterType: "> 甲\\\n> 乙",
      deleteFrom: 0,
      deleteTo: 2,
      expected: "甲\n> 乙",
    },
    {
      name: "unordered list",
      source: "- 甲",
      afterType: "- 甲\\\n  乙",
      deleteFrom: 0,
      deleteTo: 2,
      expected: "甲\n  乙",
    },
    {
      name: "task item",
      source: "- [ ] 甲",
      afterType: "- [ ] 甲\\\n      乙",
      deleteFrom: 0,
      deleteTo: 6,
      expected: "甲\n      乙",
    },
  ])(
    "heals a committed marker when container markup before it is deleted, and undo/redo restores it ($name)",
    async ({ source, afterType, deleteFrom, deleteTo, expected }) => {
      const h = createHarness(source);
      expect(h.pressShiftEnter()).toBe(true);
      h.type("乙");
      expect(h.state.doc.toString()).toBe(afterType);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 650));
      h.view.dispatch(
        h.state.update({
          changes: { from: deleteFrom, to: deleteTo },
          selection: EditorSelection.cursor(deleteFrom),
          annotations: [authorizeWysiwygProtectedChange.of(true)],
          userEvent: "delete.backward",
        }),
      );
      expect(h.state.doc.toString()).toBe(expected);
      expect(trackedContainerHardBreaks(h.state)).toEqual([]);
      h.undo();
      expect(h.state.doc.toString()).toBe(afterType);
      expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
      h.redo();
      expect(h.state.doc.toString()).toBe(expected);
      expect(trackedContainerHardBreaks(h.state)).toEqual([]);
    },
  );

  it("maps committed marker identity across edits before it without deleting a valid marker", () => {
    const h = createHarness("> 甲");
    expect(h.pressShiftEnter()).toBe(true);
    h.type("乙");
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙");
    h.view.dispatch(
      h.state.update({
        changes: { from: 2, insert: "X" },
        selection: EditorSelection.cursor(3),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    expect(h.state.doc.toString()).toBe("> X甲\\\n> 乙");
    expect(trackedContainerHardBreaks(h.state)).toHaveLength(1);
    expect(trackedContainerHardBreaks(h.state)[0]?.position).toBe(4);
    expect(trackedContainerHardBreaks(h.state)[0]?.anchor).toBe(0);
  });

  it("maps newline and anchor after edits before the marker, delete continuation, retype and undo/redo", async () => {
    const h = createHarness("> 甲");
    expect(h.pressShiftEnter()).toBe(true);
    h.type("乙");
    h.view.dispatch(
      h.state.update({
        changes: { from: 2, insert: "X" },
        selection: EditorSelection.cursor(3),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    expect(h.state.doc.toString()).toBe("> X甲\\\n> 乙");
    expect(trackedContainerHardBreaks(h.state)).toMatchObject([{ position: 4, anchor: 0 }]);
    await new Promise((resolve) => setTimeout(resolve, 650));
    const yi = h.state.doc.toString().indexOf("乙");
    h.view.dispatch(
      h.state.update({
        changes: { from: yi, to: yi + 1 },
        selection: EditorSelection.cursor(yi),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "delete.backward",
      }),
    );
    expect(h.state.doc.toString()).toBe("> X甲\n> ");
    expect(trackedContainerHardBreaks(h.state)).toEqual([]);
    expect(pendingContainerHardBreak(h.state)).toMatchObject({
      newline: 4,
      anchor: 0,
      prefix: "> ",
    });
    await new Promise((resolve) => setTimeout(resolve, 650));
    h.type("丙");
    expect(h.state.doc.toString()).toBe("> X甲\\\n> 丙");
    expect(trackedContainerHardBreaks(h.state)).toMatchObject([{ position: 4, anchor: 0 }]);
    h.undo();
    expect(h.state.doc.toString()).toBe("> X甲\n> ");
    expect(pendingContainerHardBreak(h.state)).toMatchObject({ newline: 4, anchor: 0 });
    h.redo();
    expect(h.state.doc.toString()).toBe("> X甲\\\n> 丙");
    expect(trackedContainerHardBreaks(h.state)).toMatchObject([{ position: 4, anchor: 0 }]);
  });

  it("heals multiple markers in one transaction and restores pending in final document coordinates", async () => {
    const h = createHarness("> 甲\n\n> 丙", 3);
    expect(h.pressShiftEnter()).toBe(true);
    h.type("乙");
    expect(h.state.doc.toString()).toBe("> 甲\\\n> 乙\n\n> 丙");
    h.view.dispatch(
      h.state.update({
        selection: EditorSelection.cursor(h.state.doc.length),
        annotations: [Transaction.addToHistory.of(false)],
      }),
    );
    expect(h.pressShiftEnter()).toBe(true);
    h.type("丁");
    const twoMarkers = "> 甲\\\n> 乙\n\n> 丙\\\n> 丁";
    expect(h.state.doc.toString()).toBe(twoMarkers);
    expect(trackedContainerHardBreaks(h.state)).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 650));
    const ding = twoMarkers.lastIndexOf("丁");
    h.view.dispatch(
      h.state.update({
        changes: [
          { from: 0, to: 2 },
          { from: ding, to: ding + 1 },
        ],
        selection: EditorSelection.cursor(0),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "delete.backward",
      }),
    );
    expect(h.state.doc.toString()).toBe("甲\n> 乙\n\n> 丙\n> ");
    expect(trackedContainerHardBreaks(h.state)).toEqual([]);
    expect(pendingContainerHardBreak(h.state)).toMatchObject({
      newline: 10,
      anchor: 7,
      prefix: "> ",
    });
    h.view.dispatch(
      h.state.update({
        selection: EditorSelection.cursor(h.state.doc.length),
        annotations: [Transaction.addToHistory.of(false)],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 650));
    h.type("戊");
    expect(h.state.doc.toString()).toBe("甲\n> 乙\n\n> 丙\\\n> 戊");
    expect(pendingContainerHardBreak(h.state)).toBeNull();
    expect(trackedContainerHardBreaks(h.state)).toMatchObject([{ position: 10, anchor: 7 }]);
    h.undo();
    expect(h.state.doc.toString()).toBe("甲\n> 乙\n\n> 丙\n> ");
    expect(pendingContainerHardBreak(h.state)).toMatchObject({ newline: 10, anchor: 7 });
    h.redo();
    expect(h.state.doc.toString()).toBe("甲\n> 乙\n\n> 丙\\\n> 戊");
    expect(trackedContainerHardBreaks(h.state)).toMatchObject([{ position: 10, anchor: 7 }]);
  });

  it("never deletes hand-written backslashes or replacement bytes when markers heal or are replaced", () => {
    const handwritten = createHarness("> 甲\\\n> 乙");
    expect(trackedContainerHardBreaks(handwritten.state)).toEqual([]);
    handwritten.view.dispatch(
      handwritten.state.update({
        changes: { from: 0, to: 2 },
        selection: EditorSelection.cursor(0),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "delete.backward",
      }),
    );
    expect(handwritten.state.doc.toString()).toBe("甲\\\n> 乙");

    const replaced = createHarness("> 甲");
    expect(replaced.pressShiftEnter()).toBe(true);
    replaced.type("乙");
    expect(replaced.state.doc.toString()).toBe("> 甲\\\n> 乙");
    replaced.view.dispatch(
      replaced.state.update({
        changes: { from: 3, to: 4, insert: "Z" },
        selection: EditorSelection.cursor(4),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    expect(replaced.state.doc.toString()).toBe("> 甲Z\n> 乙");
    expect(trackedContainerHardBreaks(replaced.state)).toEqual([]);

    const replacedWithSlash = createHarness("> 甲");
    expect(replacedWithSlash.pressShiftEnter()).toBe(true);
    replacedWithSlash.type("乙");
    replacedWithSlash.view.dispatch(
      replacedWithSlash.state.update({
        changes: { from: 0, to: 4, insert: "手写\\" },
        selection: EditorSelection.cursor(3),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
      }),
    );
    expect(replacedWithSlash.state.doc.toString()).toBe("手写\\\n> 乙");
    expect(trackedContainerHardBreaks(replacedWithSlash.state)).toEqual([]);
  });
});
