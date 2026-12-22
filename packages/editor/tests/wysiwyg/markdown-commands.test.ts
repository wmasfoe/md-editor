import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  Transaction,
  type SelectionRange,
  type StateCommand,
  type TransactionSpec,
} from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { createModeExtensions, editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  continueMarkdownMarkup,
  createMarkdownStructuredCommandExtensions,
  deleteMarkdownMarkupBackward,
  handleContinuationLineEnter,
  indentMarkdownList,
  insertListContinuationFallback,
  outdentMarkdownList,
  toggleTaskMarkerAt,
  toggleSelectedTasks,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import { handleBlockquoteEnter } from "../../src/wysiwyg/editing/blockquote-enter.ts";
import { enterSelectedTableCell } from "../../src/wysiwyg/widgets/table/index.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { lineBreakProjectionField } from "../../src/wysiwyg/projections/line-break-projection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
} from "../../src/wysiwyg/editing/container-exit.ts";
import { proseSplitStateField } from "../../src/wysiwyg/editing/prose-split.ts";
import { recentTypedMarkerField } from "../../src/wysiwyg/editing/hard-break-typed-marker.ts";
import { hardBreakProtectionExtension } from "../../src/wysiwyg/editing/hard-break-protection.ts";
import {
  handleHardBreakInput,
  hardBreakSessionField,
  insertHardBreak,
} from "../../src/wysiwyg/editing/hard-break-commands.ts";

interface CommandResult {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactionCount: number;
  readonly userEvents: readonly string[];
}

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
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
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
      createMarkdownStructuredCommandExtensions(),
    ],
  });
}

/** 含硬换行 / 容器退出全部字段的完整编辑状态（用于真实 Shift+Enter 回归）。 */
function createFullEditingState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(doc.length),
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
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      lineBreakProjectionField,
      hardBreakSessionField,
      recentTypedMarkerField,
      proseSplitStateField,
      containerExitRestoreField,
      containerContinuationMarkerField,
      hardBreakProtectionExtension,
      wysiwygChangeProtection,
      createMarkdownStructuredCommandExtensions(),
    ],
  });
}

function runCommand(state: EditorState, command: StateCommand): CommandResult {
  let nextState = state;
  let transactionCount = 0;
  const userEvents: string[] = [];
  const handled = command({
    state,
    dispatch(transaction) {
      transactionCount += 1;
      nextState = transaction.state;
      for (const event of [
        "input",
        "input.indent",
        "input.task-toggle",
        "delete",
        "delete.dedent",
      ]) {
        if (transaction.isUserEvent(event)) {
          userEvents.push(event);
        }
      }
    },
  });
  return { handled, state: nextState, transactionCount, userEvents };
}

interface ContinuationResult {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactionCount: number;
}

