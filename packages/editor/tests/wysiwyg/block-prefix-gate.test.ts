/**
 * @file block-prefix-gate.test.ts
 * @description 块级前缀空白门控（列表 / 引用 / ATX 标题）、分割线离开行后再渲染、
 * 以及已渲染容器标记的 Backspace 兜底回归。
 *
 * 口径来源（属主已拍板）：
 * 1. 裸 `-` / `+` / `*` / `1.` / `1)` / `>` / `#` / `##` 只是普通可编辑文本，
 *    不投影、不进 atomic / protected range，Backspace 走原生删除；
 * 2. 敲出空格/Tab 后立即投影，且在标记后按 Backspace 绝不被变更保护拒绝卡死；
 * 2b. 既有文档/粘贴的 `>123` 等有效无空格引用按 CommonMark 投影（不改写源码）；
 * 3. 多行引用中间的纯空 `>` 分隔行仍照常隐藏；
 * 4. `---` / `***` / `___` 光标留在该行时显示源码，离开该行后立即渲染 `<hr>`，
 *    整块原子选中时仍渲染选中态 `<hr>`。
 */

import { deleteCharBackward, history } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  EditorSelection,
  EditorState,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import type { Command, EditorView, WidgetType } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { editorModeField } from "../../src/mode.ts";
import { deleteMarkdownMarkupBackward } from "../../src/wysiwyg/editing/markdown-commands.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  configureWysiwygProjectionFeatures,
  inspectWysiwygProjection,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { selectWysiwygAtomEffect } from "../../src/wysiwyg/state/types.ts";
import { ThematicBreakWidget } from "../../src/wysiwyg/widgets/thematic-break-widget.ts";

interface DecorationSummary {
  readonly from: number;
  readonly to: number;
  readonly role: string;
  readonly widget: WidgetType | null;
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
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures([
        "blocks",
        "headings",
        "thematic-breaks",
        "links",
        "images",
      ]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
    ],
  });
}

function collectDecorations(state: EditorState, kind: "layout" | "atomic"): DecorationSummary[] {
  const projection = state.field(wysiwygProjectionField);
  const decorations = kind === "layout" ? projection.layoutDecorations : projection.atomicRanges;
  const summaries: DecorationSummary[] = [];
  decorations.between(0, state.doc.length, (from, to, value) => {
    summaries.push({
      from,
      to,
      role: String(value.spec.wysiwygRole ?? ""),
      widget: (value.spec.widget as WidgetType | undefined) ?? null,
    });
  });
  return summaries;
}

function runCommand(
  state: EditorState,
  command: StateCommand,
): { readonly handled: boolean; readonly state: EditorState; readonly transactionCount: number } {
  let nextState = state;
  let transactionCount = 0;
  const handled = command({
    state,
    dispatch(transaction) {
      transactionCount += 1;
      nextState = transaction.state;
    },
  });
  return { handled, state: nextState, transactionCount };
}

/** 原生键位命令（如 `deleteCharBackward`）需要 EditorView 外壳，这里只提供必要面。 */
function runViewCommand(
  state: EditorState,
  command: Command,
): { readonly handled: boolean; readonly state: EditorState } {
  let nextState = state;
  const view = {
    get state() {
      return nextState;
    },
    dispatch(transaction: ReturnType<EditorState["update"]>) {
      nextState = transaction.state;
    },
  } as unknown as EditorView;
  const handled = command(view);
  return { handled, state: nextState };
}

function typeAtCursor(state: EditorState, text: string): EditorState {
  const head = state.selection.main.head;
  return state.update({
    changes: { from: head, insert: text },
    selection: EditorSelection.cursor(head + text.length),
    userEvent: "input.type",
  }).state;
}

const BARE_MARKERS: readonly {
  readonly doc: string;
  readonly kind: string;
}[] = [
  { doc: "-", kind: "list-item-unordered" },
  { doc: "+", kind: "list-item-unordered" },
  { doc: "*", kind: "list-item-unordered" },
  { doc: "1.", kind: "list-item-ordered" },
  { doc: "1)", kind: "list-item-ordered" },
  { doc: ">", kind: "quote" },
];

