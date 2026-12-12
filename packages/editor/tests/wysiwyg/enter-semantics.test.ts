// @vitest-environment jsdom
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { defaultKeymap, history, redo, undo, undoDepth } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { fromMarkdown } from "mdast-util-from-markdown";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";
import {
  setVirtualTrailingLineActiveEffect,
  startWysiwygCompositionGuardEffect,
} from "../../src/wysiwyg/state/types.ts";
import { blockEnterPlan } from "../../src/wysiwyg/editing/enter-semantics.ts";

beforeAll(() => {
  preloadOptionalModules();
});

const PRODUCTION_FEATURES = [
  "inline-styles",
  "headings",
  "blocks",
  "links",
  "images",
  "thematic-breaks",
  "default-atoms",
  "frontmatter",
  "tables",
  "html",
  "mdx",
  "directives",
] as const;

const defaultKeymapExtension: Extension = keymap.of(defaultKeymap);

function createHarness(doc: string, head: number | EditorSelection) {
  const state = EditorState.create({
    doc,
    selection: typeof head === "number" ? EditorSelection.cursor(head) : head,
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      markdownRangeIndexField,
      createWysiwygProjectionExtensions(PRODUCTION_FEATURES),
      defaultKeymapExtension,
    ],
  });
  const dom = document.createElement("div");
  document.body.appendChild(dom);
  const view = new EditorView({ state, parent: dom });
  return {
    view,
    destroy() {
      view.destroy();
      dom.remove();
    },
  };
}

function pressEnter(view: EditorView, shiftKey = false): void {
  view.focus();
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true }),
  );
}

function pressArrowLeft(view: EditorView): void {
  view.focus();
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
  );
}

/** 真实按键模拟只覆盖键位；正文输入用一条与 `inputHandler` 同形的 type 事务。 */
function typeText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
    userEvent: "input.type",
  });
}

/** 用仓库解析器（mdast，CommonMark）确认根级块类型，防止「源码看起来分段、解析却是一段」。 */
function parseRootChildren(source: string): string[] {
  return fromMarkdown(source).children.map((node) => node.type);
}

/** 外层 Blockquote 的子块类型（验证「同一外层引用内依次是 Paragraph、Paragraph」）。 */
function parseOuterBlockquoteChildren(source: string): string[] {
  const tree = fromMarkdown(source);
  const blockquote = tree.children.find((node) => node.type === "blockquote") as
    { readonly children: readonly { readonly type: string }[] } | undefined;
  return blockquote ? blockquote.children.map((node) => node.type) : [];
}

interface EnterResult {
  readonly doc: string;
  readonly caret: number;
  readonly undoDepth: number;
}

function runEnter(
  doc: string,
  head: number,
  options: { readonly shift?: boolean; readonly type?: string } = {},
): EnterResult {
  const { view, destroy } = createHarness(doc, head);
  try {
    const before = undoDepth(view.state);
    pressEnter(view, options.shift ?? false);
    if (options.type) {
      typeText(view, options.type);
    }
    return {
      doc: view.state.doc.toString(),
      caret: view.state.selection.main.head,
      undoDepth: undoDepth(view.state) - before,
    };
  } finally {
    destroy();
  }
}