function runContinuationEnter(state: EditorState, composing = false): ContinuationResult {
  let nextState = state;
  let transactionCount = 0;
  const view = {
    get state() {
      return state;
    },
    composing,
    dispatch(transaction: Transaction) {
      transactionCount += 1;
      nextState = transaction.state;
    },
  } as unknown as EditorView;
  const handled = handleContinuationLineEnter(view);
  return { handled, state: nextState, transactionCount };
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

/** 通过真实 keymap Enter 绑定走完整结构化 Enter 决策链。 */
function runStructuredEnter(state: EditorState, composing = false): ContinuationResult {
  let nextState = state;
  let transactionCount = 0;
  const view = {
    get state() {
      return nextState;
    },
    composing,
    dispatch(transaction: Transaction) {
      transactionCount += 1;
      nextState = transaction.state;
    },
    dom: { querySelector: () => null },
  } as unknown as EditorView;
  const handled = structuredEnterBinding(state)?.run?.(view) ?? false;
  return { handled, state: nextState, transactionCount };
}

function typeAtCursor(state: EditorState, text: string): EditorState {
  const head = state.selection.main.head;
  return state.update({
    changes: { from: head, insert: text },
    selection: EditorSelection.cursor(head + text.length),
    userEvent: "input.type",
  }).state;
}

describe("renderer-owned Markdown structured commands", () => {
  it.each([
    ["- item", "- item\n- "],
    ["* item", "* item\n* "],
    ["+ item", "+ item\n+ "],
    ["9) item", "9) item\n10) "],
    ["> > quote", "> > quote\n> > "],
    ["- [x] done", "- [x] done\n- [ ] "],
  ])("continues %s from parser context in one transaction", (doc, expected) => {
    const result = runCommand(
      createState(doc, EditorSelection.cursor(doc.length)),
      continueMarkdownMarkup,
    );

    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.from).toBe(expected.length);
  });

  it("exits empty top-level and nested list items in one transaction", () => {
    const topLevel = runCommand(
      createState("- ", EditorSelection.cursor(2)),
      continueMarkdownMarkup,
    );
    const nestedDoc = "- parent\n  - ";
    const nested = runCommand(
      createState(nestedDoc, EditorSelection.cursor(nestedDoc.length)),
      continueMarkdownMarkup,
    );

    expect(topLevel.state.doc.toString()).toBe("");
    expect(topLevel.transactionCount).toBe(1);
    expect(nested.state.doc.toString()).toBe("- parent\n- ");
    expect(nested.transactionCount).toBe(1);
  });

  it("continues compatible multi-cursors atomically and rejects an incompatible range", () => {
    const doc = "- one\n- two";
    const compatible = createState(
      doc,
      EditorSelection.create([
        EditorSelection.cursor(doc.indexOf("one") + 3),
        EditorSelection.cursor(doc.length),
      ]),
    );
    const result = runCommand(compatible, continueMarkdownMarkup);
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("- one\n- \n- two\n- ");
    expect(result.state.selection.ranges).toHaveLength(2);

    const incompatible = createState(
      doc,
      EditorSelection.create([
        EditorSelection.cursor(doc.indexOf("one") + 3),
        EditorSelection.range(doc.indexOf("two"), doc.length),
      ]),
    );
    expect(runCommand(incompatible, continueMarkdownMarkup)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: incompatible,
    });
  });

  it("indents and outdents list markers after quote prefixes with one mapped transaction", () => {
    const doc = "> - one\n> - two";
    const selected = createState(
      doc,
      EditorSelection.create([
        EditorSelection.cursor(doc.indexOf("one") + 1),
        EditorSelection.cursor(doc.indexOf("two") + 1),
      ]),
    );
    const indented = runCommand(selected, indentMarkdownList);

    expect(indented).toMatchObject({ handled: true, transactionCount: 1 });
    expect(indented.state.doc.toString()).toBe(">   - one\n>   - two");
    expect(indented.state.selection.ranges).toHaveLength(2);

    const outdented = runCommand(indented.state, outdentMarkdownList);
    expect(outdented).toMatchObject({ handled: true, transactionCount: 1 });
    expect(outdented.state.doc.toString()).toBe(doc);
  });

  it("rejects mixed list/plain Tab and top-level Shift-Tab without partial changes", () => {
    const doc = "- item\n\nplain";
    const mixed = createState(
      doc,
      EditorSelection.create([
        EditorSelection.cursor(doc.indexOf("item") + 1),
        EditorSelection.cursor(doc.indexOf("plain") + 1),
      ]),
    );
    expect(runCommand(mixed, indentMarkdownList)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: mixed,
    });

    const topLevel = createState("- item", EditorSelection.cursor(3));
    expect(runCommand(topLevel, outdentMarkdownList)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: topLevel,
    });
  });

  it("Backspace outdents a nested item before removing its top-level list semantics", () => {
    const nestedDoc = "- parent\n  - child";
    const nestedContentStart = nestedDoc.indexOf("child");
    const first = runCommand(
      createState(nestedDoc, EditorSelection.cursor(nestedContentStart)),
      deleteMarkdownMarkupBackward,
    );

    expect(first).toMatchObject({ handled: true, transactionCount: 1 });
    expect(first.state.doc.toString()).toBe("- parent\n- child");
    const second = runCommand(first.state, deleteMarkdownMarkupBackward);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe("- parent\n  child");
  });

  it("Backspace resolves the visible task-text boundary before outdenting", () => {
    const doc = "- parent\n  - [x] child";
    const result = runCommand(
      createState(doc, EditorSelection.cursor(doc.indexOf("child"))),
      deleteMarkdownMarkupBackward,
    );

    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("- parent\n- [x] child");
  });

  it("toggles exact task marker selections once, preserves directions, and undo/redo is exact", () => {
    const doc = "- [ ] pending\n- [X] done";
    const base = createState(doc);
    const tasks = base.field(markdownRangeIndexField).byKind("task");
    const firstMarker = tasks[0].markerRanges[0];
    const secondMarker = tasks[1].markerRanges[0];
    const selected = base.update({
      selection: EditorSelection.create([
        EditorSelection.range(firstMarker.from, firstMarker.to),
        EditorSelection.range(secondMarker.to, secondMarker.from),
      ]),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    const toggled = runCommand(selected, toggleSelectedTasks);

    expect(toggled).toMatchObject({ handled: true, transactionCount: 1 });
    expect(toggled.state.doc.toString()).toBe("- [x] pending\n- [ ] done");
    expect(toggled.state.selection.ranges.map((range) => range.anchor > range.head)).toEqual([
      false,
      true,
    ]);

    const undone = runCommand(toggled.state, undo);
    expect(undone.state.doc.toString()).toBe(doc);
    expect(undone.transactionCount).toBe(1);
    const redone = runCommand(undone.state, redo);
    expect(redone.state.doc.toString()).toBe("- [x] pending\n- [ ] done");
  });

  it("rejects mixed task selections without mutation", () => {
    const doc = "- [ ] task\nplain";
    const base = createState(doc);
    const marker = base.field(markdownRangeIndexField).byKind("task")[0].markerRanges[0];
    const selected = base.update({
      selection: EditorSelection.create([
        EditorSelection.range(marker.from, marker.to),
        EditorSelection.range(doc.indexOf("plain"), doc.length),
      ]),
      annotations: Transaction.addToHistory.of(false),
    }).state;

    expect(runCommand(selected, toggleSelectedTasks)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: selected,
    });
  });

  it("uses the same one-transaction task toggle for the pointer widget path", () => {
    const doc = "- [ ] task";
    const state = createState(doc);
    const task = state.field(markdownRangeIndexField).byKind("task")[0];
    const marker = task.markerRanges[0];
    let nextState = state;
    let transactionCount = 0;
    let focusCount = 0;
    const view = {
      state,
      composing: false,
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        transactionCount += 1;
        nextState = state.update(spec).state;
      },
      focus() {
        focusCount += 1;
      },
    } as unknown as EditorView;

    expect(toggleTaskMarkerAt(view, { recordId: task.id, from: marker.from, to: marker.to })).toBe(
      true,
    );
    expect(transactionCount).toBe(1);
    expect(focusCount).toBe(1);
    expect(nextState.doc.toString()).toBe("- [x] task");

    expect(
      toggleTaskMarkerAt({ ...view, composing: true } as unknown as EditorView, {
        recordId: task.id,
        from: marker.from,
        to: marker.to,
      }),
    ).toBe(false);
    expect(transactionCount).toBe(1);
  });

  it("bypasses every structural command while a composition guard is active", () => {
    const listDoc = "- item";
    const guardedList = createState(listDoc, EditorSelection.cursor(listDoc.length)).update({
      effects: startWysiwygCompositionGuardEffect.of([
        { from: listDoc.length, to: listDoc.length },
      ]),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    for (const command of [
      continueMarkdownMarkup,
      deleteMarkdownMarkupBackward,
      indentMarkdownList,
      outdentMarkdownList,
    ]) {
      expect(runCommand(guardedList, command)).toMatchObject({
        handled: false,
        transactionCount: 0,
        state: guardedList,
      });
    }

    const taskDoc = "- [ ] task";
    const taskBase = createState(taskDoc);
    const marker = taskBase.field(markdownRangeIndexField).byKind("task")[0].markerRanges[0];
    const guardedTask = taskBase.update({
      selection: EditorSelection.range(marker.from, marker.to),
      effects: startWysiwygCompositionGuardEffect.of([marker]),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    expect(runCommand(guardedTask, toggleSelectedTasks)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: guardedTask,
    });
  });

  it("enters the first editable cell from a whole-table selection and clears the atom highlight", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const base = createState(doc);
    const table = base.field(markdownRangeIndexField).byKind("table")[0];
    const selected = base.update({
      selection: EditorSelection.range(table.fullRange.from, table.fullRange.to),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    const cell = { focus: () => {}, ownerDocument: {} };
    const wrapper = { querySelector: vi.fn().mockReturnValue(cell) };
    const dispatch = vi.fn();
    const querySelector = vi.fn().mockReturnValue(wrapper);
    const view = {
      state: selected,
      dispatch,
      dom: { querySelector },
    } as unknown as EditorView;

    expect(enterSelectedTableCell(view)).toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(querySelector).toHaveBeenCalledWith(`.cm-md-table-widget[data-record-id="${table.id}"]`);
    // 无记忆单元格时回退到第一个表头单元格并聚焦。
    expect(wrapper.querySelector).toHaveBeenCalledWith(
      '.cm-md-table-widget__cell[data-row-kind="header"][data-col-index="0"]',
    );
  });

  it("falls through to normal markup commands when the selection is not a whole table", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |";
    const view = (selection: EditorSelection | SelectionRange) =>
      ({
        state: createState(doc, selection),
        dispatch: vi.fn(),
        dom: { querySelector: vi.fn() },
      }) as unknown as EditorView;

    // 空选区：不进入编辑。
    expect(enterSelectedTableCell(view(EditorSelection.cursor(0)))).toBe(false);
    // 光标落在表格文本内部（非整表选区）：不进入编辑。
    const inside = doc.indexOf("1");
    expect(enterSelectedTableCell(view(EditorSelection.cursor(inside)))).toBe(false);
    // 覆盖表格部分范围的选区（不等于整表 fullRange）：不进入编辑。
    const partial = EditorSelection.range(doc.indexOf("1"), doc.indexOf("2") + 1);
    expect(enterSelectedTableCell(view(partial))).toBe(false);
  });

  describe("insertListContinuationFallback(官方续行命令失败时的兜底)", () => {
    function runFallback(doc: string, head: number): { handled: boolean; doc: string } {
      let next: EditorState | null = null;
      const view = {
        state: createState(doc, EditorSelection.cursor(head)),
        dispatch(spec: Parameters<EditorState["update"]>[0]) {
          next = (next ?? view.state).update(spec as never).state;
        },
      } as unknown as EditorView;
      const handled = insertListContinuationFallback(view);
      return { handled, doc: (next ?? view.state).doc.toString() };
    }

    it("无序列表项行末 Enter 插入同级新列表项", () => {
      const doc = "- 甲\n- 乙\n";
      const head = doc.indexOf("乙") + 1; // 行尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- 甲\n- 乙\n- \n");
    });

    it("缩进列表项续行保留缩进", () => {
      const doc = "- 甲\n  - 乙\n";
      const head = doc.indexOf("乙") + 1;
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- 甲\n  - 乙\n  - \n");
    });

    it("有序列表续行序号递增", () => {
      const doc = "1. 甲\n2. 乙\n";
      const head = doc.indexOf("乙") + 1;
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("1. 甲\n2. 乙\n3. \n");
    });

    it("任务项续行补 checkbox", () => {
      const doc = "- [ ] 甲\n- [x] 乙\n";
      const head = doc.indexOf("乙") + 1;
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- [ ] 甲\n- [x] 乙\n- [ ] \n");
    });

    it("光标在空列表项行末 Enter 清除 marker 退出列表", () => {
      const doc = "- 甲\n- \n";
      const head = doc.indexOf("- \n") + 2; // 空列表项末尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      // 退出到正文新段：保留原有文末换行，并生成上分隔空行 + 新段空行。
      expect(result.doc).toBe("- 甲\n\n\n");
    });

    it("光标在空任务项行末 Enter 清除 marker 退出列表", () => {
      const doc = "- [ ] 甲\n- [ ] \n";
      const head = doc.indexOf("- [ ] \n") + 6; // 空任务项末尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- [ ] 甲\n\n\n");
    });

    it("光标在带缩进的空列表项行末 Enter 缩进降级", () => {
      const doc = "- 甲\n  - \n";
      const head = doc.indexOf("  - \n") + 4; // 缩进空列表项末尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- 甲\n- \n");
    });

    it("光标在列表中间(非行尾)不续行", () => {
      const doc = "- 甲乙丙\n- 乙\n";
      const head = doc.indexOf("甲") + 1; // "甲" 之后(行中)
      const result = runFallback(doc, head);
      expect(result.handled).toBe(false);
      expect(result.doc).toBe(doc);
    });

    it("非列表项行不续行", () => {
      const doc = "段落一\n段落二\n";
      const head = doc.indexOf("段落二") + 3; // 行尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(false);
      expect(result.doc).toBe(doc);
    });
  });
});

describe("普通 Enter 在列表/任务/引用续行上的标准续行前缀", () => {
  it.each([
    ["ul hard break lazy", "- 头甲\\\n乙", "- 头甲\\\n乙\n- "],
    ["ul soft lazy", "- 头甲\n乙丁", "- 头甲\n乙丁\n- "],
    ["ul double-space hard break", "- 头甲  \n乙", "- 头甲  \n乙\n- "],
    ["ul hard break explicit", "- 头甲\\\n  乙丁", "- 头甲\\\n  乙丁\n- "],
    ["ol hard break lazy", "10. 头甲\\\n乙", "10. 头甲\\\n乙\n11. "],
    ["ol explicit", "10. 头甲\\\n    乙丁", "10. 头甲\\\n    乙丁\n11. "],
    ["task hard break lazy", "- [x] 头甲\\\n乙", "- [x] 头甲\\\n乙\n- [ ] "],
    ["task explicit", "- [x] 头甲\\\n  乙丁戊", "- [x] 头甲\\\n  乙丁戊\n- [ ] "],
    ["quote hard break lazy", "> 头甲\\\n乙", "> 头甲\\\n乙\n>\n> "],
    ["quote soft lazy", "> 头甲\n乙丁", "> 头甲\n乙丁\n>\n> "],
    ["nested quote lazy", "> > 头甲\\\n乙", "> > 头甲\\\n乙\n> >\n> > "],
    ["nested quote explicit", "> > 头甲\\\n> > 乙丁", "> > 头甲\\\n> > 乙丁\n> >\n> > "],
    ["quote list lazy", "> - 头甲\\\n乙丁", "> - 头甲\\\n乙丁\n> - "],
    ["quote list explicit", "> - 头甲\\\n>   乙丁", "> - 头甲\\\n>   乙丁\n> - "],
    ["nested list lazy", "- 春\n  - 头甲\\\n乙丁戊己庚", "- 春\n  - 头甲\\\n乙丁戊己庚\n  - "],
    ["nested list explicit", "- 春\n  - 头甲\\\n    乙丁", "- 春\n  - 头甲\\\n    乙丁\n  - "],
  ])("%s：行尾 Enter 补标准前缀并在新行继续输入", (_name, doc, expectedAfter) => {
    const result = runContinuationEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expectedAfter);
    expect(result.state.selection.main.head).toBe(expectedAfter.length);
    const typed = typeAtCursor(result.state, "丙");
    expect(typed.doc.toString()).toBe(`${expectedAfter}丙`);
    expect(typed.selection.main.head).toBe(expectedAfter.length + 1);
  });

  it("保留原有硬换行/空白与前文并精确在真实光标处拆行", () => {
    const listDoc = "- 甲\\\n乙丁丙";
    const listLineFrom = listDoc.indexOf("乙");
    const middle = runContinuationEnter(
      createState(listDoc, EditorSelection.cursor(listLineFrom + 1)),
    );
    expect(middle.handled).toBe(true);
    expect(middle.state.doc.toString()).toBe("- 甲\\\n乙\n  丁丙");
    expect(middle.state.selection.main.head).toBe(middle.state.doc.toString().indexOf("丁丙"));
    expect(typeAtCursor(middle.state, "中").doc.toString()).toBe("- 甲\\\n乙\n  中丁丙");

    const quoteDoc = "> > 甲\\\n乙丁丙";
    const quoteLineFrom = quoteDoc.indexOf("乙");
    const quoteMiddle = runContinuationEnter(
      createState(quoteDoc, EditorSelection.cursor(quoteLineFrom + 1)),
    );
    expect(quoteMiddle.state.doc.toString()).toBe("> > 甲\\\n乙\n> >\n> > 丁丙");
    expect(typeAtCursor(quoteMiddle.state, "中").doc.toString()).toBe(
      "> > 甲\\\n乙\n> >\n> > 中丁丙",
    );

    const deepDoc = "> - 甲\\\n>   乙丁丙";
    const deepLineFrom = deepDoc.indexOf("乙");
    const deepMiddle = runContinuationEnter(
      createState(deepDoc, EditorSelection.cursor(deepLineFrom + 1)),
    );
    expect(deepMiddle.state.doc.toString()).toBe("> - 甲\\\n>   乙\n>   丁丙");
    expect(typeAtCursor(deepMiddle.state, "中").doc.toString()).toBe(
      "> - 甲\\\n>   乙\n>   中丁丙",
    );
  });

  it("行首选区/替换选区在真实选区处拆行并补标准前缀", () => {
    const explicitStartDoc = "- 甲\\\n  乙丁丙";
    const explicitStart = runContinuationEnter(
      createState(explicitStartDoc, EditorSelection.cursor(explicitStartDoc.indexOf("乙"))),
    );
    expect(explicitStart.state.doc.toString()).toBe("- 甲\\\n  \n  乙丁丙");
    expect(typeAtCursor(explicitStart.state, "中").doc.toString()).toBe("- 甲\\\n  \n  中乙丁丙");

    const lazyStartDoc = "- 甲\\\n乙丁丙";
    const lazyStart = runContinuationEnter(
      createState(lazyStartDoc, EditorSelection.cursor(lazyStartDoc.indexOf("乙"))),
    );
    expect(lazyStart.state.doc.toString()).toBe("- 甲\\\n\n  乙丁丙");
    expect(typeAtCursor(lazyStart.state, "中").doc.toString()).toBe("- 甲\\\n\n  中乙丁丙");

    const replaceDoc = "- 甲\\\n乙丁丙";
    const replaceAt = replaceDoc.indexOf("丁");
    const replaced = runContinuationEnter(
      createState(replaceDoc, EditorSelection.range(replaceAt, replaceAt + 1)),
    );
    expect(replaced.state.doc.toString()).toBe("- 甲\\\n乙\n  丙");
    expect(typeAtCursor(replaced.state, "中").doc.toString()).toBe("- 甲\\\n乙\n  中丙");

    const reverseDoc = "> > 甲\\\n> > 乙丁丙";
    const reverseAt = reverseDoc.indexOf("丁");
    const reversed = runContinuationEnter(
      createState(reverseDoc, EditorSelection.single(reverseAt + 1, reverseAt)),
    );
    expect(reversed.state.doc.toString()).toBe("> > 甲\\\n> > 乙\n> >\n> > 丙");
    expect(typeAtCursor(reversed.state, "中").doc.toString()).toBe(
      "> > 甲\\\n> > 乙\n> >\n> > 中丙",
    );
  });

  it("撤销精确恢复原始文档与选区，且不产生多余事务", () => {
    const doc = "- 头甲\\\n乙丁";
    const original = createState(doc, EditorSelection.cursor(doc.length));
    const entered = runContinuationEnter(original);
    expect(entered.state.doc.toString()).toBe("- 头甲\\\n乙丁\n- ");
    const undone = runCommand(entered.state, undo);
    expect(undone).toMatchObject({ handled: true, transactionCount: 1 });
    expect(undone.state.doc.toString()).toBe(doc);
    expect(undone.state.selection.main.head).toBe(doc.length);

    const selectionDoc = "- 甲\\\n乙丁丙";
    const selectionAt = selectionDoc.indexOf("丁");
    const selectionSelection = EditorSelection.range(selectionAt, selectionAt + 1);
    const selectionOriginal = createState(selectionDoc, selectionSelection);
    const selectionEntered = runContinuationEnter(selectionOriginal);
    expect(selectionEntered.state.doc.toString()).toBe("- 甲\\\n乙\n  丙");
    const selectionUndone = runCommand(selectionEntered.state, undo);
    expect(selectionUndone.state.doc.toString()).toBe(selectionDoc);
    expect(selectionUndone.state.selection.ranges).toHaveLength(1);
    expect(selectionUndone.state.selection.main.from).toBe(selectionAt);
    expect(selectionUndone.state.selection.main.to).toBe(selectionAt + 1);
  });

  it.each([
    ["first-line ul", "- 头甲"],
    ["first-line ordered", "10. 头甲"],
    ["first-line task", "- [x] 头甲"],
    ["first-line quote", "> 头甲"],
    ["first-line nested quote", "> > 头甲"],
    ["first-line quote list", "> - 头甲"],
    ["empty list marker line", "- 头甲\n- "],
    ["empty quote marker line", "> 头甲\n> "],
    ["quoted list exit empty quote line", "> - 甲\n>\n> "],
    ["inner list marker line", "- 春\n  - 头甲"],
    ["ordinary paragraph line", "甲\n乙"],
  ])("%s 不接管，保留既定首行续项/空标记退出路径", (_name, doc) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const result = runContinuationEnter(state);
    expect(result.handled).toBe(false);
    expect(result.transactionCount).toBe(0);
    expect(result.state).toBe(state);
  });
});