const SPACED_MARKERS: readonly {
  readonly doc: string;
  readonly expected: string;
  readonly roles: readonly string[];
}[] = [
  {
    doc: "-",
    expected: "- ",
    roles: ["list-item-unordered-marker-hidden", "list-item-unordered-line"],
  },
  {
    doc: "+",
    expected: "+ ",
    roles: ["list-item-unordered-marker-hidden", "list-item-unordered-line"],
  },
  {
    doc: "*",
    expected: "* ",
    roles: ["list-item-unordered-marker-hidden", "list-item-unordered-line"],
  },
  {
    doc: "1.",
    expected: "1. ",
    roles: ["list-item-ordered-marker-hidden", "list-item-ordered-line"],
  },
  {
    doc: "1)",
    expected: "1) ",
    roles: ["list-item-ordered-marker-hidden", "list-item-ordered-line"],
  },
  { doc: ">", expected: "> ", roles: ["quote-marker-hidden", "quote-line"] },
];

describe("块级前缀空白门控：裸标记保持普通文本", () => {
  it.each(BARE_MARKERS)(
    "does not project a bare $doc marker into visuals, atomic or protected ranges",
    ({ doc, kind }) => {
      const state = createState(doc, EditorSelection.cursor(doc.length));
      const record = state.field(markdownRangeIndexField).byKind(kind as never)[0];

      // 记录仍存在（CommonMark 确实解析成空容器），但投影层必须完全让路。
      expect(record).toBeDefined();
      expect(collectDecorations(state, "layout")).toEqual([]);
      expect(collectDecorations(state, "atomic")).toEqual([]);
      expect(inspectWysiwygProjection(state)).toMatchObject({
        atomicRangeCount: 0,
        protectedRanges: [],
      });
    },
  );

  it.each(BARE_MARKERS)("deletes a bare $doc marker with Backspace and never sticks", ({ doc }) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    // 裸标记不进 protectedRanges ⇒ 结构化命令让路或直接删掉都行，关键是不能卡死。
    const structural = runCommand(state, deleteMarkdownMarkupBackward);
    const after = structural.handled
      ? structural.state
      : runViewCommand(state, deleteCharBackward).state;
    expect(after.doc.toString()).toBe("");
  });

  it("projects existing `>123` as a quote while preserving source bytes", () => {
    const doc = ">123";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const layout = collectDecorations(state, "layout");
    expect(layout).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 0, to: 1, role: "quote-marker-hidden" }),
        expect.objectContaining({ from: 0, to: 0, role: "quote-line" }),
      ]),
    );
    expect(inspectWysiwygProjection(state).protectedRanges).toEqual([
      expect.objectContaining({ from: 0, to: 1 }),
    ]);
    // 投影只读：保存/重开字节与原文一致。
    expect(state.doc.toString()).toBe(doc);
  });

  it.each(["#", "##"])("does not apply heading visuals to a bare %s", (doc) => {
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const record = state.field(markdownRangeIndexField).byKind("heading-atx")[0];
    expect(record).toBeDefined();
    expect(collectDecorations(state, "layout")).toEqual([]);
    expect(inspectWysiwygProjection(state).protectedRanges).toEqual([]);

    expect(runViewCommand(state, deleteCharBackward).state.doc.toString()).toBe(doc.slice(0, -1));
  });

  it("does not flash a list when typing `-` then `123`", () => {
    let state = createState("", EditorSelection.cursor(0));
    state = typeAtCursor(state, "-");
    expect(collectDecorations(state, "layout")).toEqual([]);
    state = typeAtCursor(state, "123");
    expect(state.doc.toString()).toBe("-123");
    expect(collectDecorations(state, "layout")).toEqual([]);
  });
});

