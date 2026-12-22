import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type StateCommand,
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
  insertListContinuationFallback,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import { handleBlockquoteEnter } from "../../src/wysiwyg/editing/blockquote-enter.ts";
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
import {
  inspectParagraphSeparators,
  paragraphSeparatorField,
} from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import {
  containerExitParagraphContext,
  containerExitParagraphField,
  proseSplitStateField,
} from "../../src/wysiwyg/editing/prose-split.ts";
import { insertProseParagraphBreak } from "../../src/wysiwyg/editing/paragraph-commands.ts";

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
      containerExitParagraphField,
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
    expect(afterEnter.doc.toString()).toBe("> > 甲\n> >\n> > ");
    expect(afterEnter.selection.main.head).toBe(14);
    expect(typeText(afterEnter, "乙").doc.toString()).toBe("> > 甲\n> >\n> > 乙");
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

function pressListEnter(state: EditorState): EditorState {
  let current = state;
  const handled = insertListContinuationFallback({
    get state() {
      return current;
    },
    dispatch: (transaction: Transaction) => {
      current = transaction.state;
    },
    dom: { querySelector: () => null },
  } as unknown as EditorView);
  expect(handled).toBe(true);
  return current;
}

function runStateCommand(state: EditorState, command: StateCommand): EditorState {
  let current = state;
  const handled = command({
    get state() {
      return current;
    },
    dispatch: (transaction: Transaction) => {
      current = transaction.state;
    },
  });
  expect(handled).toBe(true);
  return current;
}

function separatorAtomicRanges(state: EditorState): readonly [number, number][] {
  const ranges: [number, number][] = [];
  state.field(paragraphSeparatorField).atomicRanges.between(0, state.doc.length, (from, to) => {
    ranges.push([from, to]);
  });
  return ranges;
}

const CONTAINER_ENTER_CASES: readonly {
  readonly label: string;
  readonly source: string;
  readonly enter: (state: EditorState) => EditorState;
}[] = [
  { label: "引用", source: "> 甲", enter: pressQuoteEnter },
  { label: "无序列表", source: "- 甲", enter: pressListEnter },
  { label: "任务列表", source: "- [x] 甲", enter: pressListEnter },
  { label: "有序列表", source: "9. 甲", enter: pressListEnter },
];

