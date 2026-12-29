/**
 * @file paragraph-insert-commands.test.ts
 * @description `Mod-Enter`（下方新段）与 `Mod-Shift-Enter`（上方新段）行为契约。
 *
 * 覆盖：
 * - 普通正文行中 / 行尾 / 文末 / 中间段 / 软换行多行段落；
 * - ATX 标题、引用、无序列表、有序列表、任务列表；
 * - 新段空行隔离（进入 CommonMark 为独立 `<p>`、无软换行）；
 * - 立即 Backspace 与单次撤销精确恢复原文档与选区；
 * - 源码模式 / 代码块 / 表格 / frontmatter / HTML / MDX / IME 组合 / 多选区门控；
 * - 既有 Prec.highest 链接 Mod-Enter 与 editGraphicalCodeBlock Mod-Shift-Enter 优先级。
 */
import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vitest";
import { provideWysiwygDiagnostics, WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { createEditorKeymapExtension } from "../../src/renderer/controller/default-keymap-policy.ts";
import {
  insertParagraphBelow,
  paragraphInsertKeymap,
} from "../../src/wysiwyg/editing/paragraph-insert-commands.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { deleteMarkdownMarkupBackward } from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
} from "../../src/wysiwyg/editing/container-exit.ts";
import {
  containerExitParagraphContext,
  containerExitParagraphField,
  freshProseParagraphStarts,
  proseSplitStateField,
} from "../../src/wysiwyg/editing/prose-split.ts";
import { htmlSourceKeymap } from "../../src/wysiwyg/projections/html-projection.ts";
import {
  inspectParagraphSeparators,
  paragraphSeparatorField,
} from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";
import {
  linkInteractionExtension,
  openLinkTargetFacet,
} from "../../src/wysiwyg/view/link-interaction.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";

interface MdNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly MdNode[];
}

function mdastTree(doc: string): MdNode {
  return fromMarkdown(doc) as unknown as MdNode;
}

function nodeText(node: MdNode): string {
  if (node.type === "text" || node.type === "inlineCode") {
    return node.value ?? "";
  }
  return (node.children ?? []).map(nodeText).join("");
}

/** 顶层 `<p>` 文本列表。 */
function paragraphTexts(doc: string): string[] {
  return (mdastTree(doc).children ?? []).filter((node) => node.type === "paragraph").map(nodeText);
}

function topLevelTypes(doc: string): string[] {
  return (mdastTree(doc).children ?? []).map((node) => node.type);
}

function hasTextNewline(node: MdNode): boolean {
  if (node.type === "text" && (node.value ?? "").includes("\n")) {
    return true;
  }
  return (node.children ?? []).some(hasTextNewline);
}

function hasSoftLineBreak(doc: string): boolean {
  return (mdastTree(doc).children ?? []).some(hasTextNewline);
}

function createEditorState(
  doc: string,
  selection: EditorSelection | SelectionRange | number = EditorSelection.cursor(0),
  options: {
    readonly mode?: "wysiwyg" | "source";
    readonly extraExtensions?: readonly Extension[];
  } = {},
): EditorState {
  const resolvedSelection =
    typeof selection === "number" ? EditorSelection.cursor(selection) : selection;
  return EditorState.create({
    doc,
    selection: resolvedSelection,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions(options.mode ?? "wysiwyg"),
      markdownRangeIndexField,
      codeBlockLineNumbersField,
      configureWysiwygProjectionFeatures([
        "blocks",
        "headings",
        "inline-styles",
        "links",
        "tables",
        "html",
        "mdx",
        "frontmatter",
      ]),
      wysiwygProjectionField,
      proseSplitStateField,
      containerExitParagraphField,
      paragraphSeparatorField,
      containerExitRestoreField,
      containerContinuationMarkerField,
      wysiwygChangeProtection,
      paragraphInsertKeymap,
      ...(options.extraExtensions ?? []),
    ],
  });
}