describe("块级前缀空白门控：敲出空格后立即投影", () => {
  it.each(SPACED_MARKERS)(
    "projects $doc as soon as a space is typed (=> $expected)",
    ({ doc, expected, roles: expectedRoles }) => {
      let state = createState(doc, EditorSelection.cursor(doc.length));
      state = typeAtCursor(state, " ");
      expect(state.doc.toString()).toBe(expected);

      const roles = collectDecorations(state, "layout").map((item) => item.role);
      for (const role of expectedRoles) {
        expect(roles).toContain(role);
      }
      // 视觉 / 原子 / 受保护三者一致：有投影就必须有对应的受保护标记范围。
      expect(inspectWysiwygProjection(state).protectedRanges.length).toBeGreaterThan(0);
    },
  );

  it("projects `# ` as an ATX heading only after the space", () => {
    let state = createState("#", EditorSelection.cursor(1));
    expect(collectDecorations(state, "layout")).toEqual([]);
    state = typeAtCursor(state, " ");
    const roles = collectDecorations(state, "layout").map((item) => item.role);
    expect(roles).toContain("heading-line");
    // 光标就在标题行内 ⇒ 前缀按活动态显形（不是隐藏），与既有 heading 显隐口径一致。
    expect(roles).toContain("heading-prefix-visible");
  });
});

describe("已渲染容器标记的 Backspace 兜底", () => {
  it.each([
    ["-\t", 2, ""],
    ["1.\t", 3, ""],
    ["1)\t", 3, ""],
    [">\t", 2, ""],
    ["- ", 2, ""],
    ["1. ", 3, ""],
    ["> ", 2, ""],
  ] as const)(
    "deletes the projected marker of %j in one authorized transaction",
    (doc, caret, expected) => {
      const state = createState(doc, EditorSelection.cursor(caret));
      expect(inspectWysiwygProjection(state).protectedRanges.length).toBeGreaterThan(0);

      const result = runCommand(state, deleteMarkdownMarkupBackward);
      expect(result).toMatchObject({ handled: true, transactionCount: 1 });
      expect(result.state.doc.toString()).toBe(expected);
    },
  );

  it("deletes a rendered empty quote line at the end of a multi-line quote", () => {
    const doc = "> a\n>";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    // 多行引用里的纯空 `>` 分隔行仍然被隐藏（唯一例外口径）。
    expect(
      collectDecorations(state, "layout").filter((item) => item.role === "quote-marker-hidden"),
    ).toHaveLength(2);

    const result = runCommand(state, deleteMarkdownMarkupBackward);
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("> a\n");
  });

  it("keeps the upstream continuation-indent behaviour for the second spaced list item", () => {
    // 属主口径 A：空格分隔的多列表第 2 项仍优先交官方命令（退为续行缩进），
    // 兜底只补齐 Tab 分隔与官方返回 false 的场景。
    const doc = "- parent\n- ";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const result = runCommand(state, deleteMarkdownMarkupBackward);
    expect(result).toMatchObject({ handled: true, transactionCount: 1 });
    expect(result.state.doc.toString()).toBe("- parent\n  ");
  });

  it("leaves plain continuation text untouched so native Backspace still works", () => {
    const doc = "> a\n> b";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    expect(runCommand(state, deleteMarkdownMarkupBackward)).toMatchObject({
      handled: false,
      transactionCount: 0,
    });
    expect(runViewCommand(state, deleteCharBackward).state.doc.toString()).toBe("> a\n> ");
  });
});

describe("多行引用中的空分隔行", () => {
  it("hides every marker including the bare `>` separator line", () => {
    const doc = "> a\n>\n> b";
    const state = createState(doc, EditorSelection.cursor(doc.length));
    const hidden = collectDecorations(state, "layout").filter(
      (item) => item.role === "quote-marker-hidden",
    );
    expect(hidden).toHaveLength(3);
    expect(inspectWysiwygProjection(state).protectedRanges).toHaveLength(3);
  });

  it("keeps a single-line bare `>` visible while the multi-line case stays hidden", () => {
    const single = createState(">", EditorSelection.cursor(1));
    expect(collectDecorations(single, "layout")).toEqual([]);
  });
});