describe("退出容器形成的新段分隔投影与连续按键", () => {
  for (const { label, source, enter } of CONTAINER_ENTER_CASES) {
    it(`${label}：连续 Enter、额外空行停靠、立即 Backspace 还原与后续键入`, () => {
      const contentEnd = source.length;
      const newParagraphStart = contentEnd + 2;
      let state = createState(source, EditorSelection.cursor(contentEnd));
      state = enter(state);
      state = enter(state);
      expect(state.doc.toString()).toBe(`${source}\n\n`);
      expect(state.selection.main.head).toBe(newParagraphStart);
      expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);
      expect(separatorAtomicRanges(state)).toEqual([
        [state.doc.line(2).from - 1, state.doc.line(2).from + 1],
      ]);
      expect(containerExitParagraphContext(state)).not.toBeNull();

      // 在新段开头再按 Enter：多出一行；原退出形成的分隔行仍受保护，额外空行可停靠。
      state = runStateCommand(state, insertProseParagraphBreak);
      expect(state.doc.toString()).toBe(`${source}\n\n\n`);
      expect(state.selection.main.head).toBe(contentEnd + 3);
      expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);
      expect(inspectParagraphSeparators(state)).not.toContain(state.doc.line(3).from);
      expect(separatorAtomicRanges(state)).toEqual([
        [state.doc.line(2).from - 1, state.doc.line(2).from + 1],
      ]);

      // 立即 Backspace 还原第三次 Enter，退出上下文的锚点随之回到原新段行。
      state = runStateCommand(state, deleteMarkdownMarkupBackward);
      expect(state.doc.toString()).toBe(`${source}\n\n`);
      expect(state.selection.main.head).toBe(newParagraphStart);
      expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);

      // 在新段输入正文：分隔行保持投影，不在新段开头吞字。
      state = typeText(state, "乙");
      expect(state.doc.toString()).toBe(`${source}\n\n乙`);
      expect(state.selection.main.head).toBe(newParagraphStart + 1);
      expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);
    });

    it(`${label}：已有尾随 LF 与下方原文时保留换行/正文并投影上下分隔行`, () => {
      const contentEnd = source.length;
      for (const post of ["\n", "\n\n后文"] as const) {
        const raw = `${source}${post}`;
        const expectedSeparatorLines = post === "\n\n后文" ? [2, 4] : [2];
        let state = createState(raw, EditorSelection.cursor(contentEnd));
        state = enter(state);
        state = enter(state);
        expect(state.doc.toString()).toBe(`${source}\n\n${post}`);
        expect(state.selection.main.head).toBe(contentEnd + 2);
        expect(inspectParagraphSeparators(state)).toEqual(
          expectedSeparatorLines.map((lineNumber) => state.doc.line(lineNumber).from),
        );

        const typed = typeText(state, "乙");
        expect(typed.doc.toString()).toBe(`${source}\n\n乙${post}`);
        expect(typed.selection.main.head).toBe(contentEnd + 3);
        expect(inspectParagraphSeparators(typed)).toEqual(
          expectedSeparatorLines.map((lineNumber) => typed.doc.line(lineNumber).from),
        );
      }
    });
  }

  it("退出后编辑范围删除 / 同长度整文档替换 / 撤销不会遗留旧分隔标识", () => {
    const source = "> 甲";
    const exited = pressQuoteEnter(pressQuoteEnter(createState(source, EditorSelection.cursor(3))));
    expect(exited.doc.toString()).toBe("> 甲\n\n");
    expect(inspectParagraphSeparators(exited)).toEqual([exited.doc.line(2).from]);

    // 在退出新段输入乙后，再范围删除该字符：边界变化清除上下文，旧标识不留在空行上。
    const typed = typeText(exited, "乙");
    expect(inspectParagraphSeparators(typed)).toEqual([typed.doc.line(2).from]);
    const rangeDeleted = typed.update({
      changes: { from: typed.doc.line(3).from, to: typed.doc.line(3).to, insert: "" },
      selection: EditorSelection.cursor(typed.doc.line(3).from),
      userEvent: "delete",
    }).state;
    expect(rangeDeleted.doc.toString()).toBe("> 甲\n\n");
    expect(containerExitParagraphContext(rangeDeleted)).toBeNull();
    expect(inspectParagraphSeparators(rangeDeleted)).toEqual([]);

    // 同长度另一文件：清除状态，不继承旧标识（宿主整文档同步带受保护变更放行标记）。
    const replaced = exited.update({
      changes: { from: 0, to: exited.doc.length, insert: "> 乙\n\n" },
      selection: EditorSelection.cursor(0),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input",
    }).state;
    expect(replaced.doc.length).toBe(exited.doc.length);
    expect(containerExitParagraphContext(replaced)).toBeNull();
    expect(inspectParagraphSeparators(replaced)).toEqual([]);

    // 撤销/重做全文替换：旧退出标识不会复活。
    const undone = runStateCommand(replaced, undo);
    expect(undone.doc.toString()).toBe("> 甲\n\n");
    expect(containerExitParagraphContext(undone)).toBeNull();
    expect(inspectParagraphSeparators(undone)).toEqual([]);
    const redone = runStateCommand(undone, redo);
    expect(redone.doc.toString()).toBe("> 乙\n\n");
    expect(containerExitParagraphContext(redone)).toBeNull();
    expect(inspectParagraphSeparators(redone)).toEqual([]);
  });

  it("改过后文再撤销：局部退出边界仍有效且不吞掉额外空行", () => {
    const source = "> 甲";
    const post = "\n\n后文";
    let state = createState(`${source}${post}`, EditorSelection.cursor(3));
    state = pressQuoteEnter(state);
    state = pressQuoteEnter(state);
    expect(state.doc.toString()).toBe(`${source}\n\n${post}`);
    expect(inspectParagraphSeparators(state)).toEqual([
      state.doc.line(2).from,
      state.doc.line(4).from,
    ]);

    // 修改后文后，退出边界仍只覆盖与容器/新段相邻的两个结构分隔行。
    const end = state.doc.length;
    const edited = state.update({
      changes: { from: end, insert: "X" },
      selection: EditorSelection.cursor(end + 1),
      userEvent: "input.type",
    }).state;
    expect(edited.doc.toString()).toBe(`${source}\n\n${post}X`);
    expect(inspectParagraphSeparators(edited)).toEqual([
      edited.doc.line(2).from,
      edited.doc.line(4).from,
    ]);

    // 撤销后文修改：回到退出态，分隔行与普通可停靠空行边界保持精确。
    const undone = runStateCommand(edited, undo);
    expect(undone.doc.toString()).toBe(`${source}\n\n${post}`);
    expect(inspectParagraphSeparators(undone)).toEqual([
      undone.doc.line(2).from,
      undone.doc.line(4).from,
    ]);

    // 在新段处刻意多按一次 Enter 多留一行：原退出上下分隔行仍受保护，额外空行可停靠。
    const extraAt = undone.doc.line(3).from;
    const withExtra = undone.update({
      changes: { from: extraAt, insert: "\n" },
      selection: EditorSelection.cursor(extraAt + 1),
      userEvent: "input",
    }).state;
    expect(withExtra.doc.toString()).toBe(`${source}\n\n\n${post}`);
    expect(inspectParagraphSeparators(withExtra)).toEqual([
      withExtra.doc.line(2).from,
      withExtra.doc.line(5).from,
    ]);
    expect(inspectParagraphSeparators(withExtra)).not.toContain(withExtra.doc.line(3).from);
  });
});