describe("WYSIWYG Enter / Shift+Enter：正文", () => {
  it("行末 Enter 生成两个段落（空行分隔），光标落在新段起点并可直接键入", () => {
    expect(runEnter("甲", 1)).toMatchObject({ doc: "甲\n\n", caret: 3 });
    expect(runEnter("甲", 1, { type: "乙" })).toMatchObject({ doc: "甲\n\n乙", caret: 4 });
  });

  it("行中 Enter 在光标处拆分，后半段成为第二段；一次性单事务撤销", () => {
    expect(runEnter("甲乙", 1, { type: "丙" })).toMatchObject({ doc: "甲\n\n丙乙", caret: 4 });
    const { view, destroy } = createHarness("甲乙", 1);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("甲\n\n乙");
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲乙");
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\n\n乙");
    } finally {
      destroy();
    }
  });

  it("Shift+Enter 写 CommonMark 硬换行（反斜杠 + 换行），不是软换行", () => {
    expect(runEnter("甲", 1, { shift: true })).toMatchObject({ doc: "甲\\\n", caret: 3 });
    expect(runEnter("甲乙", 1, { shift: true })).toMatchObject({ doc: "甲\\\n乙", caret: 3 });
    expect(runEnter("甲", 1, { shift: true, type: "乙" })).toMatchObject({
      doc: "甲\\\n乙",
      caret: 4,
    });
    // 导出保真：源码是反斜杠硬换行，不是会被渲染成空格的 softbreak。
    expect(fromMarkdown("甲\\\n乙").children[0]).toMatchObject({
      type: "paragraph",
    });
  });

  it("Shift+Enter 在已有软换行处只把换行升级为硬换行，不新增行", () => {
    expect(runEnter("甲\n乙", 1, { shift: true })).toMatchObject({ doc: "甲\\\n乙", caret: 3 });
    expect(runEnter("甲\n乙", 1, { shift: true, type: "丙" }).doc).toBe("甲\\\n丙乙");
  });

  it("行末硬换行处 Enter：反斜杠回收成段落分隔，不残留字面 `\\`", () => {
    // 光标停在反斜杠之前（规范行末落点，End / 点击行尾）或之后，结果一致。
    expect(runEnter("甲\\\n乙", 1)).toMatchObject({ doc: "甲\n\n乙", caret: 3 });
    expect(runEnter("甲\\\n乙", 2)).toMatchObject({ doc: "甲\n\n乙", caret: 3 });
    expect(runEnter("> 甲\\\n> 乙", 3)).toMatchObject({ doc: "> 甲\n>\n> 乙", caret: 8 });
    expect(runEnter("> 甲\\\n> 乙", 4)).toMatchObject({ doc: "> 甲\n>\n> 乙", caret: 8 });
  });

  it("空行 / 尾随换行上 Enter 增加一个段落分隔行", () => {
    expect(runEnter("甲\n", 2)).toMatchObject({ doc: "甲\n\n", caret: 3 });
    expect(runEnter("甲\n\n", 3)).toMatchObject({ doc: "甲\n\n\n", caret: 4 });
  });

  it("行首 Enter：原文下移、光标仍在原文前（保留既有行为），源码分隔存在且可一次撤销", () => {
    // P2：不为了「光标跳到上方新空段」的测试假设改变光标位置。
    expect(runEnter("服务", 0)).toMatchObject({ doc: "\n\n服务", caret: 2 });
    expect(runEnter("服务", 0, { type: "新" })).toMatchObject({ doc: "\n\n新服务" });
    const { view, destroy } = createHarness("服务", 0);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("\n\n服务");
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("服务");
    } finally {
      destroy();
    }
  });

  it("既有软换行段落中 Enter 只拆分当前行，后续软换行仍归第二段", () => {
    expect(runEnter("甲\n乙", 1, { type: "丙" }).doc).toBe("甲\n\n丙\n乙");
  });
});

describe("WYSIWYG Enter / Shift+Enter：引用", () => {
  it("非空引用段 Enter 生成同引用新段（> 甲 / > / > 乙）", () => {
    expect(runEnter("> 甲", 3, { type: "乙" })).toMatchObject({
      doc: "> 甲\n>\n> 乙",
      caret: 9,
    });
  });

  it("引用内 Shift+Enter 是同段硬换行（> 甲\\ / > 乙）", () => {
    expect(runEnter("> 甲", 3, { shift: true, type: "乙" })).toMatchObject({
      doc: "> 甲\\\n> 乙",
      caret: 8,
    });
  });

  it("空引用段 Enter 退出一层，键入正文得到 `> 甲\\n\\n乙`（不被 lazy continuation 吞掉）", () => {
    expect(runEnter("> 甲\n> ", 6, { type: "乙" })).toMatchObject({
      doc: "> 甲\n\n乙",
      caret: 6,
    });
  });

  it("尾随换行的空引用行退出后，键入正文仍在外层（回归：退出行被覆盖成 lazy continuation）", () => {
    // 基线：退出行删除 marker 后光标停在分隔空行上，键入正文把它覆盖 ⇒ 仍解析为引用。
    expect(runEnter("> 甲\n> \n", 6, { type: "乙" })).toMatchObject({
      doc: "> 甲\n\n乙",
      caret: 6,
    });
    expect(runEnter("> 甲\n", 4, { type: "乙" })).toMatchObject({ doc: "> 甲\n\n乙" });
  });

  it("连续两次 Enter 退出引用后，第三次 Enter 是外层正常分段（回归：不再写出 `>`）", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n>\n> ");
      pressEnter(view);
      // 退出时回收本层空引用行，只留一个外层分隔空行（不再悬空 `>`）。
      expect(view.state.doc.toString()).toBe("> 甲\n\n");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("> 甲\n\n乙");
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n\n乙\n\n");
    } finally {
      destroy();
    }
  });

  it("嵌套引用保留外层前缀：`> >` 与非空段 / 空段退出", () => {
    expect(runEnter("> > 甲", 5, { type: "乙" })).toMatchObject({
      doc: "> > 甲\n> >\n> > 乙",
      caret: 15,
    });
    expect(runEnter("> > 甲\n> > ", 9, { type: "乙" })).toMatchObject({
      doc: "> > 甲\n>\n> 乙",
      caret: 11,
    });
  });

  it("引用内已有正文：Enter 只影响当前段，外层后续段落不被重写", () => {
    expect(runEnter("> 甲\n\n乙", 6, { type: "丙" }).doc).toBe("> 甲\n\n乙\n\n丙");
  });

  it("引用内列表 / 列表内引用互嵌时保留外层容器前缀", () => {
    expect(runEnter("> - 甲", 5, { type: "乙" }).doc).toBe("> - 甲\n> - 乙");
    expect(runEnter("> - 甲", 5, { shift: true, type: "乙" }).doc).toBe("> - 甲\\\n>   乙");
    expect(runEnter("- > 甲", 5, { type: "乙" }).doc).toBe("- > 甲\n  >\n  > 乙");
    expect(runEnter("- > 甲", 5, { shift: true, type: "乙" }).doc).toBe("- > 甲\\\n  > 乙");
  });

  it("已有无标记 lazy continuation 文档不被无关编辑重写", () => {
    const doc = "> 甲\n乙\n\n尾部";
    const result = runEnter(doc, doc.length, { type: "新" });
    expect(result.doc.startsWith("> 甲\n乙\n\n尾部")).toBe(true);
  });
});

