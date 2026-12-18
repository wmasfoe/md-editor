import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  Transaction,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { runScopeHandlers } from "@codemirror/view";
import { parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it, vi } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  continueMarkdownMarkup,
  createMarkdownStructuredCommandExtensions,
  deleteMarkdownMarkupBackward,
  indentMarkdownList,
  insertListContinuationFallback,
  outdentMarkdownList,
  toggleTaskMarkerAt,
  toggleSelectedTasks,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import { enterSelectedTableCell } from "../../src/wysiwyg/widgets/table/index.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";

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
      configureWysiwygProjectionFeatures(["blocks"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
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
    const view = {
      state,
      composing: false,
      dispatch(spec: Parameters<EditorState["update"]>[0]) {
        transactionCount += 1;
        nextState = state.update(spec).state;
      },
    } as unknown as EditorView;

    expect(toggleTaskMarkerAt(view, { recordId: task.id, from: marker.from, to: marker.to })).toBe(
      true,
    );
    expect(transactionCount).toBe(1);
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
      expect(result.doc).toBe("- 甲\n\n");
    });

    it("光标在空任务项行末 Enter 清除 marker 退出列表", () => {
      const doc = "- [ ] 甲\n- [ ] \n";
      const head = doc.indexOf("- [ ] \n") + 6; // 空任务项末尾
      const result = runFallback(doc, head);
      expect(result.handled).toBe(true);
      expect(result.doc).toBe("- [ ] 甲\n\n");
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

  /**
   * 引用行 Enter 的退出边界（`handleBlockquoteEnter` 只由结构化 keymap 调用，必须走真实按键链）。
   *
   * 缺陷本体：空引用行的旧写法只把本行清成空行、光标留在紧跟 `> 甲` 的下一行，于是键入的正文
   * 被 GFM/CommonMark 当成引用的惰性续行（lazy continuation）吞回引用（实测 `> 123\n456\n> \n\nAfter`）。
   */
  describe("引用行 Enter 的退出边界", () => {
    interface EnterHarness {
      readonly state: EditorState;
      /** 走 keymap facet 的真实 Enter 派发；false = 交回默认换行。 */
      pressEnter(): boolean;
      type(text: string): void;
      undo(): void;
      redo(): void;
      transactions(): number;
    }

    function harness(
      doc: string,
      head: number,
      mode: "wysiwyg" | "source" = "wysiwyg",
    ): EnterHarness {
      let state = EditorState.create({
        doc,
        selection: EditorSelection.cursor(head),
        extensions: [
          history(),
          EditorState.allowMultipleSelections.of(true),
          markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
          indentUnit.of("  "),
          editorModeField,
          createModeExtensions(mode),
          markdownRangeIndexField,
          configureWysiwygProjectionFeatures(["blocks"]),
          wysiwygProjectionField,
          wysiwygChangeProtection,
          createMarkdownStructuredCommandExtensions(),
        ],
      });
      let transactionCount = 0;
      const view = {
        composing: false,
        get state() {
          return state;
        },
        dispatch(transaction: Transaction) {
          transactionCount += 1;
          state = transaction.state;
        },
      } as unknown as EditorView;
      return {
        get state() {
          return state;
        },
        pressEnter: () => runScopeHandlers(view, enterKeydown(), "editor"),
        type(input) {
          const at = state.selection.main.head;
          state = state.update({
            changes: { from: at, insert: input },
            selection: EditorSelection.cursor(at + input.length),
            userEvent: "input.type",
          }).state;
        },
        undo: () => void undo(view),
        redo: () => void redo(view),
        transactions: () => transactionCount,
      };
    }

    it("主复现：引用退出后键入的正文不再被惰性续行吞进引用", () => {
      const h = harness("> 123\n\nAfter", 5);
      // 非空引用行：沿用 main 的续行
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("> 123\n> \n\nAfter");
      // 空引用行：一次事务内退出，光标落在「上方分隔之后的新行起点」
      expect(h.pressEnter()).toBe(true);
      expect(h.transactions()).toBe(2);
      expect(docText(h)).toBe("> 123\n\n\n\nAfter");
      expect(caretAt(h)).toBe(7);
      h.type("456");
      expect(docText(h)).toBe("> 123\n\n456\n\nAfter");
      // 解析断言：456 是根级段落，不再属于引用
      expect(rootBlockKinds("> 123\n\n456\n\nAfter")).toEqual([
        "blockquote",
        "paragraph",
        "paragraph",
      ]);
      // 再次 Enter：已无引用前缀可续，交回默认换行（不重建退出的引用）
      expect(h.pressEnter()).toBe(false);
      expect(docText(h)).toBe("> 123\n\n456\n\nAfter");
    });

    it("顶层退出：上方留一条分隔，光标落到文末并能直接键入", () => {
      const h = harness("> 123\n> ", 8);
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("> 123\n\n");
      expect(caretAt(h)).toBe(docText(h).length);
      h.type("456");
      expect(docText(h)).toBe("> 123\n\n456");
      expect(rootBlockKinds("> 123\n\n456")).toEqual(["blockquote", "paragraph"]);
    });

    it("文末已以换行结尾时，下方裸空行直接复用为光标行（不多写空行）", () => {
      const h = harness("> 123\n> \n", 8);
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("> 123\n\n");
      expect(caretAt(h)).toBe(7);
      h.type("456");
      expect(docText(h)).toBe("> 123\n\n456");
      expect(quoteOwnershipOf("> 123\n\n456", "456")).toBe("outside");
    });

    it("嵌套 marker-only 行只退出一层，后续文字进入外层引用", () => {
      const h = harness("> > 123\n> > ", 12);
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("> > 123\n>\n> ");
      expect(caretAt(h)).toBe(12);
      h.type("后续");
      expect(docText(h)).toBe("> > 123\n>\n> 后续");
      expect(rootBlockKinds("> > 123\n>\n> 后续")).toEqual(["blockquote"]);
      expect(outerQuoteChildKinds("> > 123\n>\n> 后续")).toEqual(["blockquote", "paragraph"]);
    });

    it("已有分隔时复用：连续 marker-only 行一并回收，不叠空行也不留额外 marker", () => {
      const h = harness("> 123\n> \n> ", 11);
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("> 123\n\n");
      expect(caretAt(h)).toBe(7);
    });

    it("下方已有明确空段时原样保留（不增不删）", () => {
      const h = harness("> 123\n> \n\nAfter", 8);
      h.pressEnter();
      // 既有 `\n\n` 一字未动，只在光标行上方补分隔
      expect(docText(h)).toBe("> 123\n\n\n\nAfter");
      expect(caretAt(h)).toBe(7);
    });

    it("下方正文会与本行合并时补齐下方分隔", () => {
      const h = harness("> 123\n> \nAfter", 8);
      h.pressEnter();
      expect(docText(h)).toBe("> 123\n\n\n\nAfter");
      h.type("456");
      expect(docText(h)).toBe("> 123\n\n456\n\nAfter");
    });

    it("下方 Setext 下划线会把新段落吞成标题时也补下方分隔", () => {
      const h = harness("> 甲\n> \n===", 6);
      h.pressEnter();
      expect(docText(h)).toBe("> 甲\n\n\n\n===");
      expect(caretAt(h)).toBe(5);
      h.type("Z");
      // 键入的 Z 是独立段落，不会被下方的 `===` 吸收成 Setext 标题。
      expect(docText(h)).toBe("> 甲\n\nZ\n\n===");
      expect(quoteOwnershipOf("> 甲\n\nZ\n\n===", "Z")).toBe("outside");
      expect(rootBlockKinds("> 甲\n\nZ\n\n===")).toEqual(["blockquote", "paragraph", "paragraph"]);
    });

    it("下方已自成一块时不补空行（ATX 标题 / 列表）", () => {
      const heading = harness("> 123\n> \n# 标题", 8);
      heading.pressEnter();
      expect(docText(heading)).toBe("> 123\n\n\n# 标题");
      const list = harness("> 123\n> \n- 项", 8);
      list.pressEnter();
      expect(docText(list)).toBe("> 123\n\n\n- 项");
    });

    it("外层引用退出：有无已有 `>` 分隔结果等价（幂等复用）", () => {
      const withoutSeparator = harness("> > 甲\n> > \n> 后续。", 10);
      withoutSeparator.pressEnter();
      expect(docText(withoutSeparator)).toBe("> > 甲\n>\n> \n>\n> 后续。");
      withoutSeparator.type("乙");
      expect(docText(withoutSeparator)).toBe("> > 甲\n>\n> 乙\n>\n> 后续。");
      expect(outerQuoteChildKinds("> > 甲\n>\n> 乙\n>\n> 后续。")).toEqual([
        "blockquote",
        "paragraph",
        "paragraph",
      ]);
      const withSeparator = harness("> > 甲\n> > \n>\n> 后续。", 10);
      withSeparator.pressEnter();
      expect(docText(withSeparator)).toBe("> > 甲\n>\n> \n>\n> 后续。");
    });

    it("一次撤销整体回退退出与光标，重做可再回", () => {
      const h = harness("> 123\n> \n\nAfter", 8);
      h.pressEnter();
      expect(docText(h)).toBe("> 123\n\n\n\nAfter");
      expect(caretAt(h)).toBe(7);
      h.undo();
      expect(docText(h)).toBe("> 123\n> \n\nAfter");
      expect(caretAt(h)).toBe(8);
      h.redo();
      expect(docText(h)).toBe("> 123\n\n\n\nAfter");
      expect(caretAt(h)).toBe(7);
    });

    it("源码模式保持原按键：整行清除与光标落点不变", () => {
      const h = harness("> 123\n> \n\nAfter", 8, "source");
      h.pressEnter();
      expect(docText(h)).toBe("> 123\n\n\nAfter");
      expect(caretAt(h)).toBe(6);
    });

    it("源码模式嵌套空行仍按旧流程续行（只剥首层，不清整行）", () => {
      // 回归：逐层判空只服务所见即所得。若让它先于源码模式分支，`> > ` 会被当成
      // 「全部 marker」而洗掉整行（实测回归：基线 `> > 123\n> > \n> ` vs 错版本 `> > 123\n`）。
      const emptyInner = harness("> > 123\n> > ", 12, "source");
      expect(emptyInner.pressEnter()).toBe(true);
      expect(docText(emptyInner)).toBe("> > 123\n> > \n> ");
      expect(caretAt(emptyInner)).toBe(15);

      // 非空嵌套行：源码模式同样只续首层 marker（基线行为）。
      const contentInner = harness("> > 123", 7, "source");
      expect(contentInner.pressEnter()).toBe(true);
      expect(docText(contentInner)).toBe("> > 123\n> ");

      // 对照：同一行在 WYSIWYG 下逐层判空，只退一层。
      const wysiwyg = harness("> > 123\n> > ", 12);
      expect(wysiwyg.pressEnter()).toBe(true);
      expect(docText(wysiwyg)).toBe("> > 123\n>\n> ");
    });

    it("非空引用行 Enter 保留完整嵌套深度与缩进（单层结果不变）", () => {
      const topLevel = harness("> 123", 5);
      expect(topLevel.pressEnter()).toBe(true);
      expect(docText(topLevel)).toBe("> 123\n> ");

      const nested = harness("> > 123", 7);
      expect(nested.pressEnter()).toBe(true);
      expect(docText(nested)).toBe("> > 123\n> > ");
      expect(caretAt(nested)).toBe(12);

      const indented = harness("  >  > 123", 10);
      expect(indented.pressEnter()).toBe(true);
      expect(docText(indented)).toBe("  >  > 123\n  >  > ");
      expect(caretAt(indented)).toBe(18);
    });

    it("嵌套非空引用续行后再 Enter 只退一层并写足分隔", () => {
      const twoLayers = harness("> > 甲", 5);
      expect(twoLayers.pressEnter()).toBe(true);
      expect(docText(twoLayers)).toBe("> > 甲\n> > ");
      expect(twoLayers.pressEnter()).toBe(true);
      expect(docText(twoLayers)).toBe("> > 甲\n>\n> ");
      expect(caretAt(twoLayers)).toBe(10);
      twoLayers.type("乙");
      expect(docText(twoLayers)).toBe("> > 甲\n>\n> 乙");
      expect(outerQuoteChildKinds("> > 甲\n>\n> 乙")).toEqual(["blockquote", "paragraph"]);

      const threeLayers = harness("> > > 甲", 7);
      expect(threeLayers.pressEnter()).toBe(true);
      expect(docText(threeLayers)).toBe("> > > 甲\n> > > ");
      expect(threeLayers.pressEnter()).toBe(true);
      expect(docText(threeLayers)).toBe("> > > 甲\n> >\n> > ");
      expect(caretAt(threeLayers)).toBe(16);
      threeLayers.type("乙");
      expect(docText(threeLayers)).toBe("> > > 甲\n> >\n> > 乙");
      expect(quoteDepthOf("> > > 甲\n> >\n> > 乙", "甲")).toBe(3);
      expect(quoteDepthOf("> > > 甲\n> >\n> > 乙", "乙")).toBe(2);
    });

    it("整篇只有 marker 行时回到空正文，不留多余空行", () => {
      const h = harness("> ", 2);
      expect(h.pressEnter()).toBe(true);
      expect(docText(h)).toBe("");
      expect(caretAt(h)).toBe(0);
    });
  });
});

