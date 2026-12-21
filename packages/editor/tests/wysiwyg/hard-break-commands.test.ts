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
  type TransactionSpec,
} from "@codemirror/state";
import type { DecorationSet, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { SyntaxPluginRegistry, type MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  markdownRangeIndexField,
  syntaxPluginRegistryFacet,
} from "../../src/markdown/range-index.ts";
import { createModeExtensions, editorModeField } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { type WysiwygProjectionFeature } from "../../src/wysiwyg/state/types.ts";
import {
  hardBreakPlainText,
  lineBreakProjectionField,
} from "../../src/wysiwyg/projections/line-break-projection.ts";
import { hardBreakProtectionExtension } from "../../src/wysiwyg/editing/hard-break-protection.ts";
import { recentTypedMarkerField } from "../../src/wysiwyg/editing/hard-break-typed-marker.ts";
import { handleBlockquoteEnter } from "../../src/wysiwyg/editing/blockquote-enter.ts";
import { deleteMarkdownMarkupBackward } from "../../src/wysiwyg/editing/markdown-commands.ts";
import {
  proseSplitStateField,
  setProseSplitStateEffect,
} from "../../src/wysiwyg/editing/prose-split.ts";

import { restoreProseSplitBackward } from "../../src/wysiwyg/editing/paragraph-commands.ts";
import {
  handleHardBreakBackspace,
  handleHardBreakDelete,
  handleHardBreakEnter,
  handleHardBreakInput,
  hardBreakSessionField,
  insertHardBreak,
} from "../../src/wysiwyg/editing/hard-break-commands.ts";
import {
  HARD_BREAK_CLIPBOARD_MIME,
  handleCopyOrCut,
  handleHardBreakPaste,
} from "../../src/wysiwyg/editing/hard-break-clipboard.ts";
import { isEditableHardBreakContext } from "../../src/wysiwyg/editing/hard-break-context.ts";

interface FakeClipboard {
  clearData(): void;
  setData(type: string, value: string): void;
  getData(type: string): string;
  readonly types: readonly string[];
}

function createState(
  doc: string,
  selection: EditorSelection | SelectionRange = EditorSelection.cursor(doc.length),
  mode: "wysiwyg" | "source" = "wysiwyg",
  extraExtensions: readonly Extension[] = [],
  features: readonly WysiwygProjectionFeature[] = [],
): EditorState {
  return EditorState.create({
    doc,
    selection,
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      createModeExtensions(mode),
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures([...features]),
      wysiwygProjectionField,
      lineBreakProjectionField,
      hardBreakSessionField,
      recentTypedMarkerField,
      proseSplitStateField,
      hardBreakProtectionExtension,
      wysiwygChangeProtection,
      ...extraExtensions,
    ],
  });
}

interface Harness {
  readonly view: EditorView;
  readonly state: () => EditorState;
  readonly transactions: () => readonly Transaction[];
}

function createHarness(state: EditorState): Harness {
  let current = state;
  const transactions: Transaction[] = [];
  const view = {
    get state() {
      return current;
    },
    composing: false,
    dispatch(spec: Transaction | TransactionSpec) {
      const transaction =
        spec instanceof Object && "startState" in spec
          ? (spec as Transaction)
          : current.update(spec as TransactionSpec);
      current = transaction.state;
      transactions.push(transaction);
    },
    focus() {},
  } as unknown as EditorView;
  return { view, state: () => current, transactions: () => transactions };
}

function setSelection(harness: Harness, anchor: number, head = anchor): void {
  harness.view.dispatch(
    harness.view.state.update({ selection: EditorSelection.single(anchor, head) }),
  );
}

function typeText(harness: Harness, text: string): boolean {
  const head = harness.view.state.selection.main.head;
  const handled = handleHardBreakInput(harness.view, head, head, text);
  if (!handled) {
    harness.view.dispatch(
      harness.view.state.update({
        changes: { from: head, insert: text },
        selection: EditorSelection.cursor(head + text.length),
        userEvent: "input.type",
      }),
    );
  }
  return handled;
}

/**
 * 真实手打：逐字符经 `handleHardBreakInput` 输入（与浏览器键入同一条路径），
 * 用于区分「刚键入的标记」与「打开文档时就在的字面标记」。
 */
function typeChars(harness: Harness, text: string): void {
  for (const char of text) {
    typeText(harness, char);
  }
}

function fakeClipboard(): FakeClipboard & { entries(): Record<string, string> } {
  const store = new Map<string, string>();
  return {
    clearData() {
      store.clear();
    },
    setData(type, value) {
      store.set(type, value);
    },
    getData(type) {
      return store.get(type) ?? "";
    },
    get types() {
      return [...store.keys()];
    },
    entries() {
      return Object.fromEntries(store);
    },
  };
}