interface FakeViewHarness {
  readonly view: EditorView;
  readonly state: () => EditorState;
  readonly transactions: () => readonly Transaction[];
}

/** 轻量假视图：只提供本命令与相邻命令需要的 state / dispatch / composing 面。 */
function createFakeView(
  state: EditorState,
  options: { readonly composing?: boolean } = {},
): FakeViewHarness {
  let current = state;
  const transactions: Transaction[] = [];
  const view = {
    composing: options.composing ?? false,
    get state() {
      return current;
    },
    dispatch(transaction: Transaction | TransactionSpec) {
      if (transaction instanceof Transaction) {
        transactions.push(transaction);
        current = transaction.state;
      } else {
        current = current.update(transaction).state;
      }
    },
    focus() {},
  } as unknown as EditorView;
  return { view, state: () => current, transactions: () => transactions };
}

/** 按 keymap facet 的真实优先级顺序执行同 chord 的绑定（等价于 CM6 runHandlers）。 */
function dispatchChord(
  state: EditorState,
  chord: string,
  options: { readonly composing?: boolean } = {},
): {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactions: readonly Transaction[];
} {
  const harness = createFakeView(state, options);
  let handled = false;
  for (const binding of state.facet(keymap).flat()) {
    if (binding.key !== chord && binding.mac !== chord && binding.win !== chord) {
      continue;
    }
    if (binding.run?.(harness.view)) {
      handled = true;
      break;
    }
  }
  return { handled, state: harness.state(), transactions: harness.transactions() };
}

function insertKey(state: EditorState, which: "below" | "above"): EditorState {
  const result = dispatchChord(state, which === "below" ? "Mod-Enter" : "Mod-Shift-Enter");
  expect(result.handled).toBe(true);
  expect(result.transactions).toHaveLength(1);
  return result.state;
}

function typeText(state: EditorState, text: string): EditorState {
  const head = state.selection.main.head;
  return state.update({
    changes: { from: head, insert: text },
    selection: EditorSelection.cursor(head + text.length),
    userEvent: "input.type",
  }).state;
}

function runImmediateBackspace(state: EditorState): { handled: boolean; state: EditorState } {
  const harness = createFakeView(state);
  const handled = deleteMarkdownMarkupBackward({
    state: state,
    dispatch(transaction) {
      harness.view.dispatch(transaction);
    },
  });
  return { handled, state: harness.state() };
}

function runUndo(state: EditorState): { handled: boolean; state: EditorState } {
  let next = state;
  const handled = undo({
    state,
    dispatch(transaction) {
      next = transaction.state;
    },
  });
  return { handled, state: next };
}

function assertSelectionAt(state: EditorState, offset: number): void {
  expect(state.selection.main.head).toBe(offset);
  expect(state.selection.main.empty).toBe(true);
}