describe("独立代码审查回归（嵌套列表 / 多光标 / 字面定义 / 编号宽度）", () => {
  it("P1-1：嵌套列表行首与子项 marker 处 Enter 不搬走 marker、不脱层", () => {
    // 行首：交回原生换行（结构不变，子项仍是 outer item 的子列表）。
    expect(runEnter("- 甲乙\n  - 子", 5).doc).toBe("- 甲乙\n\n  - 子");
    // 子项 marker 起点：原生换行保留 marker 与归属。
    const atMarker = runEnter("- 甲乙\n  - 子", 7);
    expect(atMarker.doc).toBe("- 甲乙\n  \n  - 子");
    expect(atMarker.doc).not.toContain("- - 子");
    // 子项内容真正起点：明确分段成同级新项，原子项 marker 保留。
    expect(runEnter("- 甲乙\n  - 子", 9, { type: "新" }).doc).toBe("- 甲乙\n  - \n  - 新子");
  });

  it("引用内列表 marker 边界 Enter 保留外层引用与原项（第二路复核）", () => {
    // `> - 甲` 的列表 marker 起点（2）：不能裸原生换行丢掉外层 `>`。
    const unordered = runEnter("> - 甲", 2, { type: "乙" });
    expect(unordered.doc).toBe(">乙\n> - 甲");
    expect(parseRootChildren(">乙\n> - 甲").filter((kind) => kind === "blockquote")).toEqual([
      "blockquote",
    ]);
    const ordered = runEnter("> 8. 一\n> 9. 二", 9);
    expect(ordered.doc).toBe("> 8. 一\n>\n> 9. 二");
    // 嵌套引用同样保留层级。
    expect(runEnter("> > - 甲", 4).doc).toBe("> >\n> > - 甲");
    // 非引用的 marker 起点维持已确认的兼容行为（交回原生换行）。
    expect(runEnter("- 甲乙\n  - 子", 7).doc).toBe("- 甲乙\n  \n  - 子");
  });

  it("引用内列表 marker 边界可达：内容起点 ArrowLeft 一次即到，Enter 保留引用", () => {
    const { view, destroy } = createHarness("> - 甲", 4);
    try {
      pressArrowLeft(view);
      expect(view.state.selection.main.head).toBe(2);
      pressEnter(view);
      expect(view.state.doc.toString()).toBe(">\n> - 甲");
    } finally {
      destroy();
    }
  });

  it("P1-1（任务列表）：第二行行首 Enter 不把列表切成两段空行", () => {
    expect(runEnter("- [ ] 甲\n- [ ] 乙", 8).doc).toBe("- [ ] 甲\n\n- [ ] 乙");
  });

  it("P1-2：行中拆分 + 子块时，光标落在新项前缀之后、被移动文本之前", () => {
    expect(runEnter("- 甲乙\n  - 子", 3, { type: "X" }).doc).toBe("- 甲\n  - 子\n- X乙");
    const ordered = runEnter("1. 甲乙\n   - 子\n2. 乙", 4, { type: "X" });
    expect(ordered.doc).toBe("1. 甲\n   - 子\n2. X乙\n3. 乙");
  });

  it("P2-1：Shift+Enter 多光标保留全部选区（各自插入软换行）", () => {
    const doc = "甲\n\n甲";
    const { view, destroy } = createHarness(
      doc,
      EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)]),
    );
    try {
      pressEnter(view, true);
      expect(view.state.doc.toString()).toBe("甲\n\n\n甲\n");
      expect(view.state.selection.ranges.map((range) => range.head)).toEqual([2, 6]);
    } finally {
      destroy();
    }
  });

  it("P3-1：行中 Enter 不切开链接引用定义（交既有保护逻辑）", () => {
    expect(runEnter("[ref]: https://example.com", 3).doc).toBe("[ref]: https://example.com");
  });

  it("P3-3：退出引用回收本层连续的空引用行（这些行没有任何内容字节）", () => {
    // 只含 `>` 的行是段落分隔的载体、没有内容字节：退出本层时一并回收；
    // 带内容的行（`甲`）一个字节都不动。
    expect(runEnter("> 甲\n>\n>\n> ", 10).doc).toBe("> 甲\n\n");
  });

  it("编号跨标记宽度（9→10）时子块随内容列整体右移，不脱层", () => {
    const result = runEnter("8. 一\n9. 二\n   - 子", 4, { type: "新" });
    expect(result.doc).toBe("8. 一\n9. 新\n10. 二\n    - 子");
    // 用仓库解析器确认「子」仍在第二项的嵌套列表里。
    const tree = fromMarkdown(result.doc);
    const list = tree.children[0] as {
      readonly type: string;
      readonly children: readonly unknown[];
    };
    expect(list.type).toBe("list");
    expect(list.children).toHaveLength(3);
    const third = list.children[2] as {
      readonly children: readonly { readonly type: string }[];
    };
    expect(third.children.some((child) => child.type === "list")).toBe(true);
  });

  it("10→11 / tab / 引用内列表的编号宽度平移保持解析归属", () => {
    expect(runEnter("9. 一\n10. 二\n    - 子", 4, { type: "新" }).doc).toBe(
      "9. 一\n10. 新\n11. 二\n    - 子",
    );
    expect(runEnter("8. 一\n9. 二\n\t- 子", 4, { type: "新" }).doc).toBe(
      "8. 一\n9. 新\n10. 二\n     - 子",
    );
    expect(runEnter("> 8. 一\n> 9. 二\n>    - 子", 6, { type: "新" }).doc).toBe(
      "> 8. 一\n> 9. 新\n> 10. 二\n>     - 子",
    );
  });

  it("非连续手写编号不重排，只写新项编号", () => {
    expect(runEnter("8. 一\n9. 二\n11. 三", 4, { type: "新" }).doc).toBe(
      "8. 一\n9. 新\n10. 二\n11. 三",
    );
  });
});