describe("分割线：光标离开该行后再渲染", () => {
  it.each(["---", "***", "___"])(
    "shows editable source for %s while the caret stays on that line",
    (marker) => {
      const doc = `Before\n\n${marker}\n\nAfter\n`;
      const caret = doc.indexOf(marker) + marker.length;
      const state = createState(doc, EditorSelection.cursor(caret));

      expect(collectDecorations(state, "layout")).toEqual([]);
      expect(collectDecorations(state, "atomic")).toEqual([]);
      expect(inspectWysiwygProjection(state)).toMatchObject({ atomicRangeCount: 0 });

      // 源码态可以直接退格继续改写（`---` -> `--`）。
      const backspaced = runViewCommand(state, deleteCharBackward);
      expect(backspaced.handled).toBe(true);
      expect(backspaced.state.doc.toString()).toBe(`Before\n\n${marker.slice(0, -1)}\n\nAfter\n`);
    },
  );

  it.each(["---", "***", "___"])(
    "renders %s as an <hr> widget once the caret leaves the line",
    (marker) => {
      const doc = `Before\n\n${marker}\n\nAfter\n`;
      const inside = doc.indexOf(marker) + 1;
      let state = createState(doc, EditorSelection.cursor(inside));
      expect(collectDecorations(state, "layout")).toEqual([]);

      state = state.update({ selection: EditorSelection.cursor(2) }).state;
      const widgets = collectDecorations(state, "layout").filter(
        (item) => item.role === "thematic-break-widget",
      );
      expect(widgets).toHaveLength(1);
      expect(widgets[0].widget).toBeInstanceOf(ThematicBreakWidget);
      expect(collectDecorations(state, "atomic").map((item) => item.role)).toEqual([
        "thematic-break-atomic",
      ]);

      // 回到该行立刻展开成源码，不允许滞后。
      state = state.update({ selection: EditorSelection.cursor(inside) }).state;
      expect(collectDecorations(state, "layout")).toEqual([]);
      expect(inspectWysiwygProjection(state).atomicRangeCount).toBe(0);
    },
  );

  it("treats the whole line range as the source window, including indentation", () => {
    const doc = "Before\n\n  ---  \n\nAfter\n";
    // 光标落在缩进区（记录 fullRange 之外，但仍在同一行）也必须是源码态。
    const atLineStart = createState(doc, EditorSelection.cursor(doc.indexOf("  ---")));
    expect(collectDecorations(atLineStart, "layout")).toEqual([]);
    expect(inspectWysiwygProjection(atLineStart).atomicRangeCount).toBe(0);

    const outside = atLineStart.update({ selection: EditorSelection.cursor(2) }).state;
    expect(
      collectDecorations(outside, "layout").filter((item) => item.role === "thematic-break-widget"),
    ).toHaveLength(1);
  });

  it("keeps the selected atom rendered as a selected <hr> with its atomic range", () => {
    const doc = "Before\n\n---\n\nAfter\n";
    const initial = createState(doc, EditorSelection.cursor(2));
    const thematicBreak = initial.field(markdownRangeIndexField).byKind("thematic-break")[0];

    const selected = initial.update({
      selection: EditorSelection.range(thematicBreak.fullRange.from, thematicBreak.fullRange.to),
      effects: selectWysiwygAtomEffect.of({ recordId: thematicBreak.id, extend: false }),
    }).state;
    const widget = collectDecorations(selected, "layout").find(
      (item) => item.role === "thematic-break-widget",
    );
    expect(widget?.widget).toBeInstanceOf(ThematicBreakWidget);
    expect((widget!.widget as ThematicBreakWidget).value.selected).toBe(true);
    expect(collectDecorations(selected, "atomic").map((item) => item.role)).toEqual([
      "thematic-break-atomic",
    ]);
  });

  it("keeps typing `----` and Enter available while the caret is on the source line", () => {
    const doc = "Before\n\n---";
    let state = createState(doc, EditorSelection.cursor(doc.length));
    state = typeAtCursor(state, "-");
    expect(state.doc.toString()).toBe("Before\n\n----");
    expect(collectDecorations(state, "layout")).toEqual([]);

    // Enter 不能被变更保护拦掉：源码态下换行只是普通文本输入（不得卡死）。
    const head = state.selection.main.head;
    const entered = state.update({
      changes: { from: head, insert: "\n" },
      selection: EditorSelection.cursor(head + 1),
      userEvent: "input.type",
    });
    expect(entered.docChanged).toBe(true);
    expect(entered.state.doc.toString()).toBe("Before\n\n----\n");
    // Enter 后光标已离开分割线行 ⇒ 立即恢复 `<hr>` widget（不滞后）。
    expect(collectDecorations(entered.state, "layout").map((item) => item.role)).toEqual([
      "thematic-break-widget",
    ]);
  });
});
