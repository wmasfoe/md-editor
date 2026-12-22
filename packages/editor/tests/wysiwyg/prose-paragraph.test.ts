import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  continueMarkdownMarkup,
  deleteMarkdownContentForward,
  deleteMarkdownMarkupBackward,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import { insertProseParagraphBreak } from "../../src/wysiwyg/editing/paragraph-commands.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import {
  inspectParagraphSeparators,
  paragraphSeparatorField,
} from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
} from "../../src/wysiwyg/editing/container-exit.ts";
import {
  containerExitParagraphField,
  freshProseParagraphStarts,
  proseSplitStateField,
} from "../../src/wysiwyg/editing/prose-split.ts";

interface CommandResult {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactionCount: number;
  readonly userEvents: readonly string[];
}

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(0),
  mode: "wysiwyg" | "source" = "wysiwyg",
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
      createModeExtensions(mode),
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

function proseEnterCommand(): StateCommand {
  return insertProseParagraphBreak;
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
      for (const event of ["input", "delete.backward", "delete.forward"]) {
        if (transaction.isUserEvent(event)) {
          userEvents.push(event);
        }
      }
    },
  });
  return { handled, state: nextState, transactionCount, userEvents };
}

describe("正文 Enter 分段（空行分段）", () => {
  it("行尾 Enter 插入两次换行，光标落新段行首", () => {
    const result = runCommand(createState("甲", EditorSelection.cursor(1)), proseEnterCommand());
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("甲\n\n");
    expect(result.state.selection.main.head).toBe(3);
  });

  it("行中 Enter 在真实光标处拆开并插入两次换行", () => {
    const result = runCommand(createState("甲乙", EditorSelection.cursor(1)), proseEnterCommand());
    expect(result.state.doc.toString()).toBe("甲\n\n乙");
    expect(result.state.selection.main.head).toBe(3);
  });

  it("新段开头再次 Enter 每次只多留一行（含甲|乙分段后光标在乙前）", () => {
    const afterSplit = runCommand(
      createState("甲乙", EditorSelection.cursor(1)),
      proseEnterCommand(),
    ).state;
    expect(afterSplit.doc.toString()).toBe("甲\n\n乙");
    expect(afterSplit.selection.main.head).toBe(3);

    const secondEnter = runCommand(afterSplit, proseEnterCommand());
    expect(secondEnter.state.doc.toString()).toBe("甲\n\n\n乙");
    expect(secondEnter.state.selection.main.head).toBe(4);

    const thirdEnter = runCommand(secondEnter.state, proseEnterCommand());
    expect(thirdEnter.state.doc.toString()).toBe("甲\n\n\n\n乙");
    expect(thirdEnter.state.selection.main.head).toBe(5);
  });

  it("空行上按 Enter 只插一个换行，保留刻意多留的空行", () => {
    const state = createState("甲\n\n", EditorSelection.cursor(3));
    const result = runCommand(state, proseEnterCommand());
    expect(result.state.doc.toString()).toBe("甲\n\n\n");
    expect(result.state.selection.main.head).toBe(4);
  });

  it("非空选区被替换为段落分隔，光标落新段行首", () => {
    const state = createState("甲乙丙丁", EditorSelection.range(1, 3));
    const result = runCommand(state, proseEnterCommand());
    expect(result.state.doc.toString()).toBe("甲\n\n丁");
    expect(result.state.selection.main.head).toBe(3);
  });

  it("只有刚手打的硬换行标记让出原路径，预置字面标记走普通分段", () => {
    // 预置（打开文档时就在）的反斜杠/空格不是「刚手打」：走普通分段，原字符保留。
    for (const doc of ["甲\\", "甲  "]) {
      const preset = createState(doc, EditorSelection.cursor(doc.length));
      const result = runCommand(preset, proseEnterCommand());
      expect(result.handled).toBe(true);
      expect(result.state.doc.toString()).toBe(`${doc}\n\n`);
    }
    // 已转义的字面反斜杠（偶数个）不是硬换行标记，仍按正文分段处理。
    const escaped = createState("甲\\\\", EditorSelection.cursor(3));
    const escapedResult = runCommand(escaped, proseEnterCommand());
    expect(escapedResult.handled).toBe(true);
    expect(escapedResult.state.doc.toString()).toBe("甲\\\\\n\n");
  });

  it("标题 / 代码块 / 表格 / 引用 / 列表 / 分割线走原路径", () => {
    const cases: readonly [string, number][] = [
      ["# 标题", 4],
      ["```\ncode\n```", 2],
      ["| a | b |\n| - | - |\n| 1 | 2 |", 5],
      ["> 引用", 4],
      ["- 列表", 4],
      ["---", 3],
    ];
    for (const [doc, head] of cases) {
      const state = createState(doc, EditorSelection.cursor(head));
      expect(runCommand(state, proseEnterCommand()).handled).toBe(false);
    }
  });

  it("源码模式不产生正文分段", () => {
    const state = createState("甲", EditorSelection.cursor(1), "source");
    expect(runCommand(state, proseEnterCommand())).toMatchObject({ handled: false, state });
  });

  it("末尾已有后文时段首空行与新段空行都按段落边界投影，且两段分隔行都压 0.5", () => {
    const state = createState("甲\n\n丙", EditorSelection.cursor(1));
    const afterEnter = runCommand(state, proseEnterCommand()).state;
    expect(afterEnter.doc.toString()).toBe("甲\n\n\n\n丙");
    expect(afterEnter.selection.main.head).toBe(3);
    expect(inspectParagraphSeparators(afterEnter)).toEqual([
      afterEnter.doc.line(2).from,
      afterEnter.doc.line(4).from,
    ]);

    const typed = afterEnter.update({
      changes: { from: 3, insert: "乙" },
      selection: EditorSelection.cursor(4),
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("甲\n\n乙\n\n丙");
    expect(inspectParagraphSeparators(typed)).toEqual([
      typed.doc.line(2).from,
      typed.doc.line(4).from,
    ]);
  });

  it("末尾已有后文时 Enter 后立即 Backspace 原位还原；已输入正文后不误还原", () => {
    const state = createState("甲\n\n丙", EditorSelection.cursor(1));
    const afterEnter = runCommand(state, proseEnterCommand()).state;
    const restored = runCommand(afterEnter, deleteMarkdownMarkupBackward);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe("甲\n\n丙");
    expect(restored.state.selection.main.head).toBe(1);

    const typed = afterEnter.update({
      changes: { from: 3, insert: "乙" },
      selection: EditorSelection.cursor(4),
      userEvent: "input.type",
    }).state;
    const structuredBackspace = runCommand(typed, deleteMarkdownMarkupBackward);
    expect(structuredBackspace.handled).toBe(false);
    expect(structuredBackspace.state.doc.toString()).toBe("甲\n\n乙\n\n丙");
  });

  it("既有 continueMarkdownMarkup 仍可用且正文 Enter 命令独立工作", () => {
    const listState = createState("- item", EditorSelection.cursor(6));
    expect(continueMarkdownMarkup({ state: listState, dispatch() {} })).toBe(true);
    const proseState = createState("甲", EditorSelection.cursor(1));
    expect(proseEnterCommand()({ state: proseState, dispatch() {} })).toBe(true);
  });
});

describe("正文段首 Backspace / 段尾 Delete 合并分段", () => {
  it("段首 Backspace 一次删除整段分隔并回到分段前原位", () => {
    const state = createState("甲\n\n乙", EditorSelection.cursor(3));
    const result = runCommand(state, deleteMarkdownMarkupBackward);
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("甲乙");
    expect(result.state.selection.main.head).toBe(1);
  });

  it("段尾 Delete 一次删除整段分隔并留在原段末行行尾", () => {
    const state = createState("甲\n\n乙", EditorSelection.cursor(1));
    const result = runCommand(state, deleteMarkdownContentForward);
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("甲乙");
    expect(result.state.selection.main.head).toBe(1);
  });

  it("新段待输入空行段首 Backspace 回到分段前原位", () => {
    const state = createState("甲\n\n", EditorSelection.cursor(3));
    const result = runCommand(state, deleteMarkdownMarkupBackward);
    expect(result.state.doc.toString()).toBe("甲");
    expect(result.state.selection.main.head).toBe(1);
  });

  it("刻意保留的额外空行不被一次吞掉（Backspace 与 Delete 各退一行）", () => {
    const afterBackspace = runCommand(
      createState("甲\n\n\n乙", EditorSelection.cursor(4)),
      deleteMarkdownMarkupBackward,
    );
    expect(afterBackspace.state.doc.toString()).toBe("甲\n\n乙");
    const merged = runCommand(afterBackspace.state, deleteMarkdownMarkupBackward);
    expect(merged.state.doc.toString()).toBe("甲乙");
    expect(merged.state.selection.main.head).toBe(1);

    const afterDelete = runCommand(
      createState("甲\n\n\n乙", EditorSelection.cursor(1)),
      deleteMarkdownContentForward,
    );
    expect(afterDelete.state.doc.toString()).toBe("甲\n\n乙");
    const mergedForward = runCommand(afterDelete.state, deleteMarkdownContentForward);
    expect(mergedForward.state.doc.toString()).toBe("甲乙");
    expect(mergedForward.state.selection.main.head).toBe(1);
  });

  it("ASCII 空格/Tab 分隔行 Backspace/Delete 一次删除整行合并，额外空行逐行处理", () => {
    for (const gap of [" ", "   ", "\t", " \t "]) {
      const doc = `甲\n${gap}\n乙`;
      const deleted = runCommand(
        createState(doc, EditorSelection.cursor(1)),
        deleteMarkdownContentForward,
      );
      expect(deleted).toMatchObject({ handled: true, transactionCount: 1 });
      expect(deleted.state.doc.toString()).toBe("甲乙");
      expect(deleted.state.selection.main.head).toBe(1);

      const backspaced = runCommand(
        createState(doc, EditorSelection.cursor(doc.length - 1)),
        deleteMarkdownMarkupBackward,
      );
      expect(backspaced).toMatchObject({ handled: true, transactionCount: 1 });
      expect(backspaced.state.doc.toString()).toBe("甲乙");
      expect(backspaced.state.selection.main.head).toBe(1);
    }

    const multi = "甲\n \n  \n乙";
    const deletedFirst = runCommand(
      createState(multi, EditorSelection.cursor(1)),
      deleteMarkdownContentForward,
    );
    expect(deletedFirst.state.doc.toString()).toBe("甲\n  \n乙");
    expect(deletedFirst.state.selection.main.head).toBe(1);
    const deletedSecond = runCommand(deletedFirst.state, deleteMarkdownContentForward);
    expect(deletedSecond.state.doc.toString()).toBe("甲乙");
    expect(deletedSecond.state.selection.main.head).toBe(1);

    const backspacedLast = runCommand(
      createState(multi, EditorSelection.cursor(multi.length - 1)),
      deleteMarkdownMarkupBackward,
    );
    expect(backspacedLast.state.doc.toString()).toBe("甲\n \n乙");
    expect(backspacedLast.state.selection.main.head).toBe(4);
    const backspacedRemaining = runCommand(backspacedLast.state, deleteMarkdownMarkupBackward);
    expect(backspacedRemaining.state.doc.toString()).toBe("甲乙");
    expect(backspacedRemaining.state.selection.main.head).toBe(1);
  });

  it("含 Tab/混合空白分隔行删除后撤销/重做精确恢复原文与选区", () => {
    const doc = "甲\n\t  \n \t\n乙";
    const deleted = runCommand(
      createState(doc, EditorSelection.cursor(1)),
      deleteMarkdownContentForward,
    );
    expect(deleted.state.doc.toString()).toBe("甲\n \t\n乙");
    const undone = runCommand(deleted.state, undo);
    expect(undone.state.doc.toString()).toBe(doc);
    expect(undone.state.selection.main.head).toBe(1);
    const redone = runCommand(undone.state, redo);
    expect(redone.state.doc.toString()).toBe("甲\n \t\n乙");

    const tailDoc = "甲\n\t  \n \t\n乙";
    const tailDeleted = runCommand(
      createState(tailDoc, EditorSelection.cursor(tailDoc.length - 1)),
      deleteMarkdownMarkupBackward,
    );
    expect(tailDeleted.state.doc.toString()).toBe("甲\n\t  \n乙");
    const tailUndone = runCommand(tailDeleted.state, undo);
    expect(tailUndone.state.doc.toString()).toBe(tailDoc);
    expect(tailUndone.state.selection.main.head).toBe(tailDoc.length - 1);
  });

  it("非段落边界不接管（普通退格 / 软换行行首 / 段中）", () => {
    const middle = createState("甲乙", EditorSelection.cursor(1));
    expect(runCommand(middle, deleteMarkdownMarkupBackward).handled).toBe(false);
    const softWrapStart = createState("甲\n乙", EditorSelection.cursor(2));
    expect(runCommand(softWrapStart, deleteMarkdownMarkupBackward).handled).toBe(false);
    const softWrapEnd = createState("甲\n乙", EditorSelection.cursor(3));
    expect(runCommand(softWrapEnd, deleteMarkdownContentForward).handled).toBe(false);
  });

  it("撤销 / 重做精确恢复文档与选区", () => {
    const state = createState("甲\n\n乙", EditorSelection.cursor(3));
    const deleted = runCommand(state, deleteMarkdownMarkupBackward);
    expect(deleted.state.doc.toString()).toBe("甲乙");
    const undone = runCommand(deleted.state, undo);
    expect(undone.state.doc.toString()).toBe("甲\n\n乙");
    expect(undone.state.selection.main.head).toBe(3);
    const redone = runCommand(undone.state, redo);
    expect(redone.state.doc.toString()).toBe("甲乙");
    expect(redone.state.selection.main.head).toBe(1);
  });
});

describe("正文段落分隔投影", () => {
  it("单空行分段被标记为分隔行并带原子范围；多空行只压紧邻下一段的那个", () => {
    const state = createState("甲\n\n乙");
    expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);
    const single = state.field(paragraphSeparatorField);
    const lineDecorations: number[] = [];
    single.decorations.between(0, state.doc.length, (from, to, value) => {
      lineDecorations.push(from, to);
      expect(value.spec.class).toContain("cm-md-prose-paragraph-separator");
    });
    expect(lineDecorations).toEqual([state.doc.line(2).from, state.doc.line(2).from]);
    const atomic: number[] = [];
    single.atomicRanges.between(0, state.doc.length, (from, to) => {
      atomic.push(from, to);
    });
    expect(atomic).toEqual([state.doc.line(2).from - 1, state.doc.line(2).from + 1]);

    const multiBlank = createState("甲\n\n\n乙");
    expect(inspectParagraphSeparators(multiBlank)).toEqual([multiBlank.doc.line(3).from]);
    const extraBlank = createState("甲\n\n\n\n乙");
    expect(inspectParagraphSeparators(extraBlank)).toEqual([extraBlank.doc.line(4).from]);
  });

  it("ASCII 空格/Tab 分隔行原子范围覆盖整行，额外空行仅保护既定分隔行", () => {
    const spaced = createState("甲\n   \n乙");
    const spacedLine = spaced.doc.line(2);
    expect(inspectParagraphSeparators(spaced)).toEqual([spacedLine.from]);
    const spacedAtomic: number[] = [];
    spaced.field(paragraphSeparatorField).atomicRanges.between(0, spaced.doc.length, (from, to) => {
      spacedAtomic.push(from, to);
    });
    expect(spacedAtomic).toEqual([spacedLine.from - 1, spacedLine.to + 1]);

    const tabbed = createState("甲\n \t\t\n乙");
    const tabbedLine = tabbed.doc.line(2);
    expect(inspectParagraphSeparators(tabbed)).toEqual([tabbedLine.from]);
    const tabbedAtomic: number[] = [];
    tabbed.field(paragraphSeparatorField).atomicRanges.between(0, tabbed.doc.length, (from, to) => {
      tabbedAtomic.push(from, to);
    });
    expect(tabbedAtomic).toEqual([tabbedLine.from - 1, tabbedLine.to + 1]);

    // 额外空行只保留紧邻下一段的那一行为结构分隔行；前面额外空白行不进入原子范围。
    const multi = createState("甲\n \n  \n乙");
    const multiSeparator = multi.doc.line(3);
    expect(inspectParagraphSeparators(multi)).toEqual([multiSeparator.from]);
    const multiAtomic: number[] = [];
    multi.field(paragraphSeparatorField).atomicRanges.between(0, multi.doc.length, (from, to) => {
      multiAtomic.push(from, to);
    });
    expect(multiAtomic).toEqual([multiSeparator.from - 1, multiSeparator.to + 1]);

    // 全角空格与 NBSP 不属于 CommonMark 空行：不投影、不进入分隔保护。
    expect(inspectParagraphSeparators(createState("甲\n\u3000\n乙"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("甲\n\u00a0\n乙"))).toEqual([]);
    const fullWidth = createState("甲\n\u3000\n乙", EditorSelection.cursor(1));
    expect(runCommand(fullWidth, deleteMarkdownContentForward).handled).toBe(false);
    const nbsp = createState("甲\n\u00a0\n乙", EditorSelection.cursor(1));
    expect(runCommand(nbsp, deleteMarkdownContentForward).handled).toBe(false);
  });

  it("分段后尚未输入下文时仍保留 1.5 倍间距：分隔行是上一空行，新段行正常", () => {
    const afterEnter = createState("甲\n\n", EditorSelection.cursor(3));
    expect(inspectParagraphSeparators(afterEnter)).toEqual([afterEnter.doc.line(2).from]);
    const afterTyping = createState("甲\n\n乙", EditorSelection.cursor(3));
    expect(inspectParagraphSeparators(afterTyping)).toEqual([afterTyping.doc.line(2).from]);
  });

  it("旧文档、重开与多段落都按结构投影；单换行 / 特殊块 / 源码模式不投影", () => {
    expect(inspectParagraphSeparators(createState("甲\n乙"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("甲\n"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("# 标题\n\n正文"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("> 引用\n\n正文"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("- 列表\n\n正文"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("```\ncode\n\nx\n```\n\n正文"))).toEqual([]);
    expect(inspectParagraphSeparators(createState("甲\n\n乙", undefined, "source"))).toEqual([]);
    const twoParagraphs = createState("甲\n\n乙\n\n丙");
    expect(inspectParagraphSeparators(twoParagraphs)).toEqual([
      twoParagraphs.doc.line(2).from,
      twoParagraphs.doc.line(4).from,
    ]);
  });

  it("普通文本输入只映射分隔行偏移，不改变分隔数", () => {
    const state = createState("甲\n\n乙", EditorSelection.cursor(1));
    const typed = state.update({
      changes: { from: 1, insert: "文" },
      selection: EditorSelection.cursor(2),
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("甲文\n\n乙");
    expect(inspectParagraphSeparators(typed)).toEqual([typed.doc.line(2).from]);
  });
});

describe("软换行多行段落行尾 Enter 分段隔离", () => {
  it("软换行段落行尾 Enter 插入三次换行并停在中间新段空行，输入后上下段隔离", () => {
    const entered = runCommand(
      createState("line1\nline2", EditorSelection.cursor("line1".length)),
      proseEnterCommand(),
    );
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe("line1\n\n\n\nline2");
    expect(entered.state.selection.main.head).toBe("line1".length + 2);
    expect([...freshProseParagraphStarts(entered.state)]).toEqual([entered.state.doc.line(3).from]);

    const head = entered.state.selection.main.head;
    const typed = entered.state.update({
      changes: { from: head, insert: "mid" },
      selection: EditorSelection.cursor(head + 3),
      userEvent: "input.type",
    }).state;
    expect(typed.doc.toString()).toBe("line1\n\nmid\n\nline2");
    expect(inspectParagraphSeparators(typed)).toEqual([
      typed.doc.line(2).from,
      typed.doc.line(4).from,
    ]);
  });

  it("软换行隔离后立即 Backspace 原位还原原文与选区", () => {
    const entered = runCommand(
      createState("line1\nline2", EditorSelection.cursor("line1".length)),
      proseEnterCommand(),
    ).state;
    expect(entered.doc.toString()).toBe("line1\n\n\n\nline2");
    const restored = runCommand(entered, deleteMarkdownMarkupBackward);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe("line1\nline2");
    expect(restored.state.selection.main.head).toBe("line1".length);
  });

  it("下一行为空行 / 特殊块或当前行带硬换行标记时仍只插两次换行", () => {
    for (const [doc, head, expected, expectedHead] of [
      ["甲\n\n丙", 1, "甲\n\n\n\n丙", 3],
      ["line1\n- item", 5, "line1\n\n\n- item", 7],
      ["甲\\\n乙", 2, "甲\\\n\n\n乙", 4],
    ] as const) {
      const state = createState(doc, EditorSelection.cursor(head));
      const result = runCommand(state, proseEnterCommand());
      expect(result).toMatchObject({ handled: true, transactionCount: 1 });
      expect(result.state.doc.toString()).toBe(expected);
      expect(result.state.selection.main.head).toBe(expectedHead);
    }
  });
});