function copyEvent(type: "copy" | "cut" | "paste", clipboard: FakeClipboard): ClipboardEvent {
  return { type, target: null, clipboardData: clipboard } as unknown as ClipboardEvent;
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

describe("hard break editing semantics", () => {
  it("Shift+Enter in the middle of a paragraph writes a backslash hard break and can undo", () => {
    const harness = createHarness(createState("甲乙", EditorSelection.cursor(1)));
    expect(insertHardBreak(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("甲\\\n乙");
    expect(harness.state().selection.main.head).toBe(3);
    expect(undoStateText(harness.state())).toBe("甲乙");
  });

  it("Shift+Enter at paragraph end inserts pending <br>, typing converts back in one step", () => {
    const harness = createHarness(createState("甲", EditorSelection.cursor(1)));
    expect(insertHardBreak(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("甲<br>");
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "tag", expected: "<br>", markerText: "\\" },
    ]);
    expect(typeText(harness, "乙")).toBe(true);
    expect(harness.state().doc.toString()).toBe("甲\\\n乙");
    expect(harness.state().selection.main.head).toBe(4);
    expect(harness.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", expected: "\\\n" },
    ]);
  });

  it("keeps <br> for block syntax and reverts an already converted marker when it breaks", () => {
    const harness = createHarness(createState("甲", EditorSelection.cursor(1)));
    expect(insertHardBreak(harness.view)).toBe(true);
    typeText(harness, "1");
    expect(harness.state().doc.toString()).toBe("甲\\\n1");
    typeText(harness, ".");
    expect(harness.state().doc.toString()).toBe("甲\\\n1.");
    expect(typeText(harness, " ")).toBe(false);
    expect(harness.state().doc.toString()).toBe("甲\\\n1. ");
    expect(typeText(harness, "乙")).toBe(true);
    expect(harness.state().doc.toString()).toBe("甲<br>1. 乙");
  });

  it("keeps pending tag when next text would start a new block", () => {
    const harness = createHarness(createState("甲", EditorSelection.cursor(1)));
    expect(insertHardBreak(harness.view)).toBe(true);
    typeText(harness, "#");
    typeText(harness, " ");
    typeText(harness, "乙");
    expect(harness.state().doc.toString()).toBe("甲<br># 乙");
  });

  it("quote/list Shift+Enter stays in the same item with continuation prefix atomic range", () => {
    const quote = createHarness(createState("> 甲", EditorSelection.cursor(3)));
    expect(insertHardBreak(quote.view)).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲<br>");
    expect(typeText(quote, "乙")).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲\\\n> 乙");
    const projection = quote.state().field(lineBreakProjectionField);
    const atomic = collectRanges(projection.atomicRanges, 8);
    expect(atomic).toContainEqual({ from: 3, to: 7 });

    const list = createHarness(createState("- 甲", EditorSelection.cursor(3)));
    expect(insertHardBreak(list.view)).toBe(true);
    expect(typeText(list, "乙")).toBe(true);
    expect(list.state().doc.toString()).toBe("- 甲\\\n  乙");
    expect(
      collectRanges(list.state().field(lineBreakProjectionField).atomicRanges, 7),
    ).toContainEqual({ from: 3, to: 7 });
  });

  it("handles manually typed markers with Enter: line end, middle, quote/list and spaces", () => {
    // 真实手打：先键入反斜杠，再按普通 Enter。
    const slash = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(slash, "\\");
    expect(handleHardBreakEnter(slash.view)).toBe(true);
    expect(slash.state().doc.toString()).toBe("甲<br>");
    expect(typeText(slash, "乙")).toBe(true);
    expect(slash.state().doc.toString()).toBe("甲\\\n乙");

    // 行中：`甲\\|乙` 同一行有安全正文后缀，允许在原字符后真正断行。
    const mid = createHarness(createState("甲乙", EditorSelection.cursor(1)));
    typeChars(mid, "\\");
    expect(handleHardBreakEnter(mid.view)).toBe(true);
    expect(mid.state().doc.toString()).toBe("甲\\\n乙");
    expect(mid.state().selection.main.head).toBe(3);

    // 真实键入两个空格。
    const spaces = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(spaces, "  ");
    expect(handleHardBreakEnter(spaces.view)).toBe(true);
    expect(spaces.state().doc.toString()).toBe("甲<br>");
    expect(typeText(spaces, "乙")).toBe(true);
    expect(spaces.state().doc.toString()).toBe("甲  \n乙");

    const quote = createHarness(createState("> 甲", EditorSelection.cursor(3)));
    typeChars(quote, "  ");
    expect(handleHardBreakEnter(quote.view)).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲<br>");
    expect(typeText(quote, "乙")).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲  \n> 乙");

    const list = createHarness(createState("- 甲", EditorSelection.cursor(3)));
    const pending = createHarness(createState("- 甲", EditorSelection.cursor(3)));
    typeChars(pending, "\\");
    expect(handleHardBreakEnter(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe("- 甲<br>");
    expect(typeText(pending, "乙")).toBe(true);
    expect(pending.state().doc.toString()).toBe("- 甲\\\n  乙");
    expect(list.state().doc.toString()).toBe("- 甲");
  });

  it("continues real container prefixes on consecutive Shift+Enter, including lazy lines", () => {
    for (const [doc, expected] of [
      ["- 头甲\\\n  乙", "- 头甲\\\n  乙\\\n  丙"],
      ["- 头甲\\\n乙", "- 头甲\\\n乙\\\n  丙"],
      ["> 头甲\\\n乙", "> 头甲\\\n乙\\\n> 丙"],
      ["> > 头甲\\\n> > 乙", "> > 头甲\\\n> > 乙\\\n> > 丙"],
      [">头甲\\\n>乙", ">头甲\\\n>乙\\\n>丙"],
      ["10. 头甲\\\n    乙", "10. 头甲\\\n    乙\\\n    丙"],
      ["- [x] 头甲\\\n  乙", "- [x] 头甲\\\n  乙\\\n  丙"],
      ["> - 头甲\\\n>   乙", "> - 头甲\\\n>   乙\\\n>   丙"],
      ["> - 头甲\\\n乙", "> - 头甲\\\n乙\\\n>   丙"],
      ["- 头甲\n  - 子乙", "- 头甲\n  - 子乙\\\n    丙"],
    ]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(doc.length)));
      expect(insertHardBreak(harness.view)).toBe(true);
      expect(typeText(harness, "丙")).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
    }
  });

  /** 容器内既有硬换行后的续行起点：Enter 消费旧连接，引用内分段、列表新起同级条目。 */
  const CONTAINER_CONTINUATION_CASES: readonly [doc: string, expected: string, typed: string][] = [
    ["- 甲\\\n  乙丁丙", "- 甲\n- 乙丁丙", "- 甲\n- 中乙丁丙"],
    ["- 甲\\\n乙丁丙", "- 甲\n- 乙丁丙", "- 甲\n- 中乙丁丙"],
    ["- 甲  \n乙丁丙", "- 甲\n- 乙丁丙", "- 甲\n- 中乙丁丙"],
    ["> > 甲\\\n> > 乙丁丙", "> > 甲\n> >\n> > 乙丁丙", "> > 甲\n> >\n> > 中乙丁丙"],
    ["> - 甲\\\n>   乙丁丙", "> - 甲\n> - 乙丁丙", "> - 甲\n> - 中乙丁丙"],
  ];

  it("rebuilds prose/quote/list separation on Enter at projected hard-break boundaries", () => {
    for (const [doc, expected, typed] of CONTAINER_CONTINUATION_CASES) {
      const head = doc.indexOf("乙");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
      const undone = runUndo(harness.state());
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(head);
      typeText(harness, "中");
      expect(harness.state().doc.toString()).toBe(typed);
    }
  });

  it("restores the continuation boundary in one real Backspace and keeps undo exact", () => {
    for (const [doc] of CONTAINER_CONTINUATION_CASES) {
      const head = doc.indexOf("乙");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      const handled = deleteMarkdownMarkupBackward({
        state: harness.state(),
        dispatch(transaction) {
          harness.view.dispatch(transaction);
        },
      });
      expect(handled).toBe(true);
      expect(harness.state().doc.toString()).toBe(doc);
      expect(harness.state().selection.main.head).toBe(head);
    }
  });

  it("falls back to the prose split restore at the continuation boundary", () => {
    for (const [doc] of CONTAINER_CONTINUATION_CASES) {
      const head = doc.indexOf("乙");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      const restored = restoreProseSplitBackward({
        state: harness.state(),
        dispatch(transaction) {
          harness.view.dispatch(transaction);
        },
      });
      expect(restored).toBe(true);
      expect(harness.state().doc.toString()).toBe(doc);
      expect(harness.state().selection.main.head).toBe(head);
    }
  });

  it("keeps a non-hard-break continuation indent out of manual markers", () => {
    // 非硬换行的续行缩进不是手打双空格标记：普通 Enter 不产生空行、不吞缩进。
    for (const doc of ["- 甲\n  乙丁", "> 甲\n> 乙丁", "- 甲\n乙丁"]) {
      const head = doc.indexOf("乙");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(false);
      expect(harness.state().doc.toString()).toBe(doc);
    }
    // 真实键入两个空格才算「刚手打」的标记（预置文本不算，见下一例）。
    const manual = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(manual, "  ");
    expect(handleHardBreakEnter(manual.view)).toBe(true);
    expect(manual.state().doc.toString()).toBe("甲<br>");
  });

  it("merges a break across adjacent inline format markers in one undoable step", () => {
    /** 在指定位置按 Backspace / Delete，返回结果与一次撤销后的文档。 */
    const press = (doc: string, head: number, key: "back" | "forward") => {
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      const handled =
        key === "back"
          ? handleHardBreakBackspace(harness.view)
          : handleHardBreakDelete(harness.view);
      return {
        handled,
        doc: harness.state().doc.toString(),
        undone: runUndo(harness.state()).doc.toString(),
      };
    };

    // 换行在格式闭合标记之前：`**甲<br>**\n乙`，两个方向都得到 `**甲**乙`。
    for (const [doc, expected] of [
      ["**甲<br>**\n乙", "**甲**乙"],
      ["*甲<br>*\n乙", "*甲*乙"],
      ["~~甲<br>~~\n乙", "~~甲~~乙"],
      ["[甲<br>](./x)\n乙", "[甲](./x)乙"],
    ] as const) {
      const back = press(doc, doc.indexOf("乙"), "back");
      expect(back.handled).toBe(true);
      expect(back.doc).toBe(expected);
      expect(back.undone).toBe(doc);

      const forward = press(doc, doc.indexOf("甲") + 1, "forward");
      expect(forward.handled).toBe(true);
      expect(forward.doc).toBe(expected);
      expect(forward.undone).toBe(doc);
    }

    // 软换行后紧跟行首标签（开标记紧贴标签、标签后是正文）：`甲\n**<br>乙**`。
    // 标签与闭合标记之间有正文 `乙`，因此只删「软换行 + 标签」，不跨行吞正文。
    for (const [doc, expected] of [
      ["甲\n**<br>乙**", "甲**乙**"],
      ["甲\n[<br>乙](./x)", "甲[乙](./x)"],
    ] as const) {
      const back = press(doc, doc.indexOf("乙"), "back");
      expect(back.handled).toBe(true);
      expect(back.doc).toBe(expected);
      expect(back.undone).toBe(doc);
    }

    // 反例：没有匹配的开标记（`甲<br>**`）不得吞掉普通字符。
    const literal = press("甲<br>**\n乙", 3, "back");
    expect(literal.doc).not.toBe("甲**乙");

    // 反例：正文夹在标签与闭合标记之间（`**甲<br>乙**`）时不得跨行合并：
    // 邻行 LF、正文与段落分隔一个字都不碰（正向与退格都是）。
    for (const doc of ["**甲<br>乙**\n\n后文", "[甲<br>乙](./x)\n\n后文"]) {
      const forward = press(doc, doc.indexOf("甲") + 1, "forward");
      expect(forward.doc).toBe(doc);
      const backward = press(doc, doc.indexOf("乙"), "back");
      expect(backward.doc).toBe(doc);
      // 段落分隔与后文必须原样保留。
      expect(forward.doc.endsWith("\n\n后文")).toBe(true);
    }
  });

  it("protects orphaned hard breaks on Backspace/Delete in one transaction", () => {
    const slashBack = createHarness(createState("甲\\\n乙", EditorSelection.cursor(4)));
    expect(handleHardBreakBackspace(slashBack.view)).toBe(true);
    expect(slashBack.state().doc.toString()).toBe("甲<br>");
    expect(slashBack.state().selection.main.head).toBe(5);

    const spacesBack = createHarness(createState("甲  \n乙", EditorSelection.cursor(5)));
    expect(handleHardBreakBackspace(spacesBack.view)).toBe(true);
    expect(spacesBack.state().doc.toString()).toBe("甲<br>");

    const forward = createHarness(createState("甲\\\n乙", EditorSelection.cursor(3)));
    expect(handleHardBreakDelete(forward.view)).toBe(true);
    expect(forward.state().doc.toString()).toBe("甲<br>");
    expect(forward.state().selection.main.head).toBe(5);

    const quote = createHarness(createState("> 甲\\\n> 乙", EditorSelection.cursor(8)));
    expect(handleHardBreakBackspace(quote.view)).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲<br>");

    const list = createHarness(createState("- 甲  \n  乙", EditorSelection.cursor(9)));
    expect(handleHardBreakBackspace(list.view)).toBe(true);
    expect(list.state().doc.toString()).toBe("- 甲<br>");
  });

  it("restores paired escape backslashes on Backspace/Delete and preserves undo", () => {
    const BS = "\\";
    const midDoc = `甲${BS.repeat(3)}\n乙`;
    const back = createHarness(createState(`甲${BS}乙`, EditorSelection.cursor(2)));
    expect(insertHardBreak(back.view)).toBe(true);
    expect(back.state().doc.toString()).toBe(midDoc);
    expect(back.state().selection.main.head).toBe(5);
    expect(back.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", from: 3, to: 5, guard: 1 },
    ]);
    expect(handleHardBreakBackspace(back.view)).toBe(true);
    expect(back.state().doc.toString()).toBe(`甲${BS}乙`);
    expect(back.state().selection.main.head).toBe(2);

    const del = createHarness(createState(`甲${BS}乙`, EditorSelection.cursor(2)));
    expect(insertHardBreak(del.view)).toBe(true);
    expect(del.state().doc.toString()).toBe(midDoc);
    // Delete 落在硬换行反斜杠前（配对反斜杠之后）：连同配对反斜杠一起删除。
    setSelection(del, 3);
    expect(handleHardBreakDelete(del.view)).toBe(true);
    expect(del.state().doc.toString()).toBe(`甲${BS}乙`);
    expect(del.state().selection.main.head).toBe(2);

    const delGuard = createHarness(createState(`甲${BS}乙`, EditorSelection.cursor(2)));
    expect(insertHardBreak(delGuard.view)).toBe(true);
    // Delete 落在配对反斜杠位置：同属本次会话的硬换行单元。
    setSelection(delGuard, 2);
    expect(handleHardBreakDelete(delGuard.view)).toBe(true);
    expect(delGuard.state().doc.toString()).toBe(`甲${BS}乙`);
    expect(delGuard.state().selection.main.head).toBe(2);

    const undoHarness = createHarness(createState(`甲${BS}乙`, EditorSelection.cursor(2)));
    expect(insertHardBreak(undoHarness.view)).toBe(true);
    expect(undoHarness.state().doc.toString()).toBe(midDoc);
    const restored = runUndo(undoHarness.state());
    expect(restored.doc.toString()).toBe(`甲${BS}乙`);
    expect(restored.selection.main.head).toBe(2);

    const path = createHarness(createState(`C:${BS}work${BS}乙`, EditorSelection.cursor(8)));
    expect(insertHardBreak(path.view)).toBe(true);
    expect(path.state().doc.toString()).toBe(`C:${BS}work${BS.repeat(3)}\n乙`);
    expect(handleHardBreakBackspace(path.view)).toBe(true);
    expect(path.state().doc.toString()).toBe(`C:${BS}work${BS}乙`);
  });

  it("uses paired escape backslashes across command paths and restores exactly on delete", () => {
    const BS = "\\";
    // 段中有后文：C:\|乙 → C:\\\ + LF + 乙，会话条目 from 指向硬换行反斜杠并记 guard: 1。
    const mid = createHarness(createState(`C:${BS}乙`, EditorSelection.cursor(3)));
    expect(insertHardBreak(mid.view)).toBe(true);
    expect(mid.state().doc.toString()).toBe(`C:${BS.repeat(3)}\n乙`);
    expect(mid.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", from: 4, to: 6, guard: 1 },
    ]);
    expect(handleHardBreakBackspace(mid.view)).toBe(true);
    expect(mid.state().doc.toString()).toBe(`C:${BS}乙`);
    expect(mid.state().selection.main.head).toBe(3);

    // 段末待定 `<br>` → 续写正文回写：继承配对反斜杠，不重复补层。
    const pending = createHarness(createState(`C:${BS}`, EditorSelection.cursor(3)));
    expect(insertHardBreak(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe(`C:${BS.repeat(2)}<br>`);
    expect(pending.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "tag", from: 4, to: 8, guard: 1 },
    ]);
    expect(typeText(pending, "b")).toBe(true);
    expect(pending.state().doc.toString()).toBe(`C:${BS.repeat(3)}\nb`);
    expect(pending.state().field(hardBreakSessionField)).toMatchObject([
      { kind: "slash", from: 4, to: 6, guard: 1 },
    ]);
    // 退格落在下行行首：精确还原为 `C:\b`（保留用户原来的单个反斜杠）。
    setSelection(pending, 6);
    expect(handleHardBreakBackspace(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe(`C:${BS}b`);
    expect(pending.state().selection.main.head).toBe(3);

    // 删空下行最后一个字符退化为 `<br>`：前面已是偶数 `\\`，不重复再补一层。
    const fallback = createHarness(createState(`C:${BS}`, EditorSelection.cursor(3)));
    expect(insertHardBreak(fallback.view)).toBe(true);
    expect(typeText(fallback, "b")).toBe(true);
    expect(fallback.state().doc.toString()).toBe(`C:${BS.repeat(3)}\nb`);
    expect(handleHardBreakBackspace(fallback.view)).toBe(true);
    expect(fallback.state().doc.toString()).toBe(`C:${BS.repeat(2)}<br>`);
  });

  it("deletes only the marker from pre-existing hard breaks without touching escapes", () => {
    const BS = "\\";
    const triple = `甲${BS.repeat(3)}\n乙`;
    const back = createHarness(createState(triple, EditorSelection.cursor(5)));
    expect(handleHardBreakBackspace(back.view)).toBe(true);
    expect(back.state().doc.toString()).toBe(`甲${BS.repeat(2)}乙`);
    expect(back.state().selection.main.head).toBe(3);

    const forward = createHarness(createState(triple, EditorSelection.cursor(3)));
    expect(handleHardBreakDelete(forward.view)).toBe(true);
    expect(forward.state().doc.toString()).toBe(`甲${BS.repeat(2)}乙`);
    expect(forward.state().selection.main.head).toBe(3);

    // 既有文档里反斜杠与硬换行之间的 ASCII 空格是正文，删除标记时不得吞掉。
    const spaced = createHarness(createState(`甲${BS} ${BS}\n乙`, EditorSelection.cursor(5)));
    expect(handleHardBreakBackspace(spaced.view)).toBe(true);
    expect(spaced.state().doc.toString()).toBe(`甲${BS} 乙`);
  });

  it("keeps a literal backslash inside a quote when Enter continues the line", () => {
    // 引用里旧文档本来就有的路径反斜杠：续行时按已验收口径补一个 ASCII 保护空格，
    // cmark 实测为「字面反斜杠 + 软换行」，原文与撤销都精确还原。
    for (const [doc, expected] of [
      ["> C:\\notes\\", "> C:\\notes\\ \n>\n> "],
      ["> > C:\\notes\\", "> > C:\\notes\\ \n> >\n> > "],
    ] as const) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(doc.length)));
      expect(handleBlockquoteEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
      expect(runUndo(harness.state()).doc.toString()).toBe(doc);
    }
  });

  it("keeps pre-existing literal markers untouched when Enter is pressed", () => {
    // 打开文档时就在的字面反斜杠/空格不是「刚手打」：普通 Enter 必须原样保留，
    // 不得升级成硬换行、不得吞掉原字符（这是 cde78655 复审的 BLOCK）。
    const cases: readonly string[] = [
      "甲\\",
      "甲\\\\\\",
      "C:\\",
      "示例路径 C:\\notes\\",
      "\\\\host\\folder\\",
      "甲  ",
      "甲    ",
    ];
    for (const doc of cases) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(doc.length)));
      const handled = handleHardBreakEnter(harness.view);
      // 预置文本一律不升级；即使被别的命令接手，文档也必须逐字不变。
      expect(handled).toBe(false);
      expect(harness.state().doc.toString()).toBe(doc);
    }
  });

  it("pairs escape backslashes for controlled <br> insertion across fallback paths", () => {
    const BS = "\\";
    // 真实键入「反斜杠 + 两个空格」再按 Enter：待定 `<br>` 前补 1 个配对反斜杠。
    const pending = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(pending, "\\  ");
    expect(handleHardBreakEnter(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);
    expect(pending.state().field(hardBreakSessionField)).toMatchObject([
      { from: 3, to: 7, guard: 1 },
    ]);

    const pendingTriple = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(pendingTriple, "\\\\\\  ");
    expect(handleHardBreakEnter(pendingTriple.view)).toBe(true);
    expect(pendingTriple.state().doc.toString()).toBe(`甲${BS.repeat(4)}<br>`);
    expect(pendingTriple.state().field(hardBreakSessionField)).toMatchObject([
      { from: 5, to: 9, guard: 1 },
    ]);

    const pendingEven = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(pendingEven, "\\\\  ");
    expect(handleHardBreakEnter(pendingEven.view)).toBe(true);
    expect(pendingEven.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);
    expect(pendingEven.state().field(hardBreakSessionField)).toMatchObject([{ from: 3, to: 7 }]);

    const handwritten = createHarness(createState("甲", EditorSelection.cursor(1)));
    typeChars(handwritten, "\\    ");
    expect(handleHardBreakEnter(handwritten.view)).toBe(true);
    expect(handwritten.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);
    expect(typeText(handwritten, "乙")).toBe(true);
    expect(handwritten.state().doc.toString()).toBe(`甲${BS.repeat(2)}    \n乙`);

    const del = createHarness(createState("甲\\  \n乙", EditorSelection.cursor(5)));
    expect(handleHardBreakDelete(del.view)).toBe(true);
    expect(del.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);

    const back = createHarness(createState("甲\\  \n乙", EditorSelection.cursor(6)));
    expect(handleHardBreakBackspace(back.view)).toBe(true);
    expect(back.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);

    const selected = createHarness(createState("甲\\  \n乙", EditorSelection.range(5, 6)));
    selected.view.dispatch(
      selected.view.state.update({
        changes: { from: 5, to: 6, insert: "" },
        selection: EditorSelection.cursor(5),
        userEvent: "delete",
      }),
    );
    expect(selected.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);

    const block = createHarness(createState("甲\\  \n乙", EditorSelection.cursor(5)));
    block.view.dispatch(
      block.view.state.update({
        changes: { from: 5, insert: "# " },
        selection: EditorSelection.cursor(7),
        userEvent: "input.type",
      }),
    );
    expect(block.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br># 乙`);

    const evenProtected = createHarness(createState("甲\\\\  \n乙", EditorSelection.range(6, 7)));
    evenProtected.view.dispatch(
      evenProtected.view.state.update({
        changes: { from: 6, to: 7, insert: "" },
        selection: EditorSelection.cursor(6),
        userEvent: "delete",
      }),
    );
    expect(evenProtected.state().doc.toString()).toBe(`甲${BS.repeat(2)}<br>`);
  });

  it("hides the paired backslash in WYSIWYG while keeping session delete protection", () => {
    // 收口 A：与表格 Lane B 同口径。`C:\` + Shift+Enter 写出的 `C:\\<br>` /
    // `C:\\\` + LF 里，紧贴标记的最后 1 个反斜杠属于换行源码跨度：
    // 投影与纯文本复制都必须隐藏它（显示 `C:\` + 换行），会话内 Backspace 仍能精确还原 `C:\`。
    const BS = "\\";
    const LF = "\n";

    // 段末 Shift+Enter → 待定 `<br>`：装饰与纯文本都从配对反斜杠开始。
    const pending = createHarness(createState(`C:${BS}`, EditorSelection.cursor(3)));
    expect(insertHardBreak(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe(`C:${BS.repeat(2)}<br>`);
    expect(pending.state().field(hardBreakSessionField)).toMatchObject([
      { from: 4, to: 8, kind: "tag", guard: 1 },
    ]);
    // WYSIWYG 只露出用户键入的那 1 个反斜杠（不出现 `C:\\` 的视觉跳变）。
    expect(
      projectionRanges(pending.state(), pending.state().field(lineBreakProjectionField)),
    ).toEqual([{ from: 3, to: 8 }]);
    expect(hardBreakPlainText(pending.state(), 0, pending.state().doc.length)).toBe(`C:${BS}${LF}`);
    // 会话内 Backspace 精确还原为 `C:\`（保留用户原来的单个反斜杠）。
    setSelection(pending, 8);
    expect(handleHardBreakBackspace(pending.view)).toBe(true);
    expect(pending.state().doc.toString()).toBe(`C:${BS}`);

    // 续写正文回写成反斜杠硬换行：`C:\\\` + LF + `b` 同样只隐藏最后 1 个反斜杠。
    const slash = createHarness(createState(`C:${BS}`, EditorSelection.cursor(3)));
    expect(insertHardBreak(slash.view)).toBe(true);
    expect(typeText(slash, "b")).toBe(true);
    expect(slash.state().doc.toString()).toBe(`C:${BS.repeat(3)}${LF}b`);
    expect(projectionRanges(slash.state(), slash.state().field(lineBreakProjectionField))).toEqual([
      { from: 3, to: 5 },
    ]);
    expect(hardBreakPlainText(slash.state(), 0, slash.state().doc.length)).toBe(`C:${BS}${LF}b`);
    setSelection(slash, 6);
    expect(handleHardBreakBackspace(slash.view)).toBe(true);
    expect(slash.state().doc.toString()).toBe(`C:${BS}b`);

    // 非本次会话的旧文档：配对反斜杠不被误删（保留用户原有的 `\\`）。
    const opened = createHarness(createState(`C:${BS.repeat(2)}<br>`, EditorSelection.cursor(8)));
    expect(opened.state().field(hardBreakSessionField)).toEqual([]);
    expect(
      projectionRanges(opened.state(), opened.state().field(lineBreakProjectionField)),
    ).toEqual([{ from: 3, to: 8 }]);
    expect(handleHardBreakBackspace(opened.view)).toBe(false);
    expect(opened.state().doc.toString()).toBe(`C:${BS.repeat(2)}<br>`);

    // 四个反斜杠（两对）：只隐藏紧贴标记的最后 1 个，其余 3 个仍是可见正文。
    const quad = createHarness(createState(`C:${BS.repeat(4)}<br>`, EditorSelection.cursor(10)));
    expect(projectionRanges(quad.state(), quad.state().field(lineBreakProjectionField))).toEqual([
      { from: 5, to: 10 },
    ]);
    expect(hardBreakPlainText(quad.state(), 0, quad.state().doc.length)).toBe(
      `C:${BS.repeat(3)}${LF}`,
    );
  });

  it("leaves literal backslashes, opened documents and source mode untouched", () => {
    for (const doc of ["甲\\", "C:\\work\\", "甲\\\n", "甲\\\n\n乙", "`甲\\ <br>乙`"]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(doc.length)));
      expect(handleHardBreakBackspace(harness.view)).toBe(false);
      expect(handleHardBreakDelete(harness.view)).toBe(false);
      expect(harness.state().doc.toString()).toBe(doc);
    }
    const reopened = createHarness(createState("甲<br>", EditorSelection.cursor(5)));
    expect(reopened.state().field(hardBreakSessionField)).toEqual([]);
    expect(handleHardBreakInput(reopened.view, 5, 5, "乙")).toBe(false);
    const source = createHarness(createState("甲", EditorSelection.cursor(1), "source"));
    expect(insertHardBreak(source.view)).toBe(false);
    expect(handleHardBreakEnter(source.view)).toBe(false);
    const table = createHarness(createState("| A |\n|---|\n| 甲 |", EditorSelection.cursor(14)));
    expect(insertHardBreak(table.view)).toBe(false);
    const inlineCode = createHarness(createState("`甲`", EditorSelection.cursor(2)));
    expect(insertHardBreak(inlineCode.view)).toBe(false);
  });

  it("keeps composing input untouched and resets session state on document replacement", () => {
    const harness = createHarness(createState("甲", EditorSelection.cursor(1)));
    expect(insertHardBreak(harness.view)).toBe(true);
    (harness.view as unknown as { composing: boolean }).composing = true;
    expect(handleHardBreakInput(harness.view, 5, 5, "乙")).toBe(false);
    expect(harness.state().doc.toString()).toBe("甲<br>");
    (harness.view as unknown as { composing: boolean }).composing = false;
    harness.view.dispatch(
      harness.view.state.update({
        changes: { from: 0, to: harness.state().doc.length, insert: "别的" },
      }),
    );
    expect(harness.state().field(hardBreakSessionField)).toEqual([]);
    const ordinary = createHarness(createState("甲乙", EditorSelection.cursor(1)));
    expect(handleHardBreakInput(ordinary.view, 1, 1, "丙")).toBe(false);
  });

  it("protects existing hard breaks when lower-line edits invalidate them", () => {
    const slash = createHarness(createState("甲\\\n乙", EditorSelection.range(3, 4)));
    slash.view.dispatch(
      slash.view.state.update({
        changes: { from: 3, to: 4, insert: "" },
        selection: EditorSelection.cursor(3),
        userEvent: "delete",
      }),
    );
    expect(slash.state().doc.toString()).toBe("甲<br>");
    expect(runUndo(slash.state()).doc.toString()).toBe("甲\\\n乙");

    const spaces = createHarness(createState("甲  \n乙", EditorSelection.range(4, 5)));
    spaces.view.dispatch(
      spaces.view.state.update({
        changes: { from: 4, to: 5, insert: "" },
        selection: EditorSelection.cursor(4),
        userEvent: "delete",
      }),
    );
    expect(spaces.state().doc.toString()).toBe("甲<br>");
    expect(runUndo(spaces.state()).doc.toString()).toBe("甲  \n乙");

    const quote = createHarness(createState("> 甲\\\n> 乙", EditorSelection.range(7, 8)));
    quote.view.dispatch(
      quote.view.state.update({
        changes: { from: 7, to: 8, insert: "" },
        selection: EditorSelection.cursor(7),
        userEvent: "delete",
      }),
    );
    expect(quote.state().doc.toString()).toBe("> 甲<br>");
    expect(runUndo(quote.state()).doc.toString()).toBe("> 甲\\\n> 乙");

    const list = createHarness(createState("- 甲  \n  乙", EditorSelection.range(8, 9)));
    list.view.dispatch(
      list.view.state.update({
        changes: { from: 8, to: 9, insert: "" },
        selection: EditorSelection.cursor(8),
        userEvent: "delete",
      }),
    );
    expect(list.state().doc.toString()).toBe("- 甲<br>");
    expect(runUndo(list.state()).doc.toString()).toBe("- 甲  \n  乙");

    // 两空格硬换行删空上行后，行首空格会被 GFM 当缩进：局部转为受控 `<br>` 保留断行。
    const dropUpper = createHarness(createState("甲  \n乙", EditorSelection.range(0, 1)));
    dropUpper.view.dispatch(
      dropUpper.view.state.update({
        changes: { from: 0, to: 1, insert: "" },
        selection: EditorSelection.cursor(0),
        userEvent: "delete",
      }),
    );
    expect(dropUpper.state().doc.toString()).toBe("<br>乙");
    expect(runUndo(dropUpper.state()).doc.toString()).toBe("甲  \n乙");
  });

  it("trims continuation ASCII whitespace when deleting lower content turns a break into <br>", () => {
    const slash = createHarness(createState("甲\\\n     乙", EditorSelection.range(8, 9)));
    slash.view.dispatch(
      slash.view.state.update({
        changes: { from: 8, to: 9, insert: "" },
        selection: EditorSelection.cursor(8),
        userEvent: "delete",
      }),
    );
    expect(slash.state().doc.toString()).toBe("甲<br>");
    expect(runUndo(slash.state()).doc.toString()).toBe("甲\\\n     乙");

    const spaces = createHarness(createState("甲  \n     乙", EditorSelection.range(9, 10)));
    spaces.view.dispatch(
      spaces.view.state.update({
        changes: { from: 9, to: 10, insert: "" },
        selection: EditorSelection.cursor(9),
        userEvent: "delete",
      }),
    );
    expect(spaces.state().doc.toString()).toBe("甲<br>");
    expect(runUndo(spaces.state()).doc.toString()).toBe("甲  \n     乙");
  });

  it("keeps typed block syntax and turns paragraph Enter on an existing hard break into a paragraph", () => {
    const typedSlash = createHarness(createState("甲\\\n乙", EditorSelection.cursor(3)));
    typedSlash.view.dispatch(
      typedSlash.view.state.update({
        changes: { from: 3, insert: "# " },
        selection: EditorSelection.cursor(5),
        userEvent: "input.type",
      }),
    );
    expect(typedSlash.state().doc.toString()).toBe("甲<br># 乙");
    expect(runUndo(typedSlash.state()).doc.toString()).toBe("甲\\\n乙");

    const typedSpaces = createHarness(createState("甲  \n乙", EditorSelection.cursor(4)));
    typedSpaces.view.dispatch(
      typedSpaces.view.state.update({
        changes: { from: 4, insert: "# " },
        selection: EditorSelection.cursor(6),
        userEvent: "input.type",
      }),
    );
    expect(typedSpaces.state().doc.toString()).toBe("甲<br># 乙");
    expect(runUndo(typedSpaces.state()).doc.toString()).toBe("甲  \n乙");

    const paraAfter = createHarness(createState("甲\\\n乙", EditorSelection.cursor(3)));
    paraAfter.view.dispatch(
      paraAfter.view.state.update({
        changes: { from: 3, insert: "\n" },
        selection: EditorSelection.cursor(4),
        userEvent: "input",
        effects: setProseSplitStateEffect.of(null),
      }),
    );
    expect(paraAfter.state().doc.toString()).toBe("甲\n\n乙");
    expect(runUndo(paraAfter.state()).doc.toString()).toBe("甲\\\n乙");

    const splitLower = createHarness(createState("甲  \n乙", EditorSelection.range(4, 5)));
    splitLower.view.dispatch(
      splitLower.view.state.update({
        changes: { from: 4, to: 5, insert: "\n\n" },
        selection: EditorSelection.cursor(6),
        userEvent: "input",
        effects: setProseSplitStateEffect.of(null),
      }),
    );
    expect(splitLower.state().doc.toString()).toBe("甲\n\n");
    expect(runUndo(splitLower.state()).doc.toString()).toBe("甲  \n乙");
  });

  it("does not delete or protect literal markers before a standalone tag outside an ended container", () => {
    const back = createHarness(createState("- 甲\\\n<br>", EditorSelection.cursor(5)));
    expect(handleHardBreakBackspace(back.view)).toBe(false);
    expect(back.state().doc.toString()).toBe("- 甲\\\n<br>");

    const forward = createHarness(createState("- 甲\\\n<br>", EditorSelection.cursor(3)));
    expect(handleHardBreakDelete(forward.view)).toBe(false);
    expect(forward.state().doc.toString()).toBe("- 甲\\\n<br>");

    const protect = createHarness(createState("- 甲\\\n<br>", EditorSelection.range(5, 9)));
    protect.view.dispatch(
      protect.view.state.update({
        changes: { from: 5, to: 9, insert: "" },
        selection: EditorSelection.cursor(5),
        userEvent: "delete",
      }),
    );
    expect(protect.state().doc.toString()).toBe("- 甲\\\n");
  });

  it("does not rewrite literal markers, source mode or whole-document replacement", () => {
    const literal = createHarness(createState("甲\\\n\n乙", EditorSelection.range(4, 5)));
    literal.view.dispatch(
      literal.view.state.update({
        changes: { from: 4, to: 5, insert: "" },
        selection: EditorSelection.cursor(4),
        userEvent: "delete",
      }),
    );
    expect(literal.state().doc.toString()).toBe("甲\\\n\n");

    const source = createHarness(createState("甲\\\n乙", EditorSelection.range(3, 4), "source"));
    source.view.dispatch(
      source.view.state.update({
        changes: { from: 3, to: 4, insert: "" },
        selection: EditorSelection.cursor(3),
        userEvent: "delete",
      }),
    );
    expect(source.state().doc.toString()).toBe("甲\\\n");

    const replaceAll = createHarness(createState("甲\\\n乙", EditorSelection.range(0, 4)));
    replaceAll.view.dispatch(
      replaceAll.view.state.update({
        changes: { from: 0, to: 4, insert: "新文" },
        selection: EditorSelection.cursor(2),
        userEvent: "input.paste",
      }),
    );
    expect(replaceAll.state().doc.toString()).toBe("新文");
  });

  it("merges ASCII continuation whitespace in one Backspace/Delete and keeps non-ASCII content", () => {
    const spacesBack = createHarness(createState("甲\\\n     乙", EditorSelection.cursor(8)));
    expect(handleHardBreakBackspace(spacesBack.view)).toBe(true);
    expect(spacesBack.state().doc.toString()).toBe("甲乙");
    expect(runUndo(spacesBack.state()).doc.toString()).toBe("甲\\\n     乙");

    const spacesForward = createHarness(createState("甲\\\n     乙", EditorSelection.cursor(1)));
    expect(handleHardBreakDelete(spacesForward.view)).toBe(true);
    expect(spacesForward.state().doc.toString()).toBe("甲乙");
    expect(runUndo(spacesForward.state()).doc.toString()).toBe("甲\\\n     乙");

    const quote = createHarness(createState("> 甲\\\n>    乙", EditorSelection.cursor(10)));
    expect(handleHardBreakBackspace(quote.view)).toBe(true);
    expect(quote.state().doc.toString()).toBe("> 甲乙");
    expect(runUndo(quote.state()).doc.toString()).toBe("> 甲\\\n>    乙");

    const list = createHarness(createState("- 甲  \n     乙", EditorSelection.cursor(10)));
    expect(handleHardBreakBackspace(list.view)).toBe(true);
    expect(list.state().doc.toString()).toBe("- 甲乙");
    expect(runUndo(list.state()).doc.toString()).toBe("- 甲  \n     乙");

    const fullWidth = createHarness(createState("甲\\\n\u3000乙", EditorSelection.cursor(4)));
    expect(handleHardBreakBackspace(fullWidth.view)).toBe(false);
    expect(fullWidth.state().doc.toString()).toBe("甲\\\n\u3000乙");

    const fullWidthStart = createHarness(createState("甲\\\n\u3000乙", EditorSelection.cursor(3)));
    expect(handleHardBreakBackspace(fullWidthStart.view)).toBe(true);
    expect(fullWidthStart.state().doc.toString()).toBe("甲\u3000乙");

    const entity = createHarness(createState("甲\\\n&#32;乙", EditorSelection.cursor(8)));
    expect(handleHardBreakBackspace(entity.view)).toBe(false);
    expect(entity.state().doc.toString()).toBe("甲\\\n&#32;乙");
  });

  it("copies real line breaks and restores internal fragments/payloads contextually", () => {
    const sourceDoc = "> 甲\\\n> 乙";
    const source = createHarness(createState(sourceDoc, EditorSelection.range(2, 8)));
    const clipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("copy", clipboard), source.view)).toBe(true);
    expect(clipboard.getData("text/plain")).toBe("甲\n乙");
    expect(JSON.parse(clipboard.getData(HARD_BREAK_CLIPBOARD_MIME))).toMatchObject({
      v: 1,
      markdown: "甲\\\n> 乙",
    });

    const same = createHarness(createState("> 替换", EditorSelection.range(2, 4)));
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), same.view)).toBe(true);
    expect(same.state().doc.toString()).toBe(sourceDoc);

    const normal = createHarness(createState("头尾", EditorSelection.cursor(1)));
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), normal.view)).toBe(true);
    expect(normal.state().doc.toString()).toBe("头甲\\\n乙尾");

    const heading = createHarness(createState("# 替换", EditorSelection.range(2, 4)));
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), heading.view)).toBe(true);
    expect(heading.state().doc.toString()).toBe("# 甲<br>乙");
  });

  it("adapts internal hard-break paste to target container and strips source structure", () => {
    const copyFrom = (doc: string, from: number, to: number) => {
      const harness = createHarness(createState(doc, EditorSelection.range(from, to)));
      const clipboard = fakeClipboard();
      expect(handleCopyOrCut(copyEvent("copy", clipboard), harness.view)).toBe(true);
      return clipboard;
    };
    const pasteInto = (doc: string, from: number, to: number, clipboard: FakeClipboard) => {
      const harness = createHarness(createState(doc, EditorSelection.range(from, to)));
      expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
      return harness.state().doc.toString();
    };

    const listCopy = copyFrom("- 甲\\\n  乙", 2, 8);
    expect(JSON.parse(listCopy.getData(HARD_BREAK_CLIPBOARD_MIME))).toMatchObject({
      markdown: "甲\\\n  乙",
      sourcePrefixes: ["  "],
    });
    expect(pasteInto("头尾", 1, 1, listCopy)).toBe("头甲\\\n乙尾");
    expect(pasteInto("- 替换", 2, 4, listCopy)).toBe("- 甲\\\n  乙");

    const plainCopy = copyFrom("甲\\\n乙", 0, 4);
    expect(pasteInto("> 替换", 2, 4, plainCopy)).toBe("> 甲\\\n> 乙");
    expect(pasteInto("- 替换", 2, 4, plainCopy)).toBe("- 甲\\\n  乙");
    expect(pasteInto("10. 替换", 4, 6, plainCopy)).toBe("10. 甲\\\n    乙");
    expect(pasteInto("- [x] 替换", 6, 8, plainCopy)).toBe("- [x] 甲\\\n  乙");
    expect(pasteInto("> - 替换", 4, 6, plainCopy)).toBe("> - 甲\\\n>   乙");
    expect(pasteInto(">替换", 1, 3, plainCopy)).toBe(">甲\\\n>乙");

    const deepCopy = copyFrom("> - 甲\\\n>   乙", 4, 12);
    expect(JSON.parse(deepCopy.getData(HARD_BREAK_CLIPBOARD_MIME))).toMatchObject({
      sourcePrefixes: [">   "],
    });
    expect(pasteInto("头尾", 1, 1, deepCopy)).toBe("头甲\\\n乙尾");
    expect(pasteInto("> 替换", 2, 4, deepCopy)).toBe("> 甲\\\n> 乙");
  });

  it("preserves same-container spacing verbatim and keeps whole-block copies intact", () => {
    const copyFrom = (doc: string, from: number, to: number) => {
      const harness = createHarness(createState(doc, EditorSelection.range(from, to)));
      const clipboard = fakeClipboard();
      expect(handleCopyOrCut(copyEvent("copy", clipboard), harness.view)).toBe(true);
      return clipboard;
    };
    const pasteInto = (doc: string, from: number, to: number, clipboard: FakeClipboard) => {
      const harness = createHarness(createState(doc, EditorSelection.range(from, to)));
      expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
      return harness.state().doc.toString();
    };

    const plainSpacing = copyFrom("甲\\\n \t 乙", 0, 7);
    expect(pasteInto("头尾", 1, 1, plainSpacing)).toBe("头甲\\\n \t 乙尾");

    const listDoc = "- 甲\\\n     \t乙";
    const listSpacing = copyFrom(listDoc, 2, listDoc.length);
    expect(pasteInto("- 替换", 2, 4, listSpacing)).toBe(listDoc);
    expect(pasteInto("头尾", 1, 1, listSpacing)).toBe("头甲\\\n   \t乙尾");

    const wholeList = copyFrom(listDoc, 0, listDoc.length);
    expect(pasteInto("替换", 0, 2, wholeList)).toBe(listDoc);

    const wholeQuoteDoc = "> 甲\\\n> 乙";
    const wholeQuote = copyFrom(wholeQuoteDoc, 0, wholeQuoteDoc.length);
    expect(pasteInto("替换", 0, 2, wholeQuote)).toBe(wholeQuoteDoc);

    const attributedDoc = '- 甲<br title="a>b">乙';
    const attributed = copyFrom(attributedDoc, 2, attributedDoc.length);
    expect(pasteInto("头尾", 1, 1, attributed)).toBe('头甲<br title="a>b">乙尾');
  });

  it("keeps legacy payloads readable and rejects malformed optional prefix metadata", () => {
    const pasteWithPayload = (
      payloadMarkdown: string,
      plain: string,
      target: string,
      from: number,
      to: number,
      optional: Record<string, unknown> = {},
    ) => {
      const clipboard = fakeClipboard();
      clipboard.setData("text/plain", plain);
      clipboard.setData(
        HARD_BREAK_CLIPBOARD_MIME,
        JSON.stringify({ v: 1, markdown: payloadMarkdown, ...optional }),
      );
      const harness = createHarness(createState(target, EditorSelection.range(from, to)));
      const handled = handleHardBreakPaste(copyEvent("paste", clipboard), harness.view);
      return { handled, doc: harness.state().doc.toString() };
    };

    expect(pasteWithPayload("甲\\\n乙", "甲\n乙", "头尾", 1, 1)).toEqual({
      handled: true,
      doc: "头甲\\\n乙尾",
    });
    expect(pasteWithPayload("甲\\\n> 乙", "甲\n乙", "头尾", 1, 1)).toEqual({
      handled: true,
      doc: "头甲\\\n乙尾",
    });
    expect(pasteWithPayload("甲\\\n乙", "甲\n乙", "头尾", 1, 1, { sourcePrefixes: "  " })).toEqual({
      handled: false,
      doc: "头尾",
    });
    expect(
      pasteWithPayload("甲\\\n乙", "甲\n乙", "头尾", 1, 1, { sourcePrefixes: ["", ""] }),
    ).toEqual({ handled: false, doc: "头尾" });
    expect(pasteWithPayload("甲\\\n乙", "甲\n乙", "头尾", 1, 1, { sourcePrefixes: ["x"] })).toEqual(
      { handled: false, doc: "头尾" },
    );
    expect(
      pasteWithPayload("甲\\\n乙", "甲\n乙", "头尾", 1, 1, { sourcePrefixes: ["   "] }),
    ).toEqual({ handled: false, doc: "头尾" });
  });

  it("converts empty-selection linewise copy/cut and preserves linewise paste drop points", () => {
    const copyLine = (doc: string, cursor: number) => {
      const harness = createHarness(createState(doc, EditorSelection.cursor(cursor)));
      const clipboard = fakeClipboard();
      expect(handleCopyOrCut(copyEvent("copy", clipboard), harness.view)).toBe(true);
      return clipboard;
    };
    const pasteAt = (doc: string, from: number, to: number, clipboard: FakeClipboard) => {
      const harness = createHarness(createState(doc, EditorSelection.range(from, to)));
      expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
      return harness;
    };

    const slashLine = copyLine("甲\\\n乙\n\n后文", 1);
    expect(slashLine.getData("text/plain")).toBe("甲");
    expect(JSON.parse(slashLine.getData(HARD_BREAK_CLIPBOARD_MIME))).toMatchObject({
      v: 1,
      markdown: "甲\\",
      linewise: true,
    });
    const pastedLine = pasteAt("头\n尾", 2, 2, slashLine);
    expect(pastedLine.state().doc.toString()).toBe("头\n甲\n尾");
    expect(pastedLine.state().selection.main.head).toBe(4);

    const spacesLine = copyLine("甲  \n乙\n\n后文", 1);
    expect(spacesLine.getData("text/plain")).toBe("甲");
    expect(pasteAt("头\n尾", 0, 0, spacesLine).state().doc.toString()).toBe("甲\n头\n尾");

    const tagLine = copyLine("甲<br>\n乙\n\n后文", 1);
    expect(tagLine.getData("text/plain")).toBe("甲");
    expect(pasteAt("头\n尾", 2, 2, tagLine).state().doc.toString()).toBe("头\n甲\n尾");

    const inlineTagLine = copyLine("甲<br>乙\n\n后文", 1);
    expect(inlineTagLine.getData("text/plain")).toBe("甲\n乙");
    // 行内标签随整行复制时保留原写法，不再降级为软换行。
    expect(pasteAt("头\n尾", 2, 2, inlineTagLine).state().doc.toString()).toBe("头\n甲<br>乙\n尾");

    const plainLine = createHarness(createState("甲乙\n后文", EditorSelection.cursor(1)));
    const plainClipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("copy", plainClipboard), plainLine.view)).toBe(false);
    expect(plainClipboard.entries()).toEqual({});

    const cutHarness = createHarness(createState("甲\\\n乙\n\n后文", EditorSelection.cursor(1)));
    const cutClipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("cut", cutClipboard), cutHarness.view)).toBe(true);
    expect(cutClipboard.getData("text/plain")).toBe("甲");
    expect(cutHarness.state().doc.toString()).toBe("乙\n\n后文");
    expect(runUndo(cutHarness.state()).doc.toString()).toBe("甲\\\n乙\n\n后文");
  });

  it("keeps inline hard breaks from linewise copies and drops dangling markers", () => {
    const copyLine = (doc: string, cursor = 1) => {
      const harness = createHarness(createState(doc, EditorSelection.cursor(cursor)));
      const clipboard = fakeClipboard();
      expect(handleCopyOrCut(copyEvent("copy", clipboard), harness.view)).toBe(true);
      return clipboard;
    };
    const pasteInto = (doc: string, from: number, clipboard: FakeClipboard) => {
      const harness = createHarness(createState(doc, EditorSelection.cursor(from)));
      expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
      return harness.state().doc.toString();
    };

    // 行内标签（含大小写/属性/连续）保留原写法；纯文本只给真实换行。
    for (const [source, expectedMarkdown] of [
      ["甲<br>乙", "甲<br>乙"],
      ["甲<BR />乙", "甲<BR />乙"],
      ["甲<br><br/>乙", "甲<br><br/>乙"],
      ['甲<Br title="a>b"/>乙', '甲<Br title="a>b"/>乙'],
    ] as const) {
      const clipboard = copyLine(source);
      expect(JSON.parse(clipboard.getData(HARD_BREAK_CLIPBOARD_MIME))).toMatchObject({
        v: 1,
        markdown: expectedMarkdown,
        linewise: true,
      });
      expect(pasteInto("头\n尾", 2, clipboard)).toBe(`头\n${expectedMarkdown}\n尾`);
      expect(pasteInto("", 0, clipboard)).toBe(`${expectedMarkdown}\n`);
    }

    // 同一行既有行内硬换行又以硬换行标记结尾：保留行内，丢弃断尾标记。
    for (const source of ['甲<Br title="a>b"/>乙\\', "甲<BR />乙  ", "甲<br>乙<br>"]) {
      const clipboard = copyLine(source);
      expect(clipboard.getData("text/plain")).toBe("甲\n乙");
      expect(JSON.parse(clipboard.getData(HARD_BREAK_CLIPBOARD_MIME)).markdown).toBe(
        source.startsWith("甲<Br")
          ? '甲<Br title="a>b"/>乙'
          : source.startsWith("甲<BR")
            ? "甲<BR />乙"
            : "甲<br>乙",
      );
      expect(pasteInto("头\n尾", 2, clipboard)).not.toContain("\\");
      expect(pasteInto("头\n尾", 2, clipboard)).toBe(
        `头\n甲\n乙\n尾`.replace(
          "甲\n乙",
          source.startsWith("甲<Br")
            ? '甲<Br title="a>b"/>乙'
            : source.startsWith("甲<BR")
              ? "甲<BR />乙"
              : "甲<br>乙",
        ),
      );
    }

    // 代码/转义/路径里的尖括号与字面反斜杠不得被当成硬换行。
    for (const doc of ["甲`<br>`乙", "甲\\乙", "甲\\", "甲  "]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(1)));
      const clipboard = fakeClipboard();
      expect(handleCopyOrCut(copyEvent("copy", clipboard), harness.view)).toBe(false);
      expect(clipboard.entries()).toEqual({});
    }

    // 行尾标记的单行复制仍不额外制造硬换行、不露源码。
    for (const [source, expectedMarkdown] of [
      ["甲\\\n乙", "甲\\"],
      ["甲  \n乙", "甲  "],
      ["甲<br>\n乙", "甲<br>"],
    ] as const) {
      const clipboard = copyLine(source);
      expect(clipboard.getData("text/plain")).toBe("甲");
      expect(JSON.parse(clipboard.getData(HARD_BREAK_CLIPBOARD_MIME)).markdown).toBe(
        expectedMarkdown,
      );
      expect(pasteInto("头\n尾", 2, clipboard)).toBe("头\n甲\n尾");
    }
  });

  it("uses strict interiors for protected inline ranges and rejects link/HTML/structured contexts", () => {
    const contextAt = (doc: string, position: number, extra: readonly Extension[] = []) =>
      isEditableHardBreakContext(
        createState(doc, EditorSelection.cursor(position), "wysiwyg", extra),
        position,
        position,
      );
    const BS = "\\";
    // 行内代码边界外侧放行，严格内部拒绝。
    expect(contextAt("`code`", 0)).toBe(true);
    expect(contextAt("`code`", 6)).toBe(true);
    expect(contextAt("`code`", 3)).toBe(false);
    // 行内 HTML 标签严格内部拒绝，外侧放行。
    const html = '甲<span class="ab">乙';
    const tagEnd = html.indexOf(">") + 1;
    expect(contextAt(html, html.indexOf("class") + 1)).toBe(false);
    expect(contextAt(html, 1)).toBe(true);
    expect(contextAt(html, tagEnd)).toBe(true);
    // 链接：可见文字内允许，URL / 标题严格内部拒绝。
    const link = '[text](https://a.com "title")';
    expect(contextAt(link, 2)).toBe(true);
    expect(contextAt(link, link.indexOf("https") + 2)).toBe(false);
    expect(contextAt(link, link.indexOf("title") + 2)).toBe(false);
    // 引用式链接：[id] 标签段内部拒绝，显示文字允许。
    const ref = "[text][id]";
    expect(contextAt(ref, 2)).toBe(true);
    expect(contextAt(ref, ref.indexOf("id") + 1)).toBe(false);
    // 图片：alt 可见文字允许，URL 内部拒绝。
    const image = "![alt](./a.png)";
    expect(contextAt(image, 3)).toBe(true);
    expect(contextAt(image, image.indexOf("./a.png") + 2)).toBe(false);

    // 非容器 structured-block（数学块 / Mermaid / directive 等）拒绝硬换行。
    const structuredPlugin: MarkdownSyntaxPlugin = {
      id: "test.structured-block",
      name: "Structured Block",
      nodePolicies: {
        Blockquote: {
          kind: "directive",
          renderPolicy: "directive-panel",
          editPolicy: "structured",
          interactionPolicy: "structured-block",
          priority: 30,
          markerNodeNames: ["QuoteMark"],
          contentStrategy: "after-first-marker",
        },
      },
    };
    const structuredState = createState("> 甲", EditorSelection.cursor(3), "wysiwyg", [
      syntaxPluginRegistryFacet.of(new SyntaxPluginRegistry([structuredPlugin])),
    ]);
    expect(isEditableHardBreakContext(structuredState, 3, 3)).toBe(false);

    // 行内公式（inline-math）同样只保护严格内部。
    const inlineMathPlugin: MarkdownSyntaxPlugin = {
      id: "test.inline-math",
      name: "Inline Math",
      nodePolicies: {
        Emphasis: {
          kind: "inline-math",
          renderPolicy: "inline-visible-markers",
          editPolicy: "native",
          interactionPolicy: "reveal-source",
          priority: 43,
          markerNodeNames: ["EmphasisMark"],
          contentStrategy: "between-markers",
        },
      },
    };
    const mathState = createState("*x*", EditorSelection.cursor(1), "wysiwyg", [
      syntaxPluginRegistryFacet.of(new SyntaxPluginRegistry([inlineMathPlugin])),
    ]);
    expect(isEditableHardBreakContext(mathState, 1, 1)).toBe(false);
    expect(isEditableHardBreakContext(mathState, 3, 3)).toBe(true);

    // Shift+Enter：`code`| 外侧放行，内部拒绝。
    const afterCode = createHarness(createState("`code`", EditorSelection.cursor(6)));
    expect(insertHardBreak(afterCode.view)).toBe(true);
    expect(afterCode.state().doc.toString()).toBe("`code`<br>");
    const insideCode = createHarness(createState("`code`", EditorSelection.cursor(2)));
    expect(insertHardBreak(insideCode.view)).toBe(false);
    // 粘贴同样按严格边界判定：`code`| 放行，行内代码内部拒绝。
    const sourceForPaste = createHarness(createState(`甲${BS}\n乙`, EditorSelection.range(0, 4)));
    const clip = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("copy", clip), sourceForPaste.view)).toBe(true);
    const pasteBoundary = createHarness(createState("`code`", EditorSelection.cursor(6)));
    expect(handleHardBreakPaste(copyEvent("paste", clip), pasteBoundary.view)).toBe(true);
    const pasteInside = createHarness(createState("`code`", EditorSelection.cursor(2)));
    expect(handleHardBreakPaste(copyEvent("paste", clip), pasteInside.view)).toBe(false);
  });

  it("keeps inline wrappers intact when deciding slash hard-break safety", () => {
    const BS = "\\";
    // `**foo|**`：写成反斜杠硬换行会破坏 StrongEmphasis，安全回退为 `<br>`。
    for (const [doc, at] of [
      ["**foo**", 5],
      ["*foo*", 4],
      ["~~foo~~", 5],
    ] as const) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(at)));
      expect(insertHardBreak(harness.view)).toBe(true);
      const after = harness.state().doc.toString();
      expect(after).toContain("<br>");
      expect(after).not.toContain("\\\n");
      expect(after.slice(0, at) + after.slice(at + 4)).toBe(doc);
    }

    // 链接可见文字内换行保留 Link 节点：允许反斜杠写法。
    const link = createHarness(createState("[foo](url)", EditorSelection.cursor(4)));
    expect(insertHardBreak(link.view)).toBe(true);
    expect(link.state().doc.toString()).toBe(`[foo${BS}\n](url)`);

    // 待定 `<br>` 回写同样校验外层行内包装，`**甲<br>**` 上屏不得破坏粗体。
    const strong = createHarness(createState("**甲**", EditorSelection.cursor(3)));
    expect(insertHardBreak(strong.view)).toBe(true);
    expect(strong.state().doc.toString()).toBe("**甲<br>**");
    expect(typeText(strong, "乙")).toBe(true);
    // 续写后外层 StrongEmphasis 完整包裹硬换行：允许安全回写为反斜杠写法。
    expect(strong.state().doc.toString()).toBe(`**甲${BS}\n乙**`);
  });

  it("falls back to the plain-text paste path when a linewise paste is rejected on a protected boundary", () => {
    const doc = "Title\n=====";
    const harness = createHarness(
      createState(
        doc,
        EditorSelection.cursor(doc.length),
        "wysiwyg",
        [],
        ["blocks", "default-atoms"],
      ),
    );
    expect(isEditableHardBreakContext(harness.state(), doc.length, doc.length)).toBe(true);
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", "甲");
    clipboard.setData(
      HARD_BREAK_CLIPBOARD_MIME,
      JSON.stringify({ v: 1, markdown: "甲\\", linewise: true }),
    );

    // 行模式事务插在受保护 setext 原子内部的 line.from 上，被保护层拒绝；
    // 退回纯文本路径在光标边界插入，单事务写入并可一次撤销。
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("Title\n=====甲");
    expect(harness.transactions()).toHaveLength(1);
    expect(harness.transactions()[0]!.docChanged).toBe(true);
    expect(runUndo(harness.state()).doc.toString()).toBe(doc);
  });

  it("keeps a protected marker selection safe instead of swallowing or bypassing a rejected linewise paste", () => {
    const doc = "- alpha";
    const harness = createHarness(
      createState(doc, EditorSelection.range(0, 2), "wysiwyg", [], ["blocks"]),
    );
    expect(isEditableHardBreakContext(harness.state(), 0, 2)).toBe(true);
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", "甲");
    clipboard.setData(
      HARD_BREAK_CLIPBOARD_MIME,
      JSON.stringify({ v: 1, markdown: "甲\\", linewise: true }),
    );

    // 行模式事务与纯文本替换都覆盖受保护 marker（非“更宽选区”）：
    // 交回默认粘贴（其 text/plain 事务同样会被保护过滤器拒绝），不应写入或绕过。
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(false);
    expect(harness.transactions()).toHaveLength(0);
    expect(harness.state().doc.toString()).toBe(doc);
    const defaultTransaction = harness.state().update({
      changes: { from: 0, to: 2, insert: "甲" },
      selection: EditorSelection.cursor(1),
      userEvent: "input.paste",
    });
    expect(defaultTransaction.docChanged).toBe(false);
    expect(defaultTransaction.state.doc.toString()).toBe(doc);
  });

  it("keeps rejected linewise paste on protected markers out of smart-paste handoff paths", () => {
    const doc = "- alpha";
    const harness = createHarness(
      createState(doc, EditorSelection.range(0, 2), "wysiwyg", [], ["blocks"]),
    );
    const url = "https://example.com";
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", url);
    clipboard.setData(
      HARD_BREAK_CLIPBOARD_MIME,
      JSON.stringify({ v: 1, markdown: url, linewise: true }),
    );

    // 默认路径会被 smart paste 的“选中文字包 URL”分支带授权注解接管并绕过保护，
    // 因此这里不交回默认路径，而是显式走保护过滤器（被拒绝且不发文档变更）。
    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe(doc);
    expect(harness.transactions()).toHaveLength(1);
    expect(harness.transactions()[0]!.docChanged).toBe(false);
  });

  it("applies the protection check to hard-break selection payloads on protected atoms", () => {
    const doc = "Before [^n] after\n\n[^n]: note\n";
    const harness = createHarness(
      createState(doc, EditorSelection.range(7, 11), "wysiwyg", [], ["default-atoms"]),
    );
    expect(isEditableHardBreakContext(harness.state(), 7, 11)).toBe(true);
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", "甲\n乙");
    clipboard.setData(HARD_BREAK_CLIPBOARD_MIME, JSON.stringify({ v: 1, markdown: "甲<br>乙" }));

    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(false);
    expect(harness.transactions()).toHaveLength(0);
    expect(harness.state().doc.toString()).toBe(doc);
  });

  it("writes a cross-range linewise paste in one transaction with one-step undo", () => {
    const doc = "ab\ncd";
    const selection = EditorSelection.create([
      EditorSelection.range(0, 1),
      EditorSelection.range(4, 5),
    ]);
    const harness = createHarness(
      createState(doc, selection, "wysiwyg", [EditorState.allowMultipleSelections.of(true)]),
    );
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", "甲");
    clipboard.setData(
      HARD_BREAK_CLIPBOARD_MIME,
      JSON.stringify({ v: 1, markdown: "甲\\", linewise: true }),
    );

    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("甲b\nc甲");
    expect(harness.transactions()).toHaveLength(1);
    const undone = runUndo(harness.state());
    expect(undone.doc.toString()).toBe(doc);
    expect(undone.selection.ranges.map((range) => [range.from, range.to])).toEqual([
      [0, 1],
      [4, 5],
    ]);
  });

  it("does not partially write a cross-range linewise paste touching a protected marker", () => {
    const doc = "- ab\n\ncd";
    const selection = EditorSelection.create([
      EditorSelection.range(0, 2),
      EditorSelection.range(6, 7),
    ]);
    const harness = createHarness(
      createState(
        doc,
        selection,
        "wysiwyg",
        [EditorState.allowMultipleSelections.of(true)],
        ["blocks"],
      ),
    );
    const clipboard = fakeClipboard();
    clipboard.setData("text/plain", "甲");
    clipboard.setData(
      HARD_BREAK_CLIPBOARD_MIME,
      JSON.stringify({ v: 1, markdown: "甲\\", linewise: true }),
    );

    expect(handleHardBreakPaste(copyEvent("paste", clipboard), harness.view)).toBe(false);
    expect(harness.transactions()).toHaveLength(0);
    expect(harness.state().doc.toString()).toBe(doc);
  });

  it("keeps plain copy, cut undo, source mode and mismatched private payload behave safely", () => {
    const plainState = createHarness(createState("甲\n乙", EditorSelection.range(0, 3)));
    const plainClipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("copy", plainClipboard), plainState.view)).toBe(false);
    expect(plainClipboard.entries()).toEqual({});

    const cutState = createHarness(createState("甲\\\n乙", EditorSelection.range(0, 4)));
    const cutClipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("cut", cutClipboard), cutState.view)).toBe(true);
    expect(cutClipboard.getData("text/plain")).toBe("甲\n乙");
    expect(cutState.state().doc.toString()).toBe("");
    expect(runUndo(cutState.state()).doc.toString()).toBe("甲\\\n乙");

    const source = createHarness(createState("甲\\\n乙", EditorSelection.range(0, 4), "source"));
    const sourceClipboard = fakeClipboard();
    expect(handleCopyOrCut(copyEvent("copy", sourceClipboard), source.view)).toBe(false);

    const forged = fakeClipboard();
    forged.setData("text/plain", "甲X乙");
    forged.setData(HARD_BREAK_CLIPBOARD_MIME, JSON.stringify({ v: 1, markdown: "甲\\\n> 乙" }));
    const target = createHarness(createState("头尾", EditorSelection.cursor(1)));
    expect(handleHardBreakPaste(copyEvent("paste", forged), target.view)).toBe(false);
    expect(target.state().doc.toString()).toBe("头尾");
  });
});