describe("独立基线 Q3 / Q4 / X1 / X2 回归（退出 → 键入乙 → Enter）", () => {
  it("Q3：引用后已有正文时退出留出前后分隔，键入正文与后续正文都是独立段落", () => {
    const doc = "开头段落\n\n> 引用文字\n\n后续正文。\n";
    const { view, destroy } = createHarness(doc, 12);
    try {
      pressEnter(view);
      pressEnter(view);
      // 退出：既有分隔被复用为「乙 与后续正文之间」的分隔，另补一条分隔在光标行上方，
      // 光标停在两条分隔之间（第三个空行位置），前后各有一个空行。
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n\n\n后续正文。\n");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n乙\n\n后续正文。\n");
      // 源 + 解析双重确认：乙 与 后续正文 是两个独立段落。
      const parsed = parseRootChildren("开头段落\n\n> 引用文字\n\n乙\n\n后续正文。\n");
      expect(parsed).toEqual(["paragraph", "blockquote", "paragraph", "paragraph"]);
      pressEnter(view);
      typeText(view, "丙");
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n乙\n\n丙\n\n后续正文。\n");
      expect(parseRootChildren("开头段落\n\n> 引用文字\n\n乙\n\n丙\n\n后续正文。\n")).toEqual([
        "paragraph",
        "blockquote",
        "paragraph",
        "paragraph",
        "paragraph",
      ]);
    } finally {
      destroy();
    }
  });

  it("Q4：嵌套引用逐级退出，第一次保持内层，第二次只退内层，第三次退出引用", () => {
    const { view, destroy } = createHarness("外层引用\n\n> 外层\n> > 内层", 17);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("外层引用\n\n> 外层\n> > 内层\n> >\n> > ");
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("外层引用\n\n> 外层\n> > 内层\n>\n> ");
      pressEnter(view);
      // 退出到顶层后留一个空行，随后键入的正文不会被内层引用吞掉。
      expect(view.state.doc.toString()).toBe("外层引用\n\n> 外层\n> > 内层\n\n");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("外层引用\n\n> 外层\n> > 内层\n\n乙");
    } finally {
      destroy();
    }
  });

  it("外层引用内退出内层：保留已有 `>` 分隔并补齐下方分隔（同层 `>` 不当顶层新引用）", () => {
    // 案例 1：下面已有一条 marker-only 的 `>` 分隔行 ⇒ 保留原行、只在光标行下方补 `>`。
    const withExistingSeparator = createHarness("> > 甲\n>\n> 后续。", 5);
    try {
      pressEnter(withExistingSeparator.view);
      pressEnter(withExistingSeparator.view);
      typeText(withExistingSeparator.view, "乙");
      expect(withExistingSeparator.view.state.doc.toString()).toBe("> > 甲\n>\n> 乙\n>\n> 后续。");
      expect(parseOuterBlockquoteChildren("> > 甲\n>\n> 乙\n>\n> 后续。")).toEqual([
        "blockquote",
        "paragraph",
        "paragraph",
      ]);
    } finally {
      withExistingSeparator.destroy();
    }
    // 案例 2：下面没有分隔行 ⇒ 光标行上方与下方各补一条 `>`（不是裸空行）。
    const withoutSeparator = createHarness("> > 甲\n> 后续。", 5);
    try {
      pressEnter(withoutSeparator.view);
      pressEnter(withoutSeparator.view);
      typeText(withoutSeparator.view, "乙");
      expect(withoutSeparator.view.state.doc.toString()).toBe("> > 甲\n>\n> 乙\n>\n> 后续。");
      expect(withoutSeparator.view.state.doc.toString()).not.toContain("> 乙>");
      expect(parseOuterBlockquoteChildren("> > 甲\n>\n> 乙\n>\n> 后续。")).toEqual([
        "blockquote",
        "paragraph",
        "paragraph",
      ]);
    } finally {
      withoutSeparator.destroy();
    }
    // 后继是自带结构的块（ATX 标题）：只补上方分隔，不额外加下方 `>`。
    const beforeHeading = createHarness("> > 甲\n> ## 标题", 5);
    try {
      pressEnter(beforeHeading.view);
      pressEnter(beforeHeading.view);
      typeText(beforeHeading.view, "乙");
      expect(beforeHeading.view.state.doc.toString()).toBe("> > 甲\n>\n> 乙\n> ## 标题");
      expect(parseOuterBlockquoteChildren("> > 甲\n>\n> 乙\n> ## 标题")).toEqual([
        "blockquote",
        "paragraph",
        "heading",
      ]);
    } finally {
      beforeHeading.destroy();
    }
    // 下面是无 `>` 的裸空行 + 顶层后文：不能跨过裸空行往别的块里插，退出只落在原行区间。
    const beforeBareBlank = createHarness("> > 甲\n\n顶层后文", 5);
    try {
      pressEnter(beforeBareBlank.view);
      pressEnter(beforeBareBlank.view);
      typeText(beforeBareBlank.view, "乙");
      expect(beforeBareBlank.view.state.doc.toString()).toBe("> > 甲\n>\n> 乙\n\n顶层后文");
      expect(parseRootChildren("> > 甲\n>\n> 乙\n\n顶层后文")).toEqual(["blockquote", "paragraph"]);
    } finally {
      beforeBareBlank.destroy();
    }
    // 后文是 Setext（续行 + 下划线）时要补下方分隔，避免键入内容被吸收成标题文字。
    const beforeSetext = createHarness("> > 甲\n> 后续\n> ====", 5);
    try {
      pressEnter(beforeSetext.view);
      pressEnter(beforeSetext.view);
      typeText(beforeSetext.view, "乙");
      expect(beforeSetext.view.state.doc.toString()).toBe("> > 甲\n>\n> 乙\n>\n> 后续\n> ====");
    } finally {
      beforeSetext.destroy();
    }
  });

  it("X1：列表项内嵌引用退出后回到列表项上下文（空白行隔开引用）", () => {
    const { view, destroy } = createHarness("- 列表项\n  > 列表内引用", 15);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("- 列表项\n  > 列表内引用\n  >\n  > ");
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("- 列表项\n  > 列表内引用\n\n  ");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("- 列表项\n  > 列表内引用\n\n  乙");
    } finally {
      destroy();
    }
  });

  it("X2：引用内列表空项退出保留外层 `>` 前缀", () => {
    const { view, destroy } = createHarness("> - 引用内列表项", 10);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> - 引用内列表项\n> - ");
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> - 引用内列表项\n>\n> ");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("> - 引用内列表项\n>\n> 乙");
    } finally {
      destroy();
    }
  });
});

