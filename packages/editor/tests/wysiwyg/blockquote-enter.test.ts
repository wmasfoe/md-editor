/**
 * @file blockquote-enter.test.ts
 * @description 引用块 Enter 空行分段、裸前缀门控、引用分隔行投影与下方边界回归。
 *
 * 覆盖（Item 162 Lane 2 拍板口径）：
 * - 未投影裸 `-` / `+` / `*` / `1.` / `1)` / `>` / `#` / `##` 按 Enter 走正文分段（既有 `>123` 按引用显示）；
 * - 非空引用行（行末与行中拆行）插入「空引用分隔行 + 新引用段」；
 * - 空引用行再按 Enter 干净退出（吸收上方空分隔行）且立即 Backspace 原位还原；
 * - 引用新段空行上 Backspace 一次跨过空分隔行合并回上一段；
 * - 多行引用内空分隔行压 0.5 倍行高、进入 atomic range 且保留引用左边框行样式；
 * - `> 引用\n\n正文` 下方边界的 Enter 分段与重开文档确定性。
 */

import { history, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, type SelectionRange } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { createModeExtensions, editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  createMarkdownStructuredCommandExtensions,
  deleteMarkdownMarkupBackward,
} from "../../src/wysiwyg/editing/markdown-commands.ts";
import { handleBlockquoteEnter } from "../../src/wysiwyg/editing/blockquote-enter.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { codeBlockLineNumbersField } from "../../src/wysiwyg/projections/code-block-projection.ts";
import { lineBreakProjectionField } from "../../src/wysiwyg/projections/line-break-projection.ts";
import {
  containerExitParagraphField,
  proseSplitStateField,
} from "../../src/wysiwyg/editing/prose-split.ts";
import {
  containerContinuationMarkerField,
  containerExitRestoreField,
} from "../../src/wysiwyg/editing/container-exit.ts";
import {
  inspectParagraphSeparators,
  PARAGRAPH_SEPARATOR_CLASS,
  paragraphSeparatorField,
} from "../../src/wysiwyg/projections/paragraph-separator-projection.ts";
import { moveAtomVertically } from "../../src/wysiwyg/blocks/atom-selection.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";

function createState(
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
      proseSplitStateField,
      containerExitParagraphField,
      paragraphSeparatorField,
      containerExitRestoreField,
      containerContinuationMarkerField,
      wysiwygChangeProtection,
      createMarkdownStructuredCommandExtensions(),
    ],
  });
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

function runStructuredEnter(
  state: EditorState,
  composing = false,
): {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactionCount: number;
} {
  let nextState = state;
  let transactionCount = 0;
  const view = {
    get state() {
      return nextState;
    },
    composing,
    dispatch(transaction: Parameters<EditorState["update"]>[0] | { readonly state: EditorState }) {
      transactionCount += 1;
      nextState =
        transaction !== null &&
        typeof transaction === "object" &&
        "state" in transaction &&
        transaction.state instanceof EditorState
          ? transaction.state
          : nextState.update(transaction as Parameters<EditorState["update"]>[0]).state;
    },
    dom: { querySelector: () => null },
  } as unknown as EditorView;
  const handled = structuredEnterBinding(state)?.run?.(view) ?? false;
  return { handled, state: nextState, transactionCount };
}