/** 换行投影的装饰范围（含挂件与隐藏标记），用于断言配对反斜杠是否被纳入源码跨度。 */
describe("硬换行边界 Enter：行尾与续行内容起点按同一个结构边界拆段/拆项", () => {
  const BS = "\\";

  it.each([
    ["> alpha\nbeta\\\nnext", "> alpha\nbeta\n>\n> next"],
    ["> alpha\n> beta\\\n> next", "> alpha\n> beta\n>\n> next"],
    ["> > alpha\nbeta\\\nnext", "> > alpha\nbeta\n> >\n> > next"],
  ])("引用续行硬换行边界 %j 与普通 Enter 同口径分段", (doc, expected) => {
    const expectedHead = expected.indexOf("next");
    const markerHead = doc.indexOf("\\");
    for (const head of [markerHead, doc.indexOf("next")]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
      expect(harness.state().selection.main.head).toBe(expectedHead);
      const undone = runUndo(harness.state());
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(head);
    }
  });

  it.each([
    ["alpha\\\nbeta", 5, "alpha\n\nbeta", 7],
    ["alpha\\\nbeta", 7, "alpha\n\nbeta", 7],
  ])("普通正文 %j head=%i 形成空行分段且无字面反斜杠/段首 br", (doc, head, expected, cursor) => {
    const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
    expect(handleHardBreakEnter(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe(expected);
    expect(harness.state().selection.main.head).toBe(cursor);
    expect(harness.state().doc.toString()).not.toContain(BS);
    const undone = runUndo(harness.state());
    expect(undone.doc.toString()).toBe(doc);
    expect(undone.selection.main.head).toBe(head);
  });

  it.each([
    ["> alpha\\\n> beta", 7, "> alpha\n>\n> beta", 12],
    ["> alpha\\\n> beta", 11, "> alpha\n>\n> beta", 12],
  ])("引用边界 %j head=%i 引用内分段", (doc, head, expected, cursor) => {
    const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
    expect(handleHardBreakEnter(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe(expected);
    expect(harness.state().selection.main.head).toBe(cursor);
    const undone = runUndo(harness.state());
    expect(undone.doc.toString()).toBe(doc);
    expect(undone.selection.main.head).toBe(head);
  });

  it.each([
    ["- alpha\\\n  beta", 7, "- alpha\n- beta", 10],
    ["- alpha\\\n  beta", 11, "- alpha\n- beta", 10],
    ["- alpha\\\nbeta", 7, "- alpha\n- beta", 10],
    ["- alpha\\\nbeta", 9, "- alpha\n- beta", 10],
  ])("无序列表续行 %j head=%i 新起同级条目", (doc, head, expected, cursor) => {
    const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
    expect(handleHardBreakEnter(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe(expected);
    expect(harness.state().selection.main.head).toBe(cursor);
    const undone = runUndo(harness.state());
    expect(undone.doc.toString()).toBe(doc);
    expect(undone.selection.main.head).toBe(head);
  });

  it("有序列表按现有编号规则新起项", () => {
    for (const [doc, expected] of [
      ["1. alpha\\\n   beta", "1. alpha\n2. beta"],
      ["10. alpha\\\n    beta", "10. alpha\n11. beta"],
      ["3) alpha\\\n   beta", "3) alpha\n4) beta"],
    ] as const) {
      for (const head of [doc.indexOf("\\"), doc.indexOf("beta")]) {
        const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
        expect(handleHardBreakEnter(harness.view)).toBe(true);
        expect(harness.state().doc.toString()).toBe(expected);
        expect(harness.state().selection.main.head).toBe(expected.indexOf("beta"));
      }
    }
  });

  it("任务列表新起未勾选同级条目", () => {
    for (const [doc, expected] of [
      ["- [x] alpha\\\n  beta", "- [x] alpha\n- [ ] beta"],
      ["- [ ] alpha\\\n  beta", "- [ ] alpha\n- [ ] beta"],
    ] as const) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(doc.indexOf("beta"))));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
      expect(harness.state().selection.main.head).toBe(expected.indexOf("beta"));
    }
  });

  it("嵌套引用/列表保持目标容器层级", () => {
    for (const [doc, expected] of [
      ["> > alpha\\\n> > beta", "> > alpha\n> >\n> > beta"],
      ["> > alpha\\\nbeta", "> > alpha\n> >\n> > beta"],
      ["> - alpha\\\n>   beta", "> - alpha\n> - beta"],
      ["> 1. alpha\\\n>    beta", "> 1. alpha\n> 2. beta"],
      ["> - [ ] alpha\\\n>   beta", "> - [ ] alpha\n> - [ ] beta"],
      ["- > alpha\\\n  > beta", "- > alpha\n  >\n  > beta"],
      ["1. > alpha\\\n   > beta", "1. > alpha\n   >\n   > beta"],
      ["- > alpha\\\nbeta", "- > alpha\n  >\n  > beta"],
      ["- spring\n  - alpha\\\n    beta", "- spring\n  - alpha\n  - beta"],
    ] as const) {
      const head = doc.indexOf("beta");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(expected);
      expect(harness.state().selection.main.head).toBe(expected.indexOf("beta"));
    }
  });

  it("双空格旧硬换行同样按边界消费，不带会话状态也可工作", () => {
    const doc = "alpha  \nbeta";
    for (const head of [5, 8]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe("alpha\n\nbeta");
      expect(harness.state().selection.main.head).toBe(7);
      const undone = runUndo(harness.state());
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(head);
    }
  });

  it("配对反斜杠只消费配对+标记，保留用户字面反斜杠", () => {
    const doc = `C:${BS.repeat(3)}\nbeta`;
    for (const head of [3, 6]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe(`C:${BS}\n\nbeta`);
      expect(harness.state().selection.main.head).toBe(5);
      const undone = runUndo(harness.state());
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(head);
    }
  });

  it("已识别的行内 <br> 与硬换行叠加时保留标签，仅消费硬换行边界", () => {
    const doc = `A<br>B${BS}\nC`;
    const harness = createHarness(createState(doc, EditorSelection.cursor(6)));
    expect(handleHardBreakEnter(harness.view)).toBe(true);
    expect(harness.state().doc.toString()).toBe("A<br>B\n\nC");
    expect(harness.state().selection.main.head).toBe(8);
    const undone = runUndo(harness.state());
    expect(undone.doc.toString()).toBe(doc);
  });

  it("续行非空才按边界拆分，空续行 / 无效末尾标记不误删", () => {
    for (const doc of ["alpha\\\n", "alpha\\\n\nbeta", "\\\nbeta"]) {
      const state = createState(doc, EditorSelection.cursor(doc.length));
      const harness = createHarness(state);
      expect(handleHardBreakEnter(harness.view)).toBe(false);
      expect(harness.state().doc.toString()).toBe(doc);
    }
  });

  it("多选区不接管硬换行边界，保留既有约定", () => {
    const state = createState(
      "alpha\\\nbeta",
      EditorSelection.create([EditorSelection.cursor(5), EditorSelection.cursor(7)]),
      "wysiwyg",
      [EditorState.allowMultipleSelections.of(true)],
    );
    const harness = createHarness(state);
    expect(handleHardBreakEnter(harness.view)).toBe(false);
    expect(harness.state().doc.toString()).toBe("alpha\\\nbeta");
  });

  it("源码模式不接管硬换行边界", () => {
    const state = createState("alpha\\\nbeta", EditorSelection.cursor(5), "source");
    const harness = createHarness(state);
    expect(handleHardBreakEnter(harness.view)).toBe(false);
    expect(harness.state().doc.toString()).toBe("alpha\\\nbeta");
  });

  it("普通正文边界同样支持一次 Backspace 原位还原与重新输入", () => {
    const doc = "alpha\\\nbeta";
    for (const head of [5, 7]) {
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(true);
      expect(harness.state().doc.toString()).toBe("alpha\n\nbeta");
      const handled = deleteMarkdownMarkupBackward({
        state: harness.state(),
        dispatch(transaction) {
          harness.view.dispatch(transaction);
        },
      });
      expect(handled).toBe(true);
      expect(harness.state().doc.toString()).toBe(doc);
      expect(harness.state().selection.main.head).toBe(head);
    }
  });

  it("代码块与表格受保护内容不接管硬换行边界", () => {
    const cases = ["```\nalpha\\\nbeta\n```", "| a | b |\n| - | - |\n| alpha\\ | beta |"];
    for (const doc of cases) {
      const head = doc.indexOf("\\");
      const harness = createHarness(createState(doc, EditorSelection.cursor(head)));
      expect(handleHardBreakEnter(harness.view)).toBe(false);
      expect(harness.state().doc.toString()).toBe(doc);
    }
  });

  it("输入法组合中不接管", () => {
    const harness = createHarness(createState("alpha\\\nbeta", EditorSelection.cursor(5)));
    Object.defineProperty(harness.view, "composing", { value: true, configurable: true });
    expect(handleHardBreakEnter(harness.view)).toBe(false);
  });

  it("普通 Enter 在无硬换行边界时仍走既有分段规则", () => {
    const harness = createHarness(createState("alpha", EditorSelection.cursor(5)));
    expect(handleHardBreakEnter(harness.view)).toBe(false);
    expect(harness.state().doc.toString()).toBe("alpha");
  });
});

function projectionRanges(
  state: EditorState,
  projection: { readonly decorations: DecorationSet },
): { from: number; to: number }[] {
  return collectRanges(projection.decorations, state.doc.length);
}

function collectRanges(set: DecorationSet, length: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  set.between(0, length, (from, to) => {
    out.push({ from, to });
  });
  return out;
}

function undoStateText(state: EditorState): string {
  let next = state;
  undo({
    state,
    dispatch(transaction) {
      next = transaction.state;
    },
  });
  return next.doc.toString();
}