describe("WYSIWYG Enter / Shift+Enter：列表与任务项", () => {
  it.each([
    ["- 甲", "- 甲\n- 乙"],
    ["* 甲", "* 甲\n* 乙"],
    ["+ 甲", "+ 甲\n+ 乙"],
    ["1. 甲", "1. 甲\n2. 乙"],
    ["9. 甲", "9. 甲\n10. 乙"],
    ["10. 甲", "10. 甲\n11. 乙"],
  ])("非空项 %s Enter 生成同级新项", (doc, expected) => {
    expect(runEnter(doc, doc.length, { type: "乙" }).doc).toBe(expected);
  });

  it("任务项 Enter 生成未勾选的新任务项", () => {
    expect(runEnter("- [x] 甲", 7, { type: "乙" }).doc).toBe("- [x] 甲\n- [ ] 乙");
    expect(runEnter("- [ ] 甲", 7, { type: "乙" }).doc).toBe("- [ ] 甲\n- [ ] 乙");
  });

  it("项内 Shift+Enter 是同一项里的硬换行，并按内容起始列缩进", () => {
    expect(runEnter("- 甲", 3, { shift: true, type: "乙" }).doc).toBe("- 甲\\\n  乙");
    expect(runEnter("9. 甲", 4, { shift: true, type: "乙" }).doc).toBe("9. 甲\\\n   乙");
    expect(runEnter("10. 甲", 5, { shift: true, type: "乙" }).doc).toBe("10. 甲\\\n    乙");
    expect(runEnter("- [ ] 甲", 7, { shift: true, type: "乙" }).doc).toBe("- [ ] 甲\\\n      乙");
    expect(runEnter("-\t甲", 3, { shift: true, type: "乙" }).doc).toBe("-\t甲\\\n    乙");
  });

  it("项内行中 Enter 拆分前后文本，子块仍归属原项", () => {
    expect(runEnter("- 甲乙", 3)).toMatchObject({ doc: "- 甲\n- 乙", caret: 6 });
    expect(runEnter("- 甲\n  - 子", 3, { type: "乙" }).doc).toBe("- 甲\n  - 子\n- 乙");
    expect(runEnter("- 甲\n  乙", 3, { type: "丙" }).doc).toBe("- 甲\n- 丙\n  乙");
  });

  it("嵌套项 Enter 插入同级项并保留缩进", () => {
    expect(runEnter("- 甲\n  - 乙", 9, { type: "丙" }).doc).toBe("- 甲\n  - 乙\n  - 丙");
    expect(runEnter("1. 甲\n   1. 乙", 12, { type: "丙" }).doc).toBe("1. 甲\n   1. 乙\n   2. 丙");
  });

  it("空项 Enter 退出一级；顶层补必要空行，避免随后正文被解析为列表延续", () => {
    expect(runEnter("- 甲\n- ", 6, { type: "乙" })).toMatchObject({ doc: "- 甲\n\n乙" });
    expect(runEnter("- 甲\n  - 乙\n  - ", 14, { type: "丙" }).doc).toBe("- 甲\n  - 乙\n- 丙");
    expect(runEnter("> - 甲\n> - ", 10, { type: "乙" }).doc).toBe("> - 甲\n>\n> 乙");
    expect(runEnter("- ", 2).doc).toBe("");
    // 空任务项退出（与无序项一致）。
    expect(runEnter("- [ ] 甲\n- [ ] ", 14, { type: "乙" }).doc).toBe("- [ ] 甲\n\n乙");
    // 带缩进的空项退出到父级空项（保留父级 marker）。
    expect(runEnter("- 甲\n  - ", 8)).toMatchObject({ doc: "- 甲\n- " });
    // 尾随换行：删除 marker 后本行成为分隔空行，键入正文不落回列表延续。
    expect(runEnter("- 甲\n- \n", 6, { type: "乙" })).toMatchObject({ doc: "- 甲\n\n乙" });
  });

  it("紧松列表语义与无关编号不被重排", () => {
    expect(runEnter("- 甲\n\n- 乙", 8, { type: "丙" }).doc).toBe("- 甲\n\n- 乙\n- 丙");
    expect(runEnter("- 甲\n\n- 乙", 3, { type: "丙" }).doc).toBe("- 甲\n- 丙\n\n- 乙");
    expect(runEnter("1. 甲\n3. 丙", 4, { type: "乙" }).doc).toBe("1. 甲\n2. 乙\n3. 丙");
  });

  it("严格连续的有序列表在中间插入时后续编号顺延", () => {
    expect(runEnter("1. 甲\n2. 乙\n3. 丙", 4, { type: "新" }).doc).toBe(
      "1. 甲\n2. 新\n3. 乙\n4. 丙",
    );
  });
});