describe("容器 Enter 续行守卫与完整前缀链", () => {
  it.each([
    ["列表内嵌引用续行", "- item\n  > hi", "- item\n  > hi\n  >\n  > "],
    ["列表内嵌多层引用续行", "- item\n  > > hi", "- item\n  > > hi\n  > >\n  > > "],
    ["列表首行内嵌引用", "- > hi", "- > hi\n  >\n  > "],
    ["有序列表首行内嵌引用", "1. > hi", "1. > hi\n   >\n   > "],
    ["两位数有序列表首行内嵌引用", "10. > hi", "10. > hi\n    >\n    > "],
    ["引用内列表首行内嵌引用", "> - > hi", "> - > hi\n>   >\n>   > "],
    ["引用内列表嵌套引用续行", "> - item\n>   > hi", "> - item\n>   > hi\n>   >\n>   > "],
  ])("%s：Enter 按完整容器链生成空引用分隔行与新引用段", (_name, doc, expectedAfter) => {
    const result = runContinuationEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expectedAfter);
    expect(result.state.selection.main.head).toBe(expectedAfter.length);
    expect(typeAtCursor(result.state, "乙").doc.toString()).toBe(`${expectedAfter}乙`);
  });

  it("内嵌引用行中 Enter 按完整前缀链拆行且不吞正文", () => {
    const doc = "- item\n  > hi丁丙";
    const at = doc.indexOf("丁");
    const result = runContinuationEnter(createState(doc, EditorSelection.cursor(at)));
    expect(result.handled).toBe(true);
    expect(result.state.doc.toString()).toBe("- item\n  > hi\n  >\n  > 丁丙");
    expect(result.state.selection.main.head).toBe("- item\n  > hi\n  >\n  > ".length);
  });

  it("真实 keymap Enter 在列表首行内嵌引用时进入引用段落分段而非拆成新列表项", () => {
    const doc = "- > hi";
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("- > hi\n  >\n  > ");
  });

  it("源码模式 / IME 组合 / 组合保护 / 非引用块禁止误续写 > 前缀", () => {
    const quoteDoc = "> 头甲";
    const sourceState = createState(quoteDoc, EditorSelection.cursor(quoteDoc.length)).update({
      effects: setEditorModeEffect.of("source"),
    }).state;
    expect(runStructuredEnter(sourceState)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: sourceState,
    });
    expect(runContinuationEnter(sourceState)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: sourceState,
    });
    expect(
      handleBlockquoteEnter({
        get state() {
          return sourceState;
        },
        composing: false,
        dispatch() {},
      } as unknown as EditorView),
    ).toBe(false);

    const composingState = createState(quoteDoc, EditorSelection.cursor(quoteDoc.length));
    expect(runStructuredEnter(composingState, true)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: composingState,
    });
    expect(runContinuationEnter(composingState, true)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: composingState,
    });
    expect(
      handleBlockquoteEnter({
        get state() {
          return composingState;
        },
        composing: true,
        dispatch() {},
      } as unknown as EditorView),
    ).toBe(false);

    const guardedState = composingState.update({
      effects: startWysiwygCompositionGuardEffect.of([
        { from: quoteDoc.length, to: quoteDoc.length },
      ]),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    expect(runStructuredEnter(guardedState)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: guardedState,
    });
    expect(runContinuationEnter(guardedState)).toMatchObject({
      handled: false,
      transactionCount: 0,
      state: guardedState,
    });
    expect(
      handleBlockquoteEnter({
        get state() {
          return guardedState;
        },
        composing: false,
        dispatch() {},
      } as unknown as EditorView),
    ).toBe(false);

    for (const [doc, head] of [
      ["<div>\n> hi\n</div>", "<div>\n> hi".length],
      ["---\na: >\n> hi\n---", "---\na: >\n> hi".length],
      ["```\n> hi\n```", "```\n> hi".length],
    ] as const) {
      const state = createState(doc, EditorSelection.cursor(head));
      expect(runContinuationEnter(state)).toMatchObject({
        handled: false,
        transactionCount: 0,
        state,
      });
      expect(
        handleBlockquoteEnter({
          get state() {
            return state;
          },
          composing: false,
          dispatch() {},
        } as unknown as EditorView),
      ).toBe(false);
      expect(runStructuredEnter(state)).toMatchObject({
        handled: false,
        transactionCount: 0,
        state,
      });
    }
  });
});