/** 真实按键派发所需的 keydown 形状（node 环境下无 KeyboardEvent 构造器）。 */
function enterKeydown(): KeyboardEvent {
  return {
    key: "Enter",
    keyCode: 13,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault() {},
    stopPropagation() {},
  } as unknown as KeyboardEvent;
}

/**
 * 用仓库解析器确认根级块类型：防止「源码看起来分开、解析却是一段或仍在引用里」。
 *
 * 这里刻意是纯 CommonMark（不装 GFM）：本文件只断言 paragraph / blockquote 边界，两者语义
 * 在 CommonMark 与 GFM 下一致；涉及表格等 GFM 块时不要拿本助手比块类型。
 */
function rootBlockKinds(source: string): readonly string[] {
  return fromMarkdown(source).children.map((node) => node.type);
}

/** 外层引用里的子块类型（验证同一外层引用内依次是内层引用、段落、段落）。 */
function outerQuoteChildKinds(source: string): readonly string[] {
  const quote = fromMarkdown(source).children.find((node) => node.type === "blockquote");
  const children = (quote as { children?: readonly { type: string }[] } | undefined)?.children;
  return children ? children.map((node) => node.type) : [];
}

/** 引用退出用例的读值口子：当前源码与光标。 */
function docText(harness: { readonly state: EditorState }): string {
  return harness.state.doc.toString();
}

function caretAt(harness: { readonly state: EditorState }): number {
  return harness.state.selection.main.head;
}

/** 用仓库解析器（CommonMark）断言 needle 是否仍落在 Blockquote 里。 */
function quoteOwnershipOf(source: string, needle: string): "quote" | "outside" {
  const at = source.indexOf(needle);
  expect(at, `源码中找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  const ranges: { from: number; to: number }[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === "Blockquote") {
        ranges.push({ from: node.from, to: node.to });
      }
    },
  });
  return ranges.some((range) => at >= range.from && at < range.to) ? "quote" : "outside";
}
/** 用仓库解析器（CommonMark）读某个 needle 所在的引用嵌套层数。 */
function quoteDepthOf(source: string, needle: string): number {
  const at = source.indexOf(needle);
  expect(at, `源码中找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  const tree = parser.parse(source);
  for (let node: SyntaxNode | null = tree.resolveInner(at, 1); node; node = node.parent) {
    if (node.name === "Blockquote") {
      depth += 1;
    }
  }
  return depth;
}