describe("Mod-Enter：在当前正文段落下方建立独立新段", () => {
  it.each([
    { name: "行中", doc: "hello world", head: 5, expected: "hello world\n\n", cursor: 13 },
    { name: "行尾", doc: "hello", head: 5, expected: "hello\n\n", cursor: 7 },
    { name: "文末无换行", doc: "末尾", head: 2, expected: "末尾\n\n", cursor: 4 },
    { name: "行首", doc: "hello", head: 0, expected: "hello\n\n", cursor: 7 },
  ])(
    "$name：不拆开当前行正文，光标落新段行首，输入后为独立段落",
    ({ doc, head, expected, cursor }) => {
      const inserted = insertKey(createEditorState(doc, head), "below");
      expect(inserted.doc.toString()).toBe(expected);
      assertSelectionAt(inserted, cursor);
      expect([...freshProseParagraphStarts(inserted)]).toEqual([cursor]);

      const typed = typeText(inserted, "new");
      expect(typed.doc.toString()).toBe(`${expected}new`);
      expect(paragraphTexts(typed.doc.toString())).toEqual([doc, "new"]);
      expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
    },
  );

  it("跳过同段软换行续行，在整段末尾（而非光标行）建立新段", () => {
    const state = createEditorState("line1\nline2", 2);
    const inserted = insertKey(state, "below");
    expect(inserted.doc.toString()).toBe("line1\nline2\n\n");
    assertSelectionAt(inserted, "line1\nline2".length + 2);
    const typed = typeText(inserted, "next");
    expect(typed.doc.toString()).toBe("line1\nline2\n\nnext");
    expect(topLevelTypes(typed.doc.toString())).toEqual(["paragraph", "paragraph"]);
    expect(paragraphTexts(typed.doc.toString())).toEqual(["line1\nline2", "next"]);
  });

  it("中间段：下方已有 1 个空行时补足为上分隔 / 新段 / 下分隔三行", () => {
    const state = createEditorState("a\n\nb", 1);
    const inserted = insertKey(state, "below");
    expect(inserted.doc.toString()).toBe("a\n\n\n\nb");
    assertSelectionAt(inserted, 3);
    expect(inspectParagraphSeparators(inserted)).toEqual([
      inserted.doc.line(2).from,
      inserted.doc.line(4).from,
    ]);

    const typed = typeText(inserted, "mid");
    expect(typed.doc.toString()).toBe("a\n\nmid\n\nb");
    expect(paragraphTexts(typed.doc.toString())).toEqual(["a", "mid", "b"]);
    expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
    expect(inspectParagraphSeparators(typed)).toEqual([
      typed.doc.line(2).from,
      typed.doc.line(4).from,
    ]);
  });

  it.each([
    ["a\n# H", "a\n\n\n\n# H", "a\n\nmid\n\n# H", ["paragraph", "paragraph", "heading"]],
    ["a\n> q", "a\n\n\n\n> q", "a\n\nmid\n\n> q", ["paragraph", "paragraph", "blockquote"]],
  ] as const)("下方紧邻非空块 %s 时插入三行空行隔离", (doc, expected, typed, expectedTypes) => {
    const inserted = insertKey(createEditorState(doc, 1), "below");
    expect(inserted.doc.toString()).toBe(expected);
    assertSelectionAt(inserted, 3);
    const afterTyping = typeText(inserted, "mid");
    expect(afterTyping.doc.toString()).toBe(typed);
    expect(paragraphTexts(afterTyping.doc.toString())[1]).toBe("mid");
    expect(topLevelTypes(afterTyping.doc.toString())).toEqual(expectedTypes);
  });

  it("下方已有 ≥2 个空行时复用空行，不删除也不额外增加", () => {
    const alreadyIsolated = createEditorState("a\n\n\n\nb", 1);
    const inserted = insertKey(alreadyIsolated, "below");
    expect(inserted.doc.toString()).toBe("a\n\n\n\nb");
    assertSelectionAt(inserted, 3);
    expect([...freshProseParagraphStarts(inserted)]).toEqual([3]);
    const typed = typeText(inserted, "mid");
    expect(typed.doc.toString()).toBe("a\n\nmid\n\nb");
    expect(paragraphTexts(typed.doc.toString())).toEqual(["a", "mid", "b"]);
  });

  it("紧接一次 Backspace 原位还原原文与选区", () => {
    const state = createEditorState("a\n\nb", 1);
    const inserted = insertKey(state, "below");
    const restored = runImmediateBackspace(inserted);
    expect(restored.handled).toBe(true);
    expect(restored.state.doc.toString()).toBe("a\n\nb");
    assertSelectionAt(restored.state, 1);
  });

  it("单次撤销精确恢复原文档与选区", () => {
    for (const [doc, head] of [
      ["hello world", 5],
      ["a\n\nb", 1],
      ["line1\nline2", 2],
    ] as const) {
      const original = createEditorState(doc, head);
      const inserted = insertKey(original, "below");
      expect(inserted.doc.toString()).not.toBe(doc);
      const undone = runUndo(inserted);
      expect(undone.handled).toBe(true);
      expect(undone.state.doc.toString()).toBe(doc);
      assertSelectionAt(undone.state, head);
    }
  });
});