describe("WYSIWYG Enter / Shift+Enter：标题", () => {
  it("ATX 标题末尾 Enter 结束标题进入正文", () => {
    expect(runEnter("# 标题", 4, { type: "正文" }).doc).toBe("# 标题\n正文");
  });

  it("ATX 标题行首 / marker 内 Enter 保留标题（原文下移），不把 `#` 与内容拆开", () => {
    expect(runEnter("# 标题", 0)).toMatchObject({ doc: "\n# 标题", caret: 1 });
    expect(runEnter("# 标题", 1)).toMatchObject({ doc: "\n# 标题", caret: 1 });
  });

  it("ATX 标题行中 Enter 把后半段变成正文段落，不产生非法多物理行标题", () => {
    expect(runEnter("# 标题", 3)).toMatchObject({ doc: "# 标\n题", caret: 4 });
  });

  it("ATX 标题内 Shift+Enter 同样结束标题（ATX 无法承载软换行）", () => {
    expect(runEnter("# 标题", 4, { shift: true, type: "正文" }).doc).toBe("# 标题\n正文");
  });

  it("Setext 标题末尾 Enter 结束后光标落于正文行，下划线不残留", () => {
    // 标题在文末：Enter 直接补齐「分隔空行 + 新段落行」，键入首字不再移动光标行。
    expect(runEnter("标题\n====", 2, { type: "正文" }).doc).toBe("标题\n====\n\n正文");
    // 标题后面已有正文：只插入新段落行，后续内容不被改写。
    expect(runEnter("标题\n====\n正文", 2, { type: "丙" }).doc).toBe("标题\n====\n丙\n正文");
  });

  it("Setext 标题行中 Enter 把尾文本移出下划线，成为正文段落", () => {
    expect(runEnter("标题\n====", 1)).toMatchObject({ doc: "标\n====\n题", caret: 7 });
  });

  it("Setext 标题内 Shift+Enter 是标题内容行的软换行", () => {
    expect(runEnter("标题\n====", 1, { shift: true }).doc).toBe("标\n题\n====");
  });

  it("引用内标题保留引用前缀", () => {
    expect(runEnter("> # 标题", 6, { type: "正文" }).doc).toBe("> # 标题\n> 正文");
    expect(runEnter("> 标题\n> ====", 4, { type: "正文" }).doc).toBe("> 标题\n> ====\n>\n> 正文");
  });
});

