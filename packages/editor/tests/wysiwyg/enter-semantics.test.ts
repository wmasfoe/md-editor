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
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";
import { startWysiwygCompositionGuardEffect } from "../../src/wysiwyg/state/types.ts";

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

function createHarness(doc: string, head: number) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(head),
    extensions: [
      history(),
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

/** 真实按键模拟只覆盖键位；正文输入用一条与 `inputHandler` 同形的 type 事务。 */
function typeText(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.cursor(from + text.length),
    userEvent: "input.type",
  });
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

  it("Shift+Enter 只写一个软换行，不追加硬换行标记", () => {
    expect(runEnter("甲", 1, { shift: true })).toMatchObject({ doc: "甲\n", caret: 2 });
    expect(runEnter("甲乙", 1, { shift: true })).toMatchObject({ doc: "甲\n乙", caret: 2 });
    expect(runEnter("甲", 1, { shift: true, type: "乙" })).toMatchObject({
      doc: "甲\n乙",
      caret: 3,
    });
  });

  it("空行 / 尾随换行上 Enter 增加一个段落分隔行", () => {
    expect(runEnter("甲\n", 2)).toMatchObject({ doc: "甲\n\n", caret: 3 });
    expect(runEnter("甲\n\n", 3)).toMatchObject({ doc: "甲\n\n\n", caret: 4 });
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

  it("引用内 Shift+Enter 是同段软换行（> 甲 / > 乙）", () => {
    expect(runEnter("> 甲", 3, { shift: true, type: "乙" })).toMatchObject({
      doc: "> 甲\n> 乙",
      caret: 7,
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
    expect(runEnter("> - 甲", 5, { shift: true, type: "乙" }).doc).toBe("> - 甲\n>   乙");
    expect(runEnter("- > 甲", 5, { type: "乙" }).doc).toBe("- > 甲\n  >\n  > 乙");
    expect(runEnter("- > 甲", 5, { shift: true, type: "乙" }).doc).toBe("- > 甲\n  > 乙");
  });

  it("已有无标记 lazy continuation 文档不被无关编辑重写", () => {
    const doc = "> 甲\n乙\n\n尾部";
    const result = runEnter(doc, doc.length, { type: "新" });
    expect(result.doc.startsWith("> 甲\n乙\n\n尾部")).toBe(true);
  });
});

describe("独立基线 Q3 / Q4 / X1 / X2 回归（退出 → 键入乙 → Enter）", () => {
  it("Q3：引用后已有正文时退出复用既有分隔，键入正文仍是独立段落", () => {
    const doc = "开头段落\n\n> 引用文字\n\n后续正文。\n";
    const { view, destroy } = createHarness(doc, 12);
    try {
      pressEnter(view);
      pressEnter(view);
      // 退出后：既有分隔空行被复用，光标在它后面的新段落行上（不是叠出第二条分隔）。
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n\n后续正文。\n");
      typeText(view, "乙");
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n乙\n后续正文。\n");
      pressEnter(view);
      // 最后这次 Enter 把乙与后续正文分隔成两个段落（后续正文保持独立）。
      expect(view.state.doc.toString()).toBe("开头段落\n\n> 引用文字\n\n乙\n\n\n后续正文。\n");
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

  it("项内 Shift+Enter 是同一项里的软换行，并按内容起始列缩进", () => {
    expect(runEnter("- 甲", 3, { shift: true, type: "乙" }).doc).toBe("- 甲\n  乙");
    expect(runEnter("9. 甲", 4, { shift: true, type: "乙" }).doc).toBe("9. 甲\n   乙");
    expect(runEnter("10. 甲", 5, { shift: true, type: "乙" }).doc).toBe("10. 甲\n    乙");
    expect(runEnter("- [ ] 甲", 7, { shift: true, type: "乙" }).doc).toBe("- [ ] 甲\n      乙");
    expect(runEnter("-\t甲", 3, { shift: true, type: "乙" }).doc).toBe("-\t甲\n    乙");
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