describe("Mod-Shift-Enter：在当前正文段落上方建立独立新段", () => {
  it("文档首行：在 0 处插入两行空行，光标落在新段行首", () => {
    const inserted = insertKey(createEditorState("hello", 4), "above");
    expect(inserted.doc.toString()).toBe("\n\nhello");
    assertSelectionAt(inserted, 0);
    expect([...freshProseParagraphStarts(inserted)]).toEqual([0]);
    const typed = typeText(inserted, "new");
    expect(typed.doc.toString()).toBe("new\n\nhello");
    expect(paragraphTexts(typed.doc.toString())).toEqual(["new", "hello"]);
    expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
  });

  it("上方紧邻非空块时补足三行空行（上分隔 / 新段 / 下分隔）", () => {
    const state = createEditorState("# prev\ncur", 9);
    const inserted = insertKey(state, "above");
    expect(inserted.doc.toString()).toBe("# prev\n\n\n\ncur");
    assertSelectionAt(inserted, 8);
    const typed = typeText(inserted, "new");
    expect(typed.doc.toString()).toBe("# prev\n\nnew\n\ncur");
    expect(topLevelTypes(typed.doc.toString())).toEqual(["heading", "paragraph", "paragraph"]);
    expect(paragraphTexts(typed.doc.toString())).toEqual(["new", "cur"]);
    expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
  });

  it("上方已有 1 个空行时补两行；已有 ≥2 个时复用空行", () => {
    const oneBlank = insertKey(createEditorState("prev\n\ncur", 7), "above");
    expect(oneBlank.doc.toString()).toBe("prev\n\n\n\ncur");
    assertSelectionAt(oneBlank, 6);
    expect(typeText(oneBlank, "new").doc.toString()).toBe("prev\n\nnew\n\ncur");

    const already = insertKey(createEditorState("prev\n\n\n\ncur", 9), "above");
    expect(already.doc.toString()).toBe("prev\n\n\n\ncur");
    assertSelectionAt(already, 6);
    expect(typeText(already, "new").doc.toString()).toBe("prev\n\nnew\n\ncur");
  });

  it("当前段在中间段时按整段首行定位", () => {
    const state = createEditorState("a\nb\n\ncur", 6);
    const inserted = insertKey(state, "above");
    expect(inserted.doc.toString()).toBe("a\nb\n\n\n\ncur");
    assertSelectionAt(inserted, 5);
    const typed = typeText(inserted, "new");
    expect(typed.doc.toString()).toBe("a\nb\n\nnew\n\ncur");
    expect(paragraphTexts(typed.doc.toString())).toEqual(["a\nb", "new", "cur"]);
  });

  it("多行软换行段落只按首行定位一次，不在段内拆开插段", () => {
    const inserted = insertKey(createEditorState("prev\ncur", 7), "above");
    expect(inserted.doc.toString()).toBe("\n\nprev\ncur");
    assertSelectionAt(inserted, 0);
    const typed = typeText(inserted, "new");
    expect(typed.doc.toString()).toBe("new\n\nprev\ncur");
    expect(topLevelTypes(typed.doc.toString())).toEqual(["paragraph", "paragraph"]);
    expect(paragraphTexts(typed.doc.toString())).toEqual(["new", "prev\ncur"]);
  });

  it("紧接一次 Backspace 原位还原；单次撤销也精确恢复原文档与选区", () => {
    const state = createEditorState("prev\ncur", 7);
    const inserted = insertKey(state, "above");
    const restored = runImmediateBackspace(inserted);
    expect(restored.handled).toBe(true);
    expect(restored.state.doc.toString()).toBe("prev\ncur");
    assertSelectionAt(restored.state, 7);

    const undone = runUndo(inserted);
    expect(undone.handled).toBe(true);
    expect(undone.state.doc.toString()).toBe("prev\ncur");
    assertSelectionAt(undone.state, 7);
  });
});