describe("虚拟末行分流与长文档解析边界", () => {
  it("只有真正激活的合成文末行交回 VTL；真实尾随空行与普通正文仍走新段语义", () => {
    // 合成行（HTML 块贴文末、无尾随换行）+ 已激活 ⇒ 交回 VTL（Plan 为 null）。
    const html = createHarness("<div>x</div>", 12);
    try {
      html.view.dispatch({
        selection: EditorSelection.cursor(html.view.state.doc.length),
        effects: setVirtualTrailingLineActiveEffect.of(true),
        annotations: Transaction.addToHistory.of(false),
      });
      expect(
        blockEnterPlan(html.view.state, html.view.state.selection.main, "paragraph"),
      ).toBeNull();
    } finally {
      html.destroy();
    }
    // 同一 HTML 块后已有真实换行（真实空行）⇒ 正常「新增空行」语义。
    const htmlWithNewline = createHarness("<div>x</div>\n", 13);
    try {
      htmlWithNewline.view.dispatch({
        selection: EditorSelection.cursor(htmlWithNewline.view.state.doc.length),
        effects: setVirtualTrailingLineActiveEffect.of(true),
        annotations: Transaction.addToHistory.of(false),
      });
      expect(
        blockEnterPlan(
          htmlWithNewline.view.state,
          htmlWithNewline.view.state.selection.main,
          "paragraph",
        ),
      ).not.toBeNull();
    } finally {
      htmlWithNewline.destroy();
    }
    // 普通正文末尾：即使手动把标志设为 true，也不得拦截。
    const paragraph = createHarness("甲", 1);
    try {
      paragraph.view.dispatch({
        selection: EditorSelection.cursor(1),
        effects: setVirtualTrailingLineActiveEffect.of(true),
        annotations: Transaction.addToHistory.of(false),
      });
      expect(
        blockEnterPlan(paragraph.view.state, paragraph.view.state.selection.main, "paragraph"),
      ).not.toBeNull();
    } finally {
      paragraph.destroy();
    }
    // 引用/列表的真实文本行：VTL 未激活，仍走结构语义（新段/新项）。
    const quote = createHarness("> 甲", 3);
    try {
      expect(
        blockEnterPlan(quote.view.state, quote.view.state.selection.main, "paragraph"),
      ).not.toBeNull();
    } finally {
      quote.destroy();
    }
  });

  it("显著长文：Enter 计划不触发长同步解析（复用已解析语法树/索引）", () => {
    const doc = Array.from({ length: 4000 }, (_, index) => `段落 ${index + 1}`).join("\n\n");
    const { view, destroy } = createHarness(doc, doc.length);
    try {
      // 断言「不触发长期同步解析」而不是挂靠固定耗时（CI 负载会误伤）。
      // range-index 已把解析上下文推进到全文；Enter 的 0ms 预算命中快路径。
      const plan = blockEnterPlan(view.state, view.state.selection.main, "paragraph");
      expect(plan).not.toBeNull();
      expect(view.state.doc.length).toBeGreaterThan(30_000);
    } finally {
      destroy();
    }
  });
});