function runBackspace(state: EditorState): {
  readonly handled: boolean;
  readonly state: EditorState;
  readonly transactionCount: number;
} {
  let nextState = state;
  let transactionCount = 0;
  const handled = deleteMarkdownMarkupBackward({
    state,
    dispatch(transaction) {
      transactionCount += 1;
      nextState = transaction.state;
    },
  });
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

/** 模拟不带几何的视图上按 ArrowUp：仅引用边界导航接管时返回 true 并更新选区。 */
function enterQuoteFromBlank(initial: EditorState): {
  readonly handled: boolean;
  readonly state: EditorState;
} {
  let current = initial;
  const view = {
    get state() {
      return current;
    },
    moveVertically(range: SelectionRange) {
      return range;
    },
    dispatch(transaction: { readonly state: EditorState }) {
      current = transaction.state;
    },
  } as unknown as EditorView;
  return { handled: moveAtomVertically(view, "backward"), state: current };
}

describe("裸前缀门控：未投影标记按 Enter 落到普通正文分段", () => {
  it.each(["-", "+", "*", "1.", "1)", ">", "#", "##"])(
    "%j 保留原字符且插入两次换行（不续写 > / 不删 marker）",
    (doc) => {
      const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
      expect(result).toMatchObject({ handled: true, transactionCount: 1 });
      expect(result.state.doc.toString()).toBe(`${doc}\n\n`);
      expect(result.state.selection.main.head).toBe(doc.length + 2);
    },
  );

  it("裸 > 不进入 handleBlockquoteEnter（既有 >123 已按键入口径投影为引用）", () => {
    for (const doc of [">"]) {
      const state = createState(doc, EditorSelection.cursor(doc.length));
      let dispatched = false;
      const view = {
        get state() {
          return state;
        },
        composing: false,
        dispatch() {
          dispatched = true;
        },
      } as unknown as EditorView;
      expect(handleBlockquoteEnter(view)).toBe(false);
      expect(dispatched).toBe(false);
    }
  });
});

describe("引用行 Enter 生成引用内空行分段（CommonMark 合规）", () => {
  it("顶层行末 Enter 生成空引用分隔行与新引用段，续输形成第二段", () => {
    const entered = runStructuredEnter(
      createState("> 引用", EditorSelection.cursor("> 引用".length)),
    );
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe("> 引用\n>\n> ");
    expect(entered.state.selection.main.head).toBe("> 引用\n>\n> ".length);

    const typed = typeAtCursor(entered.state, "第二段");
    expect(typed.doc.toString()).toBe("> 引用\n>\n> 第二段");
  });

  it("顶层行中拆行同样插入空引用分隔行", () => {
    const doc = "> 第一第二";
    const splitAt = doc.indexOf("第二");
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(splitAt)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> 第一\n>\n> 第二");
    expect(result.state.selection.main.head).toBe("> 第一\n>\n> ".length);
  });

  it("嵌套引用按完整前缀生成无尾随空格的空分隔行", () => {
    const doc = "> > 引用";
    const entered = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe("> > 引用\n> >\n> > ");
    expect(entered.state.selection.main.head).toBe("> > 引用\n> >\n> > ".length);
    expect(typeAtCursor(entered.state, "乙").doc.toString()).toBe("> > 引用\n> >\n> > 乙");
  });
});

describe("空引用行再按 Enter 退出且 Backspace 可还原", () => {
  it("顶层连续 Enter 干净退出（吸收空分隔行）并立即 Backspace 还原", () => {
    const first = runStructuredEnter(
      createState("> 引用", EditorSelection.cursor("> 引用".length)),
    );
    expect(first.state.doc.toString()).toBe("> 引用\n>\n> ");

    const second = runStructuredEnter(first.state);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe("> 引用\n\n");
    expect(second.state.doc.toString()).not.toContain("\n>\n");
    expect(second.state.selection.main.head).toBe(second.state.doc.length);

    const restored = runBackspace(second.state);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe("> 引用");
    expect(restored.state.selection.main.head).toBe("> 引用".length);
  });

  it("嵌套空引用行退一层只吸收空内层分隔行，不堆叠空引用行", () => {
    const first = runStructuredEnter(
      createState("> > 引用", EditorSelection.cursor("> > 引用".length)),
    );
    expect(first.state.doc.toString()).toBe("> > 引用\n> >\n> > ");

    const second = runStructuredEnter(first.state);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe("> > 引用\n>\n> ");
    expect(second.state.selection.main.head).toBe("> > 引用\n>\n> ".length);

    const third = runStructuredEnter(second.state);
    expect(third.state.doc.toString()).toBe("> > 引用\n\n");
    const restored = runBackspace(third.state);
    expect(restored.state.doc.toString()).toBe("> > 引用");
    expect(restored.state.selection.main.head).toBe("> > 引用".length);
  });
});

describe("引用新段空行上 Backspace 一次合并跨过空分隔行", () => {
  it("空新段行 `> |` 合并回上一段末尾", () => {
    const doc = "> 引用\n>\n> ";
    const result = runBackspace(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> 引用");
    expect(result.state.selection.main.head).toBe("> 引用".length);
  });

  it("已输入第二段时在内容起点 Backspace 合并为同段正文", () => {
    const doc = "> 引用\n>\n> 第二段";
    const contentStart = doc.indexOf("第二段");
    expect(doc[contentStart - 2]).toBe(">");
    expect(doc[contentStart - 1]).toBe(" ");
    const result = runBackspace(createState(doc, EditorSelection.cursor(contentStart)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> 引用第二段");
    expect(result.state.selection.main.head).toBe("> 引用".length);
  });

  it("嵌套引用空新段行同样合并回上一段末尾", () => {
    const doc = "> > 引用\n> >\n> > ";
    const result = runBackspace(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> > 引用");
    expect(result.state.selection.main.head).toBe("> > 引用".length);
  });

  it("正文内容中间 Backspace 不误合并", () => {
    const doc = "> 引用\n>\n> 第二段";
    const inside = doc.indexOf("二");
    const result = runBackspace(createState(doc, EditorSelection.cursor(inside)));
    expect(result.state.doc.toString()).toBe(doc);
  });
});

describe("多行引用内空分隔行的投影与视觉连续", () => {
  it("第 2 行 `>` 进入段落分隔投影：0.5x 行高 class、atomic range、引用左边框样式保留", () => {
    const doc = "> 第一段\n>\n> 第二段";
    const state = createState(doc, EditorSelection.cursor(0));
    const separatorLine = state.doc.line(2);
    expect(separatorLine.text).toBe(">");
    expect(inspectParagraphSeparators(state)).toEqual([separatorLine.from]);

    const separatorDecorations: { readonly from: number; readonly className: string }[] = [];
    state
      .field(paragraphSeparatorField)
      .decorations.between(0, state.doc.length, (from, _to, value) => {
        separatorDecorations.push({ from, className: String(value.spec.class ?? "") });
      });
    expect(separatorDecorations).toHaveLength(1);
    expect(separatorDecorations[0].from).toBe(separatorLine.from);
    expect(separatorDecorations[0].className).toContain(PARAGRAPH_SEPARATOR_CLASS);

    const atomicRanges: [number, number][] = [];
    state.field(paragraphSeparatorField).atomicRanges.between(0, state.doc.length, (from, to) => {
      atomicRanges.push([from, to]);
    });
    expect(atomicRanges).toEqual([[separatorLine.from - 1, separatorLine.to + 1]]);

    const layout: { readonly from: number; readonly role: string; readonly className: string }[] =
      [];
    state
      .field(wysiwygProjectionField)
      .layoutDecorations.between(0, state.doc.length, (from, _to, value) => {
        layout.push({
          from,
          role: String(value.spec.wysiwygRole ?? ""),
          className: String(value.spec.class ?? ""),
        });
      });
    const hiddenMarker = layout.find(
      (item) => item.role === "quote-marker-hidden" && item.from === separatorLine.from,
    );
    expect(hiddenMarker).toBeDefined();
    const quoteLine = layout.find(
      (item) => item.role === "quote-line" && item.from === separatorLine.from,
    );
    expect(quoteLine?.className).toContain("cm-md-block-line--quote");
  });

  it("刚由 Enter 生成的新段空 `> ` 行上方空分隔行同样压缩；重开文档结果确定", () => {
    const doc = "> 第一段\n>\n> ";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);

    // 重开同一文档（新 EditorState 无编辑历史）投影保持一致。
    const reopened = createState(doc, EditorSelection.cursor(doc.length));
    expect(inspectParagraphSeparators(reopened)).toEqual([reopened.doc.line(2).from]);
  });

  it("嵌套引用内空分隔行同样压缩", () => {
    const doc = "> > 第一段\n> >\n> > 第二段";
    const state = createState(doc, EditorSelection.cursor(0));
    expect(inspectParagraphSeparators(state)).toEqual([state.doc.line(2).from]);
  });
});

describe("`> 引用\\n\\n正文` 下方边界回归（重开文档 / 上下文失效后）", () => {
  it("空行上按 Enter 只多留一行，绝不被吸回引用", () => {
    const doc = "> 引用\n\n";
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> 引用\n\n\n");
    expect(result.state.doc.toString()).not.toContain("\n>");
    expect(result.state.selection.main.head).toBe(doc.length + 1);
  });

  it("正文行尾按 Enter 正常正文分段，绝不续写引用前缀", () => {
    const doc = "> 引用\n\n正文";
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> 引用\n\n正文\n\n");
    expect(result.state.selection.main.head).toBe(doc.length + 2);
  });

  it("旧文档不产生结构空行压缩（保持既有 prose-paragraph 口径）", () => {
    const state = createState("> 引用\n\n正文", EditorSelection.cursor(0));
    expect(inspectParagraphSeparators(state)).toEqual([]);
  });

  it("从正文向上（经空行）进入引用内容区而非隐藏的 `> ` 标记，且重开文档行为一致", () => {
    const doc = "> 引用\n\n正文";
    const blankLineFrom = doc.indexOf("\n\n") + 1;

    // 从正文按 ArrowUp：普通正文行由原生移动落到中间空行，不被引用边界误接管。
    const bodyState = createState(doc, EditorSelection.cursor(doc.length));
    let bodyCurrent = bodyState;
    const bodyView = {
      get state() {
        return bodyCurrent;
      },
      moveVertically(range: SelectionRange) {
        return range;
      },
      dispatch(transaction: { readonly state: EditorState }) {
        bodyCurrent = transaction.state;
      },
    } as unknown as EditorView;
    expect(moveAtomVertically(bodyView, "backward")).toBe(false);

    // 紧邻引用的空行（正文向上第一条可停靠行）再按 ArrowUp 才由引用边界接管。
    const fromBlank = enterQuoteFromBlank(createState(doc, EditorSelection.cursor(blankLineFrom)));
    expect(fromBlank.handled).toBe(true);
    const head = fromBlank.state.selection.main.head;
    const quoteLine = fromBlank.state.doc.line(1);
    expect(head).toBeGreaterThanOrEqual(quoteLine.from + 2);
    expect(head).toBeLessThanOrEqual(quoteLine.to);

    // 重开同一文档（无编辑历史）从空行进入引用得到相同落点。
    const reopened = enterQuoteFromBlank(createState(doc, EditorSelection.cursor(blankLineFrom)));
    expect(reopened.handled).toBe(true);
    expect(reopened.state.selection.main.head).toBe(head);

    // 从引用内容区按 ArrowDown 不被原子选中/错误接管，交由原生移到下方空行与正文。
    let downState = createState(doc, EditorSelection.cursor(quoteLine.from + 2));
    const downView = {
      get state() {
        return downState;
      },
      moveVertically(range: SelectionRange) {
        return range;
      },
      dispatch(transaction: { readonly state: EditorState }) {
        downState = transaction.state;
      },
    } as unknown as EditorView;
    expect(moveAtomVertically(downView, "forward")).toBe(false);
    expect(downState.selection.main.head).toBe(quoteLine.from + 2);
  });
});

function layoutRoles(state: EditorState): {
  readonly from: number;
  readonly to: number;
  readonly role: string;
  readonly className: string;
}[] {
  const roles: { from: number; to: number; role: string; className: string }[] = [];
  state
    .field(wysiwygProjectionField)
    .layoutDecorations.between(0, state.doc.length, (from, to, value) => {
      roles.push({
        from,
        to,
        role: String(value.spec.wysiwygRole ?? ""),
        className: String(value.spec.class ?? ""),
      });
    });
  return roles;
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

describe("引用 lazy continuation（省略 marker）：解析归属投影与同一分段规划", () => {
  it.each([
    ["顶层 lazy", "> alpha\nbeta", 1],
    ["顶层显式续行", "> alpha\n> beta", 2],
    ["嵌套 lazy", "> > alpha\nbeta", 2],
    ["嵌套部分省略 marker", "> > alpha\n> beta", 3],
    ["旧文档无空格引用 lazy", ">123\nbeta", 1],
    ["旧文档缩进无空格引用 lazy", "  >123\nbeta", 1],
  ])("%s 的续行投影同一引用边线且不改写原始字节", (_name, doc, hiddenMarkers) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const roles = layoutRoles(state);
    const continuationLine = state.doc.line(2);
    expect(
      roles.some(
        (item) =>
          item.from === continuationLine.from &&
          item.role === "quote-line" &&
          item.className.split(/\s+/u).includes("cm-md-block-line--quote"),
      ),
    ).toBe(true);
    expect(roles.filter((item) => item.role === "quote-marker-hidden")).toHaveLength(hiddenMarkers);
    expect(state.doc.toString()).toBe(doc);
  });

  it.each([
    ["顶层 lazy", "> alpha\nbeta", "> alpha\nbeta\n>\n> "],
    ["顶层显式续行", "> alpha\n> beta", "> alpha\n> beta\n>\n> "],
    ["嵌套 lazy", "> > alpha\nbeta", "> > alpha\nbeta\n> >\n> > "],
    ["嵌套显式续行", "> > alpha\n> > beta", "> > alpha\n> > beta\n> >\n> > "],
    ["嵌套部分省略 marker 按解析深度", "> > alpha\n> beta", "> > alpha\n> beta\n> >\n> > "],
    ["旧文档无空格引用", ">123\nbeta", ">123\nbeta\n>\n>"],
    ["旧文档缩进无空格引用", "  >123\nbeta", "  >123\nbeta\n  >\n  >"],
  ])("%s 行末真实 Enter 生成空引用分隔行与新段前缀，续输落新段", (_name, doc, expected) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const entered = runStructuredEnter(state);
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe(expected);
    expect(entered.state.selection.main.head).toBe(expected.length);

    const typed = typeAtCursor(entered.state, "third");
    expect(typed.doc.toString()).toBe(`${expected}third`);
    expect(typed.selection.main.head).toBe(expected.length + "third".length);
  });

  it.each([
    ["lazy 行中", "> alpha\nbetaGamma", "> alpha\nbeta\n>\n> Gamma"],
    ["显式续行行中", "> alpha\n> betaGamma", "> alpha\n> beta\n>\n> Gamma"],
    ["嵌套 lazy 行中", "> > alpha\nbetaGamma", "> > alpha\nbeta\n> >\n> > Gamma"],
  ])("%s Enter 在真实光标处拆段并保留前后正文", (_name, doc, expected) => {
    const splitAt = doc.indexOf("Gamma");
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(splitAt)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.indexOf("Gamma"));
  });

  it("lazy 续行行首 Enter 复用原换行不额外制造空行", () => {
    const doc = "> alpha\nbetaGamma";
    const result = runStructuredEnter(
      createState(doc, EditorSelection.cursor(doc.indexOf("beta"))),
    );
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> alpha\n>\n> betaGamma");
    expect(result.state.selection.main.head).toBe("> alpha\n>\n> ".length);
  });

  it("显式续行选区被 Enter 替换为同一引用分段，不残留选中文本", () => {
    const doc = "> alpha\nbetaGammaDelta";
    const from = doc.indexOf("Gamma");
    const result = runStructuredEnter(
      createState(doc, EditorSelection.range(from, from + "Gamma".length)),
    );
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> alpha\nbeta\n>\n> Delta");
    expect(result.state.selection.main.head).toBe(result.state.doc.toString().indexOf("Delta"));
  });

  it.each([
    ["> alpha\nbeta", "> alpha\nbeta\n>\n> ", "> alpha\nbeta\n\n"],
    ["> alpha\n> beta", "> alpha\n> beta\n>\n> ", "> alpha\n> beta\n\n"],
  ])("分段后在新段空行再按 Enter 干净退出引用，立即 Backspace 回到原文", (doc, split, exited) => {
    const first = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(first.state.doc.toString()).toBe(split);
    const second = runStructuredEnter(first.state);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe(exited);
    expect(second.state.selection.main.head).toBe(exited.length);

    const restored = runBackspace(second.state);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe(doc);
    expect(restored.state.selection.main.head).toBe(doc.length);
  });

  it("嵌套 lazy 分段后逐层退出（先退一层再回正文），立即 Backspace 回到原文", () => {
    const doc = "> > alpha\nbeta";
    const first = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(first.state.doc.toString()).toBe("> > alpha\nbeta\n> >\n> > ");
    const second = runStructuredEnter(first.state);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe("> > alpha\nbeta\n>\n> ");
    const third = runStructuredEnter(second.state);
    expect(third).toMatchObject({ handled: true, transactionCount: 1 });
    expect(third.state.doc.toString()).toBe("> > alpha\nbeta\n\n");
    expect(third.state.selection.main.head).toBe("> > alpha\nbeta\n\n".length);

    const restored = runBackspace(third.state);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe(doc);
    expect(restored.state.selection.main.head).toBe(doc.length);
  });

  it.each([
    ["> alpha\nbeta\n>\n> ", "> alpha\nbeta"],
    ["> alpha\n> beta\n>\n> ", "> alpha\n> beta"],
    ["> > alpha\nbeta\n> >\n> > ", "> > alpha\nbeta"],
    ["> > alpha\n> > beta\n> >\n> > ", "> > alpha\n> > beta"],
    [">123\nbeta\n>\n>", ">123\nbeta"],
  ])("新段空行 Backspace 一次合并回上一段 lazy/explicit 续行末尾：%j", (doc, expected) => {
    const result = runBackspace(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.length);
  });

  it("已输入第二段时在内容起点 Backspace 同样合并回 lazy 续行末尾", () => {
    const doc = "> alpha\nbeta\n>\n> third";
    const contentStart = doc.indexOf("third");
    const result = runBackspace(createState(doc, EditorSelection.cursor(contentStart)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> alpha\nbetathird");
    expect(result.state.selection.main.head).toBe("> alpha\nbeta".length);
  });

  it("单事务撤销精确恢复 lazy/显式/嵌套原文与原光标", () => {
    for (const doc of [
      "> alpha\nbeta",
      "> alpha\n> beta",
      "> > alpha\nbeta",
      "> > alpha\n> > beta",
    ]) {
      const original = createState(doc, EditorSelection.cursor(doc.length));
      const entered = runStructuredEnter(original);
      expect(entered.handled).toBe(true);
      const undone = runUndo(entered.state);
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(doc.length);
    }
  });

  it("分段后的引用分隔行立即进入压缩投影与 atomic range，重开文档一致", () => {
    for (const doc of ["> alpha\nbeta", "> alpha\n> beta", "> > alpha\nbeta"]) {
      const entered = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
      const separatorFrom = entered.state.doc.line(3).from;
      expect(inspectParagraphSeparators(entered.state)).toEqual([separatorFrom]);

      const reopened = createState(entered.state.doc.toString(), EditorSelection.cursor(0));
      expect(inspectParagraphSeparators(reopened)).toEqual([reopened.doc.line(3).from]);
    }
  });

  it("源码模式下 lazy continuation 不投影、不接管 Enter", () => {
    const doc = "> alpha\nbeta";
    const source = createState(doc, EditorSelection.cursor(doc.length)).update({
      effects: setEditorModeEffect.of("source"),
    }).state;
    expect(layoutRoles(source).filter((item) => item.role === "quote-line")).toEqual([]);
    const result = runStructuredEnter(source);
    expect(result).toMatchObject({ handled: false, transactionCount: 0 });
    expect(result.state.doc.toString()).toBe(doc);
  });

  it("IME 组合中与 composition guard 内都不接管 lazy continuation Enter", () => {
    const doc = "> alpha\nbeta";
    const composing = runStructuredEnter(
      createState(doc, EditorSelection.cursor(doc.length)),
      true,
    );
    expect(composing).toMatchObject({ handled: false, transactionCount: 0 });
    expect(composing.state.doc.toString()).toBe(doc);

    const guarded = createState(doc, EditorSelection.cursor(doc.length)).update({
      effects: startWysiwygCompositionGuardEffect.of([{ from: 0, to: doc.length }]),
    }).state;
    const guardedResult = runStructuredEnter(guarded);
    expect(guardedResult).toMatchObject({ handled: false, transactionCount: 0 });
    expect(guardedResult.state.doc.toString()).toBe(doc);
  });

  it.each([
    ["> 1. item", "> 1. item\n> 2. "],
    ["> 1) item", "> 1) item\n> 2) "],
    ["> - [ ] task", "> - [ ] task\n> - [ ] "],
    ["> - item\n>   continuation", "> - item\n>   continuation\n> - "],
    ["> 1. item\ncontinuation", "> 1. item\ncontinuation\n> 2. "],
    ["> - [ ] task\ncontinuation", "> - [ ] task\ncontinuation\n> - [ ] "],
  ])("引用内嵌有序/任务列表以更内层结构为准：%j", (doc, expected) => {
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.length);
  });
});

describe("列表项内嵌引用：按最内层编辑容器与完整容器链规划引用分段", () => {
  it.each([
    ["- > alpha\nbeta", 2, 1],
    ["1. > alpha\nbeta", 2, 1],
    ["- > alpha\n  > beta", 2, 2],
  ])(
    "%j 的列表内引用/续行共享引用边线且不改写原始字节",
    (doc, quoteLineCount, hiddenMarkerCount) => {
      const state = createState(doc, EditorSelection.cursor(doc.length));
      const roles = layoutRoles(state);
      expect(roles.filter((item) => item.role === "quote-line")).toHaveLength(quoteLineCount);
      expect(roles.filter((item) => item.role === "quote-marker-hidden")).toHaveLength(
        hiddenMarkerCount,
      );
      expect(state.doc.toString()).toBe(doc);
    },
  );

  it.each([
    ["无序列表首行", "- > alpha", "- > alpha\n  >\n  > "],
    ["列表显式续行", "- > alpha\n  > beta", "- > alpha\n  > beta\n  >\n  > "],
    ["有序列表 1.", "1. > alpha", "1. > alpha\n   >\n   > "],
    ["有序列表 10.", "10. > alpha", "10. > alpha\n    >\n    > "],
    ["有序列表 100.", "100. > alpha", "100. > alpha\n     >\n     > "],
    ["有序列表 1)", "1) > alpha", "1) > alpha\n   >\n   > "],
    ["有序列表 lazy 续行", "1. > alpha\n   beta", "1. > alpha\n   beta\n   >\n   > "],
    ["嵌套列表内引用", "- parent\n  - > alpha", "- parent\n  - > alpha\n    >\n    > "],
    [
      "嵌套有序列表内引用",
      "1. parent\n   1. > alpha",
      "1. parent\n   1. > alpha\n      >\n      > ",
    ],
    ["引用内列表内引用", "> - > alpha", "> - > alpha\n>   >\n>   > "],
    ["列表内双层引用", "- > > alpha", "- > > alpha\n  > >\n  > > "],
    ["lazy 无列表缩进", "- > alpha\nbeta", "- > alpha\nbeta\n  >\n  > "],
    ["lazy 有列表缩进", "- > alpha\n  beta", "- > alpha\n  beta\n  >\n  > "],
  ])(
    "%s：行末真实 Enter 生成列表正文缩进下的空引用标记与新段，续输形成第二段",
    (_name, doc, expected) => {
      const entered = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
      expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
      expect(entered.state.doc.toString()).toBe(expected);
      expect(entered.state.selection.main.head).toBe(expected.length);

      const typed = typeAtCursor(entered.state, "third");
      expect(typed.doc.toString()).toBe(`${expected}third`);
      expect(typed.selection.main.head).toBe(expected.length + "third".length);
    },
  );

  it.each([
    ["无序列表行中", "- > alphaBeta", "Beta", "- > alpha\n  >\n  > Beta"],
    ["有序列表行中", "1. > alphaBeta", "Beta", "1. > alpha\n   >\n   > Beta"],
    ["lazy 续行行中", "- > alpha\nbetaGamma", "Gamma", "- > alpha\nbeta\n  >\n  > Gamma"],
    [
      "列表显式续行行中",
      "- > alpha\n  > betaGamma",
      "Gamma",
      "- > alpha\n  > beta\n  >\n  > Gamma",
    ],
  ])("%s Enter 在真实光标处拆段并保留前后正文", (_name, doc, anchor, expected) => {
    const result = runStructuredEnter(
      createState(doc, EditorSelection.cursor(doc.indexOf(anchor))),
    );
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.indexOf(anchor));
  });

  it("选区替换为列表正文缩进下的引用分段并落新段行首", () => {
    const doc = "- > alphaBetaDelta";
    const from = doc.indexOf("Beta");
    const entered = runStructuredEnter(
      createState(doc, EditorSelection.range(from, from + "Beta".length)),
    );
    expect(entered).toMatchObject({ handled: true, transactionCount: 1 });
    expect(entered.state.doc.toString()).toBe("- > alpha\n  >\n  > Delta");
    expect(entered.state.selection.main.head).toBe("- > alpha\n  >\n  > ".length);

    const orderedDoc = "1. > alphaBetaDelta";
    const orderedFrom = orderedDoc.indexOf("Beta");
    const ordered = runStructuredEnter(
      createState(orderedDoc, EditorSelection.range(orderedFrom, orderedFrom + "Beta".length)),
    );
    expect(ordered.state.doc.toString()).toBe("1. > alpha\n   >\n   > Delta");
  });

  it("lazy 续行行首 Enter 复用原换行并仍落在列表正文缩进引用前缀内", () => {
    const doc = "- > alpha\nbetaGamma";
    const result = runStructuredEnter(
      createState(doc, EditorSelection.cursor(doc.indexOf("beta"))),
    );
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("- > alpha\n  >\n  > betaGamma");
    expect(result.state.selection.main.head).toBe("- > alpha\n  >\n  > ".length);
  });

  it("单事务撤销精确恢复列表项内引用原文与光标/选区", () => {
    for (const doc of [
      "- > alpha",
      "1. > alpha",
      "- > alpha\n  > beta",
      "- > alpha\nbeta",
      "- > > alpha",
      "- parent\n  - > alpha",
      "> - > alpha",
    ]) {
      const original = createState(doc, EditorSelection.cursor(doc.length));
      const entered = runStructuredEnter(original);
      expect(entered.handled).toBe(true);
      const undone = runUndo(entered.state);
      expect(undone.doc.toString()).toBe(doc);
      expect(undone.selection.main.head).toBe(doc.length);
    }

    const selectionDoc = "- > alphaBetaDelta";
    const from = selectionDoc.indexOf("Beta");
    const selection = EditorSelection.range(from, from + "Beta".length);
    const entered = runStructuredEnter(createState(selectionDoc, selection));
    const undone = runUndo(entered.state);
    expect(undone.doc.toString()).toBe(selectionDoc);
    expect(undone.selection.main.from).toBe(from);
    expect(undone.selection.main.to).toBe(from + "Beta".length);
  });

  it.each([
    ["- > alpha\n  >\n  > ", "- > alpha"],
    ["1. > alpha\n   >\n   > ", "1. > alpha"],
    ["10. > alpha\n    >\n    > ", "10. > alpha"],
    ["- parent\n  - > alpha\n    >\n    > ", "- parent\n  - > alpha"],
    ["> - > alpha\n>   >\n>   > ", "> - > alpha"],
    ["- > > alpha\n  > >\n  > > ", "- > > alpha"],
    ["- > alpha\n  > beta\n  >\n  > ", "- > alpha\n  > beta"],
    ["- > alpha\nbeta\n  >\n  > ", "- > alpha\nbeta"],
  ])("新段空行 Backspace 一次合并回上一段列表内引用末尾：%j", (doc, expected) => {
    const result = runBackspace(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.length);
  });

  it("已输入第二段时在内容起点 Backspace 合并回列表内引用上一段末尾", () => {
    for (const [doc, expected] of [
      ["- > alpha\n  >\n  > third", "- > alphathird"],
      ["1. > alpha\n   >\n   > third", "1. > alphathird"],
      ["- > alpha\nbeta\n  >\n  > third", "- > alpha\nbetathird"],
    ] as const) {
      const contentStart = doc.indexOf("third");
      const result = runBackspace(createState(doc, EditorSelection.cursor(contentStart)));
      expect(result).toMatchObject({ handled: true, transactionCount: 1 });
      expect(result.state.doc.toString()).toBe(expected);
      expect(result.state.selection.main.head).toBe(expected.length - "third".length);
    }
  });

  it.each([
    ["- > alpha", "- > alpha\n  >\n  > ", "- > alpha\n\n"],
    ["1. > alpha", "1. > alpha\n   >\n   > ", "1. > alpha\n\n"],
    ["- parent\n  - > alpha", "- parent\n  - > alpha\n    >\n    > ", "- parent\n  - > alpha\n\n"],
  ])("列表内引用空段再按 Enter 干净退出，立即 Backspace 回到原文：%j", (doc, split, exited) => {
    const first = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(first.state.doc.toString()).toBe(split);
    const second = runStructuredEnter(first.state);
    expect(second).toMatchObject({ handled: true, transactionCount: 1 });
    expect(second.state.doc.toString()).toBe(exited);
    expect(second.state.selection.main.head).toBe(exited.length);

    const restored = runBackspace(second.state);
    expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
    expect(restored.state.doc.toString()).toBe(doc);
    expect(restored.state.selection.main.head).toBe(doc.length);
  });

  it("嵌套/外层引用列表内引用逐层退出并可由最后一次 Backspace 还原原文", () => {
    for (const [doc, firstDoc, secondDoc, exited] of [
      ["- > > alpha", "- > > alpha\n  > >\n  > > ", "- > > alpha\n  >\n  > ", "- > > alpha\n\n"],
      ["> - > alpha", "> - > alpha\n>   >\n>   > ", "> - > alpha\n>\n>   ", "> - > alpha\n\n"],
    ] as const) {
      const first = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
      expect(first.state.doc.toString()).toBe(firstDoc);
      const second = runStructuredEnter(first.state);
      expect(second.state.doc.toString()).toBe(secondDoc);
      const third = runStructuredEnter(second.state);
      expect(third.state.doc.toString()).toBe(exited);
      expect(third.state.selection.main.head).toBe(exited.length);

      const restored = runBackspace(third.state);
      expect(restored).toMatchObject({ handled: true, transactionCount: 1 });
      expect(restored.state.doc.toString()).toBe(doc);
      expect(restored.state.selection.main.head).toBe(doc.length);
    }
  });

  it("列表内引用分段后的分隔行进入压缩投影，重开文档一致", () => {
    for (const doc of [
      "- > alpha",
      "1. > alpha",
      "- > alpha\nbeta",
      "- > > alpha",
      "- parent\n  - > alpha",
      "> - > alpha",
    ]) {
      const original = createState(doc, EditorSelection.cursor(doc.length));
      const entered = runStructuredEnter(original);
      const separatorFrom = entered.state.doc.line(original.doc.lines + 1).from;
      expect(inspectParagraphSeparators(entered.state)).toContain(separatorFrom);

      const reopened = createState(entered.state.doc.toString(), EditorSelection.cursor(0));
      expect(inspectParagraphSeparators(reopened)).toContain(
        reopened.doc.line(original.doc.lines + 1).from,
      );
    }
  });

  it("源码模式 / IME / composition guard 不接管列表内引用 Enter也不改写源码", () => {
    for (const doc of ["- > alpha", "1. > alpha", "- > alpha\nbeta"]) {
      const source = createState(doc, EditorSelection.cursor(doc.length)).update({
        effects: setEditorModeEffect.of("source"),
      }).state;
      expect(runStructuredEnter(source)).toMatchObject({ handled: false, transactionCount: 0 });
      expect(source.doc.toString()).toBe(doc);

      const composing = runStructuredEnter(
        createState(doc, EditorSelection.cursor(doc.length)),
        true,
      );
      expect(composing).toMatchObject({ handled: false, transactionCount: 0 });
      expect(composing.state.doc.toString()).toBe(doc);

      const guarded = createState(doc, EditorSelection.cursor(doc.length)).update({
        effects: startWysiwygCompositionGuardEffect.of([{ from: 0, to: doc.length }]),
      }).state;
      const guardedResult = runStructuredEnter(guarded);
      expect(guardedResult).toMatchObject({ handled: false, transactionCount: 0 });
      expect(guardedResult.state.doc.toString()).toBe(doc);
    }
  });

  it.each([
    ["> - alpha", "> - alpha\n> - "],
    ["> 1. item", "> 1. item\n> 2. "],
    ["> - [ ] task", "> - [ ] task\n> - [ ] "],
    ["> - parent\n>   - child", "> - parent\n>   - child\n>   - "],
    ["- spring\n  - alpha", "- spring\n  - alpha\n  - "],
  ])("最内层为列表时保留列表继续路径：%j", (doc, expected) => {
    const result = runStructuredEnter(createState(doc, EditorSelection.cursor(doc.length)));
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe(expected);
    expect(result.state.selection.main.head).toBe(expected.length);
  });
});