describe("ATX 标题的新段插入", () => {
  it.each([
    {
      doc: "# 标题",
      belowDoc: "# 标题\n\n",
      aboveDoc: "\n\n# 标题",
      belowTypes: ["heading", "paragraph"],
      belowParagraphs: ["new"],
      aboveTypes: ["paragraph", "heading"],
    },
    {
      doc: "## 二级",
      belowDoc: "## 二级\n\n",
      aboveDoc: "\n\n## 二级",
      belowTypes: ["heading", "paragraph"],
      belowParagraphs: ["new"],
      aboveTypes: ["paragraph", "heading"],
    },
    {
      doc: "# 标题\n\n后文",
      belowDoc: "# 标题\n\n\n\n后文",
      aboveDoc: "\n\n# 标题\n\n后文",
      belowTypes: ["heading", "paragraph", "paragraph"],
      belowParagraphs: ["new", "后文"],
      aboveTypes: ["paragraph", "heading", "paragraph"],
    },
  ])("$doc：下方 / 上方新段均保持标题结构", (testCase) => {
    const below = insertKey(createEditorState(testCase.doc, 2), "below");
    expect(below.doc.toString()).toBe(testCase.belowDoc);
    const belowTyped = typeText(below, "new");
    expect(topLevelTypes(belowTyped.doc.toString())).toEqual(testCase.belowTypes);
    expect(paragraphTexts(belowTyped.doc.toString())).toEqual(testCase.belowParagraphs);

    const above = insertKey(createEditorState(testCase.doc, 2), "above");
    expect(above.doc.toString()).toBe(testCase.aboveDoc);
    const aboveTyped = typeText(above, "new");
    expect(paragraphTexts(aboveTyped.doc.toString())[0]).toBe("new");
    expect(topLevelTypes(aboveTyped.doc.toString())).toEqual(testCase.aboveTypes);
  });
});