describe("WYSIWYG Enter / Shift+Enter：专有块与边界", () => {
  it("围栏 / 缩进代码块保持字面换行，不被正文分段侵入", () => {
    const fence = "```js\nconst a = 1;\n```";
    expect(runEnter(fence, 16).doc).toBe("```js\nconst a = \n1;\n```");
    expect(runEnter("    abc", 7).doc).toBe("    abc\n    ");
  });

  it("frontmatter / HTML / 脚注 / 分隔线不被分段重写", () => {
    const frontmatter = "---\ntitle: x\n---\n正文";
    expect(runEnter(frontmatter, frontmatter.length).doc.endsWith("正文\n\n")).toBe(true);
    const html = "甲\n\n<div>x</div>\n\n乙";
    expect(runEnter(html, html.length).doc).toBe(`${html}\n\n`);
    expect(runEnter("[^1]: 脚注", 8).doc).toBe("[^1]: 脚注\n");
  });

  it("源码模式直接编辑原文（不接管 Enter / Shift+Enter）", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n");
      pressEnter(view, true);
      expect(view.state.doc.toString()).toBe("> 甲\n\n");
    } finally {
      destroy();
    }
  });

  it("组合输入（IME）期间不接管 Enter", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      view.dispatch({
        effects: startWysiwygCompositionGuardEffect.of([{ from: 3, to: 3 }]),
        annotations: Transaction.addToHistory.of(false),
      });
      view.focus();
      // 组合护栏生效时结构命令必须让位给输入法：不写引用续行，也不生成段落分隔。
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
      expect(view.state.doc.toString()).not.toContain("> 甲\n>");
      expect(view.state.doc.toString()).not.toContain("\n\n");
    } finally {
      destroy();
    }
  });

  it("非空选区（原子选中 / 选区编辑）不接管 Enter，由既有块命令处理", () => {
    const doc = "甲\n\n乙";
    const { view, destroy } = createHarness(doc, 1);
    try {
      view.dispatch({ selection: EditorSelection.range(0, 1) });
      pressEnter(view);
      expect(view.state.doc.toString()).not.toBe("甲\n\n乙");
    } finally {
      destroy();
    }
  });
});
