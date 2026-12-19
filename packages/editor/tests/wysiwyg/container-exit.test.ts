import { history } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import { authorizeWysiwygProtectedChange } from "../../src/wysiwyg/state/change-authorization.ts";
import {
  deleteMarkdownMarkupBackward,
  handleBlockquoteEnter,
  insertListContinuationFallback,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
  planContainerExit,
} from "../../src/wysiwyg/editing/container-exit.ts";
import { paragraphSeparatorField } from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import { proseSplitStateField } from "../../src/wysiwyg/editing/prose-split.ts";

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions("wysiwyg"),
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      proseSplitStateField,
      paragraphSeparatorField,
      containerExitRestoreField,
      containerContinuationMarkerField,
      wysiwygChangeProtection,
    ],
  });
}

interface Harness {
  readonly state: EditorState;
  dispatch(transaction: Transaction): void;
  readonly current: () => EditorState;
}

function createHarness(state: EditorState): Harness {
  let current = state;
  return {
    get state() {
      return current;
    },
    dispatch(transaction) {
      current = transaction.state;
    },
    current: () => current,
  };
}

function pressQuoteEnter(state: EditorState): EditorState {
  let current = state;
  const handled = handleBlockquoteEnter({
    get state() {
      return current;
    },
    dispatch: (transaction: Transaction) => {
      current = transaction.state;
    },
  } as unknown as EditorView);
  expect(handled).toBe(true);
  return current;
}

function typeText(state: EditorState, text: string): EditorState {
  const head = state.selection.main.head;
  return state.update({
    changes: { from: head, insert: text },
    selection: EditorSelection.cursor(head + text.length),
    userEvent: "input.type",
  }).state;
}

describe("嵌套引用逐层退出与空引用行分隔", () => {
  it("非空嵌套引用续行保留完整前缀", () => {
    const afterEnter = pressQuoteEnter(createState("> > 甲", EditorSelection.cursor(5)));
    expect(afterEnter.doc.toString()).toBe("> > 甲\n> > ");
    expect(afterEnter.selection.main.head).toBe(10);
    expect(typeText(afterEnter, "乙").doc.toString()).toBe("> > 甲\n> > 乙");
  });

  it("空嵌套引用行退出一层仍留在外层引用，用空引用行隔开 lazy continuation", () => {
    const afterFirst = pressQuoteEnter(createState("> > 甲", EditorSelection.cursor(5)));
    const afterSecond = pressQuoteEnter(afterFirst);
    expect(afterSecond.doc.toString()).toBe("> > 甲\n>\n> ");
    expect(afterSecond.selection.main.head).toBe(10);
    expect(typeText(afterSecond, "乙").doc.toString()).toBe("> > 甲\n>\n> 乙");
  });

  it("再退出外层引用回到正文新段，并保留后文；立即退格无损还原", () => {
    let state = createState("> > 甲\n\n后文", EditorSelection.cursor(5));
    for (const _ of [0, 1, 2]) {
      state = pressQuoteEnter(state);
    }
    expect(state.doc.toString()).toBe("> > 甲\n\n\n\n后文");
    // 立即 Backspace 无损还原最初嵌套容器末尾与后文。
    const restored = runBackspace(state);
    expect(restored.handled).toBe(true);
    expect(restored.state.doc.toString()).toBe("> > 甲\n\n后文");
    expect(restored.state.selection.main.head).toBe(5);

    let typingState = createState("> > 甲\n\n后文", EditorSelection.cursor(5));
    for (const _ of [0, 1, 2]) {
      typingState = pressQuoteEnter(typingState);
    }
    const typed = typeText(typingState, "乙");
    expect(typed.doc.toString()).toBe("> > 甲\n\n乙\n\n后文");
  });
});

function runBackspace(state: EditorState): { handled: boolean; state: EditorState } {
  let next = state;
  let handled = false;
  const harness = createHarness(state);
  handled = deleteMarkdownMarkupBackward({
    get state() {
      return harness.state;
    },
    dispatch(transaction) {
      harness.dispatch(transaction);
      next = harness.current();
    },
  });
  return { handled, state: next };
}

describe("引用内列表退出留在外层引用", () => {
  it("空列表项退出一层，产生空引用分隔行与外层新段行", () => {
    const state = createState("> - 甲\n> - ", EditorSelection.cursor(10)).update({
      selection: EditorSelection.cursor(10),
    }).state;
    const harness = createHarness(state);
    const handled = insertListContinuationFallback({
      get state() {
        return harness.state;
      },
      dispatch: (transaction: Transaction) => harness.dispatch(transaction),
      dom: { querySelector: () => null },
    } as unknown as EditorView);
    expect(handled).toBe(true);
    expect(harness.current().doc.toString()).toBe("> - 甲\n>\n> ");
  });
});

describe("退出规划：文末换行与空引用分隔行吸收", () => {
  it("文末退出保留原尾随换行，并把新段行放在既有末尾空行之前", () => {
    const state = createState("> 甲\n> \n", EditorSelection.cursor(6));
    const line = state.doc.line(2);
    const plan = planContainerExit(state, line);
    expect(plan).not.toBeNull();
    const exited = state.update({
      changes: plan!.specs as never,
      annotations: authorizeWysiwygProtectedChange.of(true),
    }).state;
    expect(exited.doc.toString()).toBe("> 甲\n\n\n");
    expect(plan!.restore.inverseChanges.length).toBeGreaterThan(0);
  });

  it("顶层引用退出吸收上方空引用行，只清空容器标记", () => {
    const state = createState("> > 甲\n>\n> \n\n后文", EditorSelection.cursor(10));
    const line = state.doc.line(3);
    const plan = planContainerExit(state, line, {
      absorbPrecedingEmptyQuoteLines: true,
      collapseContinuationLine: true,
    });
    expect(plan).not.toBeNull();
    const exited = state.update({
      changes: plan!.specs as never,
      annotations: authorizeWysiwygProtectedChange.of(true),
    }).state;
    expect(exited.doc.toString()).toBe("> > 甲\n\n\n\n后文");
    const restored = exited.update({
      changes: plan!.restore.inverseChanges as never,
      annotations: authorizeWysiwygProtectedChange.of(true),
    }).state;
    expect(restored.doc.toString()).toBe("> > 甲\n\n后文");
    expect(plan!.restore.restoreSelection.main.head).toBe(5);
  });
});