describe("容器块（引用 / 列表 / 任务）的新段插入", () => {
  const containers = [
    { doc: "> 引用", type: "blockquote" },
    { doc: "- 列表", type: "list" },
    { doc: "1. 有序", type: "list" },
    { doc: "- [ ] 任务", type: "list" },
  ] as const;

  it.each(containers)("$doc：Mod-Enter 跳到最后一行下方，插入空行与新段", ({ doc, type }) => {
    const cursor = 3;
    const inserted = insertKey(createEditorState(doc, cursor), "below");
    expect(inserted.doc.toString()).toBe(`${doc}\n\n`);
    assertSelectionAt(inserted, doc.length + 2);
    expect([...freshProseParagraphStarts(inserted)]).toEqual([doc.length + 2]);
    expect(containerExitParagraphContext(inserted)).not.toBeNull();
    expect(inspectParagraphSeparators(inserted)).toEqual([inserted.doc.line(2).from]);

    const typed = typeText(inserted, "新段");
    expect(typed.doc.toString()).toBe(`${doc}\n\n新段`);
    expect(topLevelTypes(typed.doc.toString())).toEqual([type, "paragraph"]);
    expect(paragraphTexts(typed.doc.toString()).at(-1)).toBe("新段");
    expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
  });

  it.each(containers)("$doc：Mod-Shift-Enter 在容器首行上方新起独立新段", ({ doc, type }) => {
    const inserted = insertKey(createEditorState(doc, 3), "above");
    expect(inserted.doc.toString()).toBe(`\n\n${doc}`);
    assertSelectionAt(inserted, 0);
    const typed = typeText(inserted, "新段");
    expect(typed.doc.toString()).toBe(`新段\n\n${doc}`);
    expect(topLevelTypes(typed.doc.toString())).toEqual(["paragraph", type]);
    expect(paragraphTexts(typed.doc.toString())[0]).toBe("新段");
    expect(hasSoftLineBreak(typed.doc.toString())).toBe(false);
  });

  it("多行引用 / 嵌套列表：定位最外层容器末尾 / 首行，不拆开容器内部结构", () => {
    const quote = "> 第一行\n> 第二行\nlazy";
    const belowQuote = insertKey(createEditorState(quote, 2), "below");
    expect(belowQuote.doc.toString()).toBe(`${quote}\n\n`);
    assertSelectionAt(belowQuote, quote.length + 2);
    const typedQuote = typeText(belowQuote, "新段");
    expect(topLevelTypes(typedQuote.doc.toString())).toEqual(["blockquote", "paragraph"]);

    const nested = "- 外层\n  - 内层";
    const belowNested = insertKey(createEditorState(nested, 1), "below");
    expect(belowNested.doc.toString()).toBe(`${nested}\n\n`);
    const typedNested = typeText(belowNested, "新段");
    expect(typedNested.doc.toString()).toBe(`${nested}\n\n新段`);
    expect(topLevelTypes(typedNested.doc.toString())).toEqual(["list", "paragraph"]);

    const aboveNested = insertKey(createEditorState(nested, nested.length - 1), "above");
    expect(aboveNested.doc.toString()).toBe(`\n\n${nested}`);
    expect(typeText(aboveNested, "新段").doc.toString()).toBe(`新段\n\n${nested}`);
  });

  it("容器后已有后文时补足上下空行隔离，不把新段 lazy 吸回容器", () => {
    const doc = "> 引用\n\n后文";
    const below = insertKey(createEditorState(doc, 2), "below");
    expect(below.doc.toString()).toBe("> 引用\n\n\n\n后文");
    assertSelectionAt(below, 6);
    const typedBelow = typeText(below, "新段");
    expect(typedBelow.doc.toString()).toBe("> 引用\n\n新段\n\n后文");
    expect(topLevelTypes(typedBelow.doc.toString())).toEqual([
      "blockquote",
      "paragraph",
      "paragraph",
    ]);

    const aboveDoc = "前文\n\n- 项";
    const above = insertKey(createEditorState(aboveDoc, aboveDoc.length - 1), "above");
    expect(above.doc.toString()).toBe("前文\n\n\n\n- 项");
    const typedAbove = typeText(above, "新段");
    expect(typedAbove.doc.toString()).toBe("前文\n\n新段\n\n- 项");
    expect(topLevelTypes(typedAbove.doc.toString())).toEqual(["paragraph", "paragraph", "list"]);
  });

  it("容器下方 / 上方事务单次撤销恢复原文档与选区；立即 Backspace 原位还原", () => {
    const belowOriginal = createEditorState("> 引用\n\n后文", 2);
    const below = insertKey(belowOriginal, "below");
    const belowUndo = runUndo(below);
    expect(belowUndo.state.doc.toString()).toBe("> 引用\n\n后文");
    assertSelectionAt(belowUndo.state, 2);
    const belowRestored = runImmediateBackspace(below);
    expect(belowRestored.state.doc.toString()).toBe("> 引用\n\n后文");
    assertSelectionAt(belowRestored.state, 2);

    const aboveOriginal = createEditorState("前文\n\n- 项", 7);
    const above = insertKey(aboveOriginal, "above");
    const aboveUndo = runUndo(above);
    expect(aboveUndo.state.doc.toString()).toBe("前文\n\n- 项");
    assertSelectionAt(aboveUndo.state, 7);
  });

  it("未投影的裸标记 `-` / `1.` / `>` / `>123` 按普通正文处理", () => {
    for (const doc of ["-\nnext", "1.\nnext", ">\nnext", ">123\nnext"]) {
      const inserted = insertKey(createEditorState(doc, 1), "below");
      // 作为正文段落：连同续行整段结束于末行后再分段，而不是在裸标记行下跳出容器。
      expect(inserted.doc.toString()).toBe(`${doc}\n\n`);
      assertSelectionAt(inserted, doc.length + 2);
      expect(inserted.doc.toString()).not.toContain(`${doc.split("\n")[0]}\n\n\n`);
    }
  });
});