describe("空续行按 Enter 与列表硬换行续行完整回归", () => {
  it.each([
    ["顶层列表续行两空格", "- 甲\\\n  续\n  ", "- 甲\\\n  续\n\n"],
    ["顶层列表续行 Tab", "- 甲\n  续\n\t", "- 甲\n  续\n\n"],
    ["嵌套列表续行四空格", "- 父\n  - 子\\\n    续\n    ", "- 父\n  - 子\\\n    续\n\n"],
  ] as const)("%s：清掉缩进空白行并离开列表", (_name, doc, expected) => {
    const result = runContinuationEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.length);
    expect(result.state.doc.toString().split("\n")).not.toContain("  ");
  });

  it("列表首行 Enter 后空项双 Enter 仍逐层退出，不残留空白行", () => {
    const full = createFullEditingState(
      "- 列表第一项首行",
      EditorSelection.cursor("- 列表第一项首行".length),
    );
    let state = full;
    const transactions: Transaction[] = [];
    const view = {
      get state() {
        return state;
      },
      composing: false,
      dispatch(spec: Transaction | TransactionSpec) {
        const transaction =
          spec instanceof Object && "startState" in spec
            ? (spec as Transaction)
            : state.update(spec as TransactionSpec);
        state = transaction.state;
        transactions.push(transaction);
      },
      dom: { querySelector: () => null },
    } as unknown as EditorView;
    const typePlain = (text: string) => {
      const head = state.selection.main.head;
      view.dispatch(
        state.update({
          changes: { from: head, insert: text },
          selection: EditorSelection.cursor(head + text.length),
          userEvent: "input.type",
        }),
      );
    };
    const pressEnter = (): boolean => structuredEnterBinding(state)?.run?.(view) ?? false;

    // Shift+Enter 后逐字符输入续行：待定 <br> 在同一事务内回写为反斜杠硬换行 + 容器缩进。
    expect(insertHardBreak(view)).toBe(true);
    expect(state.doc.toString()).toBe("- 列表第一项首行<br>");
    for (const character of "列表第一项续行") {
      const head = state.selection.main.head;
      if (!handleHardBreakInput(view, head, head, character)) {
        typePlain(character);
      }
    }
    expect(state.doc.toString()).toBe("- 列表第一项首行\\\n  列表第一项续行");

    // 续行行尾 Enter：开启同级新列表项。
    expect(pressEnter()).toBe(true);
    expect(state.doc.toString()).toBe("- 列表第一项首行\\\n  列表第一项续行\n- ");
    typePlain("列表第二项");
    expect(state.doc.toString()).toBe("- 列表第一项首行\\\n  列表第一项续行\n- 列表第二项");

    // 非空列表项 Enter 开启下一项；空项再 Enter 退出列表回到正文新段。
    expect(pressEnter()).toBe(true);
    expect(state.doc.toString()).toBe("- 列表第一项首行\\\n  列表第一项续行\n- 列表第二项\n- ");
    expect(pressEnter()).toBe(true);
    expect(state.doc.toString()).toBe("- 列表第一项首行\\\n  列表第一项续行\n- 列表第二项\n\n");
    expect(state.selection.main.head).toBe(state.doc.length);
    expect(state.doc.toString().split("\n")).not.toContain("  ");
    expect(transactions.length).toBeGreaterThan(0);
  });
});