describe("门控与既有快捷键优先级", () => {
  it("源码模式返回 false，不产生新段", () => {
    const state = createEditorState("hello", 5, { mode: "source" });
    for (const chord of ["Mod-Enter", "Mod-Shift-Enter"]) {
      const result = dispatchChord(state, chord);
      expect(result.handled).toBe(false);
      expect(result.state).toBe(state);
      expect(result.state.doc.toString()).toBe("hello");
    }
  });

  it("IME 合成中 / 多选区 / compositionGuardRanges 生效时返回 false", () => {
    const base = createEditorState("hello", 5);
    const composing = dispatchChord(base, "Mod-Enter", { composing: true });
    expect(composing.handled).toBe(false);
    expect(composing.state.doc.toString()).toBe("hello");

    const multi = createEditorState(
      "hello world",
      EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(5)]),
    );
    expect(dispatchChord(multi, "Mod-Enter").handled).toBe(false);
    expect(multi.doc.toString()).toBe("hello world");

    const guardedBase = createEditorState("hello", 5);
    const guarded = guardedBase.update({
      effects: [startWysiwygCompositionGuardEffect.of([{ from: 0, to: 5 }])],
    }).state;
    expect(guarded.field(wysiwygProjectionField).compositionGuardRanges.length).toBeGreaterThan(0);
    expect(dispatchChord(guarded, "Mod-Enter").handled).toBe(false);
    expect(guarded.doc.toString()).toBe("hello");
  });

  it("代码块 / 表格 / frontmatter / HTML 内返回 false，不干扰既有编辑", () => {
    const cases = [
      { doc: "```js\nconst a = 1;\n```", head: "```js\nconst".length },
      { doc: "| a | b |\n| - | - |\n| 1 | 2 |", head: 6 },
      { doc: "---\ntitle: x\n---\nbody", head: 8 },
      { doc: "<div>Safe</div>", head: 6 },
    ];
    for (const { doc, head } of cases) {
      const state = createEditorState(doc, head);
      for (const chord of ["Mod-Enter", "Mod-Shift-Enter"]) {
        const result = dispatchChord(state, chord);
        expect(result.handled, `${doc} ${chord}`).toBe(false);
        expect(result.state.doc.toString()).toBe(doc);
      }
    }
  });

  it("链接处 Mod-Enter 仍由 Prec.highest 打开链接，而不是插入新段", () => {
    const opened: string[] = [];
    const doc = "[label](https://example.com)";
    const state = createEditorState(doc, 2, {
      extraExtensions: [
        openLinkTargetFacet.of((url) => opened.push(url)),
        linkInteractionExtension,
      ],
    });
    const result = dispatchChord(state, "Mod-Enter");
    expect(result.handled).toBe(true);
    expect(opened).toEqual(["https://example.com"]);
    expect(result.state.doc.toString()).toBe(doc);
  });

  it("HTML 块内 Mod-Enter 让路给既有 htmlSourceKeymap（Prec.highest），命令自身返回 false", () => {
    const doc = "<div>Safe</div>";
    const state = createEditorState(doc, 5, { extraExtensions: [htmlSourceKeymap] });
    const bindingsForModEnter = state
      .facet(keymap)
      .flat()
      .filter((binding) => binding.key === "Mod-Enter");
    expect(bindingsForModEnter.length).toBeGreaterThanOrEqual(2);

    const direct = insertParagraphBelow({
      state,
      dispatch: () => {
        throw new Error("unexpected");
      },
    });
    expect(direct).toBe(false);

    const result = dispatchChord(state, "Mod-Enter");
    expect(result.state.doc.toString()).toBe(doc);
    // 命中的是更高优先级的 htmlSourceKeymap（折叠 / 移出源码态），而非新段命令。
    expect(result.handled).toBe(true);
  });

  it("Mermaid 块 Mod-Shift-Enter 仍优先执行 editGraphicalCodeBlock；其返回 false 时才落到上方新段", () => {
    const mermaidDoc = "```mermaid\nflowchart TD\n  A --> B\n```";
    let editGraphicalCodeBlockCalls = 0;
    const createMermaidState = (editGraphicalCodeBlock: () => boolean): EditorState => {
      const diagnostics = new WysiwygDiagnostics();
      return EditorState.create({
        doc: mermaidDoc,
        selection: EditorSelection.cursor("```mermaid\nflow".length),
        extensions: [
          history(),
          markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
          provideWysiwygDiagnostics(diagnostics),
          editorModeField,
          markdownRangeIndexField,
          createEditorKeymapExtension({
            editGraphicalCodeBlock,
            onToggleSourceMode: () => true,
          }),
          createWysiwygProjectionExtensions(["blocks", "headings", "inline-styles", "links"]),
        ],
      });
    };

    const handledByMermaid = createMermaidState(() => {
      editGraphicalCodeBlockCalls += 1;
      return true;
    });
    const mermaidResult = dispatchChord(handledByMermaid, "Mod-Shift-Enter");
    expect(mermaidResult.handled).toBe(true);
    expect(editGraphicalCodeBlockCalls).toBe(1);
    expect(mermaidResult.state.doc.toString()).toBe(mermaidDoc);

    const fallbackState = createMermaidState(() => {
      editGraphicalCodeBlockCalls += 1;
      return false;
    });
    const fallbackResult = dispatchChord(fallbackState, "Mod-Shift-Enter");
    expect(editGraphicalCodeBlockCalls).toBe(2);
    // 光标位于 Mermaid 代码块内：新段命令让路，仍不改文档。
    expect(fallbackResult.handled).toBe(false);
    expect(fallbackResult.state.doc.toString()).toBe(mermaidDoc);
  });

  it("含行内脚注引用的正文/软换行段落/列表/引用仍正常执行 Mod-Enter / Mod-Shift-Enter，脚注定义保持让路", () => {
    const cases = [
      {
        doc: "First [^note] prose\n\n[^note]: body",
        head: 2,
        chord: "Mod-Enter",
        expected: "First [^note] prose\n\n\n\n[^note]: body",
      },
      {
        doc: "Line1\nLine2 [^note]\n\n[^note]: body",
        head: 2,
        chord: "Mod-Enter",
        expected: "Line1\nLine2 [^note]\n\n\n\n[^note]: body",
      },
      {
        doc: "- Item [^note]\n\n[^note]: body",
        head: 3,
        chord: "Mod-Enter",
        expected: "- Item [^note]\n\n\n\n[^note]: body",
      },
      {
        doc: "> Quote [^note]\n\n[^note]: body",
        head: 3,
        chord: "Mod-Shift-Enter",
        expected: "\n\n> Quote [^note]\n\n[^note]: body",
      },
    ] as const;
    for (const { doc, head, chord, expected } of cases) {
      const result = dispatchChord(createEditorState(doc, head), chord);
      expect(result.handled, `${doc} ${chord}`).toBe(true);
      expect(result.state.doc.toString()).toBe(expected);
    }

    const defDoc = "First [^note]\n\n[^note]: body";
    const defHead = defDoc.indexOf("[^note]:");
    for (const chord of ["Mod-Enter", "Mod-Shift-Enter"]) {
      const result = dispatchChord(createEditorState(defDoc, defHead), chord);
      expect(result.handled, `FootnoteDefinition ${chord}`).toBe(false);
      expect(result.state.doc.toString()).toBe(defDoc);
    }
  });
});
