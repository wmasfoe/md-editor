// @vitest-environment jsdom
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { defaultKeymap, history, redo, undo, undoDepth } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";
import {
  paragraphSeparators,
  separatorLineSet,
  snapSelectionOffSeparators,
} from "../../src/wysiwyg/editing/paragraph-separator.ts";
import {
  separatorBoundaryTarget,
  separatorVerticalTarget,
} from "../../src/wysiwyg/editing/separator-navigation.ts";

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

function createHarness(doc: string, head: number) {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(head),
    extensions: [
      history(),
      EditorState.allowMultipleSelections.of(true),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      indentUnit.of("  "),
      editorModeField,
      markdownRangeIndexField,
      createWysiwygProjectionExtensions(PRODUCTION_FEATURES),
      keymap.of(defaultKeymap),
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

function pressKey(view: EditorView, key: string, shiftKey = false): void {
  view.focus();
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
  );
}

function lineElements(view: EditorView): HTMLElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
}

/** 被折叠的段落分隔行（按 DOM 顺序，`kind` 为 data 属性值）。 */
function separatorKinds(view: EditorView): (string | null)[] {
  return lineElements(view).map((line) => line.getAttribute("data-md-paragraph-separator"));
}

/** 当前结构分隔行（含 Enter 事务留下的临时分隔行）的行首偏移，按文档顺序。 */
function separatorPositions(view: EditorView): number[] {
  return paragraphSeparators(view.state).map((separator) => separator.position);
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

function separatorTexts(view: EditorView): string[] {
  return lineElements(view)
    .filter((line) => line.hasAttribute("data-md-paragraph-separator"))
    .map((line) => line.textContent ?? "");
}

describe("段落分隔行：按解析结构折叠", () => {
  it("两个段落之间只有一条空行：折叠为段落间距，并复用既有 token", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 0);
    try {
      expect(separatorTexts(view)).toEqual([""]);
      expect(separatorKinds(view)).toEqual([null, "paragraph", null]);
      const style = lineElements(view)[1].getAttribute("style") ?? "";
      expect(style).toContain("--theme-editor-paragraph-spacing");
      expect(style).toContain("--theme-editor-line-height");
      // 纯显示：一个字节都不改。
      expect(view.state.doc.toString()).toBe("甲\n\n乙");
    } finally {
      destroy();
    }
  });

  it("连续空行：只折叠第一条，第二条及以后保持整行高（用户手按的空行）", () => {
    const { view, destroy } = createHarness("甲\n\n\n乙", 0);
    try {
      expect(separatorKinds(view)).toEqual([null, "paragraph", null, null]);
      expect(separatorTexts(view)).toEqual([""]);
    } finally {
      destroy();
    }
  });

  it("引用内 `>` 空行折叠，并保留引用行既有装饰（竖线 / 底色）", () => {
    const { view, destroy } = createHarness("> 甲\n>\n> 乙", 0);
    try {
      expect(separatorKinds(view)).toEqual([null, "quote", null]);
      expect(lineElements(view)[1].className).toContain("cm-md-block-line--quote");
    } finally {
      destroy();
    }
  });

  it("嵌套引用内的 `>` 空行同样折叠", () => {
    const { view, destroy } = createHarness("> > 甲\n> >\n> > 乙", 0);
    try {
      expect(separatorKinds(view)).toEqual([null, "quote", null]);
    } finally {
      destroy();
    }
  });

  it("列表项内部的空行不折叠（列表几何不变）", () => {
    const { view, destroy } = createHarness("- 甲\n\n  乙", 0);
    try {
      expect(separatorKinds(view)).toEqual([null, null, null]);
    } finally {
      destroy();
    }
  });

  it("代码块 / Frontmatter / HTML 内部的空行不折叠，块前后仍折叠", () => {
    const fence = createHarness("甲\n\n```\n\n```\n\n乙", 0);
    try {
      // 块前的空行（line 2）折叠；围栏内部的空行（line 4）不是段落分隔。
      expect(separatorKinds(fence.view)).toEqual([
        null,
        "paragraph",
        null,
        null,
        null,
        "paragraph",
        null,
      ]);
    } finally {
      fence.destroy();
    }
    const frontmatter = createHarness("---\ntitle: x\n\n---\n\n正文", 0);
    try {
      // Frontmatter 内部的空行（line 3）不折叠；块后的空行（line 5）折叠。
      expect(separatorKinds(frontmatter.view)).toEqual([null, null, null, null, "paragraph", null]);
    } finally {
      frontmatter.destroy();
    }
    const html = createHarness("<div>\n内部\n</div>\n\n乙", 0);
    try {
      expect(separatorKinds(html.view)).toEqual([null, null, null, "paragraph", null]);
    } finally {
      html.destroy();
    }
  });

  it("列表后 / 标题后的空行折叠（块级分隔，不改块本身几何）", () => {
    const list = createHarness("- 甲\n\n乙", 0);
    try {
      expect(separatorKinds(list.view)).toEqual([null, "paragraph", null]);
    } finally {
      list.destroy();
    }
    const heading = createHarness("# 标题\n\n正文", 0);
    try {
      expect(separatorKinds(heading.view)).toEqual([null, "paragraph", null]);
    } finally {
      heading.destroy();
    }
  });

  it("旧文档（没有本次编辑生成的行）打开即按同一规则折叠", () => {
    const doc = "旧文档第一段\n\n旧文档第二段\n\n\n旧文档第三段";
    const { view, destroy } = createHarness(doc, 0);
    try {
      expect(separatorKinds(view)).toEqual([null, "paragraph", null, "paragraph", null, null]);
      expect(view.state.doc.toString()).toBe(doc);
      expect(paragraphSeparators(view.state).map((separator) => separator.position)).toEqual([
        view.state.doc.line(2).from,
        view.state.doc.line(4).from,
      ]);
    } finally {
      destroy();
    }
  });

  it("文档末尾的段落分隔折叠（Enter 后的新空段落），末尾空行本身不算分隔", () => {
    const { view, destroy } = createHarness("甲\n\n", 0);
    try {
      expect(separatorKinds(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
    const single = createHarness("甲\n", 0);
    try {
      // 只有行尾换行：没有空行，不折叠。
      expect(separatorKinds(single.view)).toEqual([null, null]);
    } finally {
      single.destroy();
    }
  });

  it("源码模式不折叠（显示真实空行）", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 0);
    try {
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(separatorTexts(view)).toEqual([]);
    } finally {
      destroy();
    }
  });

  it("全文替换 / 全选删除 / 撤销重做都不抛异常，装饰随文档重算", () => {
    const { view, destroy } = createHarness("甲\n\n乙\n\n丙", 0);
    try {
      expect(separatorTexts(view)).toEqual(["", ""]);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "短" } });
      expect(separatorTexts(view)).toEqual([]);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(separatorTexts(view)).toEqual(["", ""]);
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(separatorTexts(view)).toEqual([]);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
      expect(separatorTexts(view)).toEqual([]);
      expect(view.state.doc.toString()).toBe("");
    } finally {
      destroy();
    }
  });
});

describe("折叠行不可落点：段边界吸附", () => {
  it("上半 → 上一段末行行末；下半 → 下一段首行行首", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 0);
    try {
      const separator = view.state.doc.line(2).from;
      expect(separatorBoundaryTarget(view.state, separator, "above")).toBe(1);
      expect(separatorBoundaryTarget(view.state, separator, "below")).toBe(3);
    } finally {
      destroy();
    }
    const quote = createHarness("> 甲\n>\n> 乙", 0);
    try {
      const separator = quote.view.state.doc.line(2).from;
      expect(separatorBoundaryTarget(quote.view.state, separator, "above")).toBe(3);
      // 引用内下方落点是内容起点（`> ` 之后），不是行首。
      expect(separatorBoundaryTarget(quote.view.state, separator, "below")).toBe(8);
    } finally {
      quote.destroy();
    }
  });

  it("下方跨过手写空行落到下一段内容行；引用 / 列表前缀用内容起点", () => {
    const manual = createHarness("甲\n\n\n乙", 0);
    try {
      const separator = manual.view.state.doc.line(2).from;
      expect(separatorBoundaryTarget(manual.view.state, separator, "below")).toBe(4);
    } finally {
      manual.destroy();
    }
    const list = createHarness("甲\n\n- 乙", 0);
    try {
      const separator = list.view.state.doc.line(2).from;
      expect(separatorBoundaryTarget(list.view.state, separator, "below")).toBe(5);
    } finally {
      list.destroy();
    }
  });

  it("程序化空光标落在折叠行上时吸附：向前跳下一段首、向后回上一段末；选区端点不动", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      // 事务过滤器在 dispatch 收口处同步吸附：向后（3 → 2）回到上一段末。
      const back = view.state.update({ selection: EditorSelection.cursor(2) }).state;
      expect(back.selection.main.head).toBe(1);
      // 向前（1 → 2）跳到下一段首，避免「→ 落到折叠行又被弹回」的按键陷阱。
      const forward = back.update({ selection: EditorSelection.cursor(2) }).state;
      expect(forward.selection.main.head).toBe(3);
      // 纯函数同样可单独验证（空光标默认按上方段末）。
      expect(snapSelectionOffSeparators(forward, EditorSelection.single(2))?.main.head).toBe(1);
      // 非空选区的端点允许停在折叠行上（拖拽 / Shift 连按不被吸附打断）。
      expect(snapSelectionOffSeparators(forward, EditorSelection.single(0, 2))).toBeNull();
      // 手写空行（未折叠）保持可停靠。
      const manual = createHarness("甲\n\n\n乙", 0);
      try {
        const state = manual.view.state.update({ selection: EditorSelection.cursor(3) }).state;
        expect(snapSelectionOffSeparators(state)).toBeNull();
      } finally {
        manual.destroy();
      }
    } finally {
      destroy();
    }
  });

  it("选区插件在微任务里吸附：setSelection 落在折叠行上也不会让后续键入合并段落", async () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      view.dispatch({ selection: EditorSelection.cursor(2) });
      await Promise.resolve();
      expect(view.state.selection.main.head).toBe(1);
      view.dispatch({
        changes: { from: view.state.selection.main.from, insert: "X" },
        selection: EditorSelection.cursor(2),
        userEvent: "input.type",
      });
      expect(view.state.doc.toString()).toBe("甲X\n\n乙");
    } finally {
      destroy();
    }
  });

  it("文档变化把光标映射到折叠行上时同样吸附（粘贴 / 删除后折叠）", async () => {
    const { view, destroy } = createHarness("甲\n\n乙", 1);
    try {
      // 在段末插入换行：文档变成两个空行，光标被映射到新产生的折叠行（2），插件吸附到 1。
      view.dispatch({ changes: { from: 1, insert: "\n" } });
      await Promise.resolve();
      expect(view.state.doc.toString()).toBe("甲\n\n\n乙");
      expect(view.state.selection.main.head).toBe(1);
    } finally {
      destroy();
    }
  });

  it("鼠标按下折叠行：重定向到段边界并阻止默认落点", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 0);
    try {
      const line = lineElements(view).find((element) =>
        element.hasAttribute("data-md-paragraph-separator"),
      );
      expect(line).toBeDefined();
      // jsdom 的几何全为 0：按下点落在行框下半 → 下一段首行行首。
      line!.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: 10, clientY: 0 }),
      );
      expect(view.state.selection.main.head).toBe(3);
      expect(view.state.doc.toString()).toBe("甲\n\n乙");
    } finally {
      destroy();
    }
  });

  it("源码模式不吸附（真实空行照常可编辑）", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 0);
    try {
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      const state = view.state.update({ selection: EditorSelection.cursor(2) }).state;
      expect(snapSelectionOffSeparators(state)).toBeNull();
    } finally {
      destroy();
    }
  });
});

describe("段落分隔行：光标序列（真实按键）", () => {
  it("「乙」行首 ↑ 直接落到「甲」行末；「甲」行末 ↓ 直接落到「乙」行首", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      pressKey(view, "ArrowUp");
      expect(view.state.selection.main.head).toBe(1);
      pressKey(view, "ArrowDown");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("跨过折叠行后继续按 ↑ 进入上一行内容（不在分隔行停留）", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      pressKey(view, "ArrowUp");
      pressKey(view, "ArrowUp");
      expect(view.state.selection.main.head).toBe(0);
    } finally {
      destroy();
    }
  });

  it("引用内同样跨过 `>` 分隔行", () => {
    const { view, destroy } = createHarness("> 甲\n>\n> 乙", 8);
    try {
      pressKey(view, "ArrowUp");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("第二行及以后的手写空行仍可停靠（只在折叠行上跳过）", () => {
    const { view, destroy } = createHarness("甲\n\n\n乙", 0);
    try {
      const separators = paragraphSeparators(view.state).map((separator) => separator.position);
      expect(separators).toEqual([view.state.doc.line(2).from]);
      expect(separators).not.toContain(view.state.doc.line(3).from);
    } finally {
      destroy();
    }
  });
});

describe("文末空段：一次退格 / 删除撤掉尾部分隔", () => {
  it("Enter 后文末空行按一次 Backspace 即回到上一段末（一个事务、一次撤销回退）", () => {
    const { view, destroy } = createHarness("123", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(view.state.selection.main.head).toBe(5);
      const depthBefore = undoDepth(view.state);
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123");
      expect(view.state.selection.main.head).toBe(3);
      // 一个事务：撤销深度只 +1。
      expect(undoDepth(view.state) - depthBefore).toBe(1);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(view.state.selection.main.head).toBe(5);
    } finally {
      destroy();
    }
  });

  it("引用 / 列表 / 任务末段：退格与删除都一次删干净（不留下 marker 行或空行）", () => {
    const quote = createHarness("> 123\n>\n> ", 10);
    try {
      pressKey(quote.view, "Backspace");
      expect(quote.view.state.doc.toString()).toBe("> 123");
      expect(quote.view.state.selection.main.head).toBe(5);
      undo({
        state: quote.view.state,
        dispatch: (transaction) => quote.view.dispatch(transaction),
      });
      expect(quote.view.state.doc.toString()).toBe("> 123\n>\n> ");
    } finally {
      quote.destroy();
    }
    const quoteDelete = createHarness("> 123\n>\n> ", 5);
    try {
      pressKey(quoteDelete.view, "Delete");
      expect(quoteDelete.view.state.doc.toString()).toBe("> 123");
    } finally {
      quoteDelete.destroy();
    }
    const list = createHarness("- 123\n- ", 8);
    try {
      pressKey(list.view, "Backspace");
      expect(list.view.state.doc.toString()).toBe("- 123");
    } finally {
      list.destroy();
    }
    const listDelete = createHarness("- 123\n- ", 5);
    try {
      pressKey(listDelete.view, "Delete");
      expect(listDelete.view.state.doc.toString()).toBe("- 123");
    } finally {
      listDelete.destroy();
    }
    const task = createHarness("- [ ] 123\n- [ ] ", 16);
    try {
      pressKey(task.view, "Backspace");
      expect(task.view.state.doc.toString()).toBe("- [ ] 123");
    } finally {
      task.destroy();
    }
    const taskDelete = createHarness("- [ ] 123\n- [ ] ", 9);
    try {
      pressKey(taskDelete.view, "Delete");
      expect(taskDelete.view.state.doc.toString()).toBe("- [ ] 123");
    } finally {
      taskDelete.destroy();
    }
  });

  it("手写满行高空行仍按原生语义一次删一条（不越级并段）", () => {
    const { view, destroy } = createHarness("123\n\n\n", 6);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(view.state.selection.main.head).toBe(5);
    } finally {
      destroy();
    }
  });
});

describe("间隙空行：一次退格把这个间隙收干净（至少留一条分隔）", () => {
  it("1 条可见空行：只删光标这条，分隔行留下（两段绝不合并）", () => {
    const { view, destroy } = createHarness("123\n\n\n456", 5);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n456");
      expect(view.state.selection.main.head).toBe(3);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n\n456");
      expect(view.state.selection.main.head).toBe(5);
    } finally {
      destroy();
    }
  });

  it("2 条可见空行：删「光标这条 + 上方折叠分隔行」，仍留一条", () => {
    const { view, destroy } = createHarness("123\n\n\n\n456", 5);
    try {
      const depthBefore = undoDepth(view.state);
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n456");
      expect(view.state.selection.main.head).toBe(3);
      // 一个事务：一次撤销整体复原。
      expect(undoDepth(view.state) - depthBefore).toBe(1);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n\n\n456");
      expect(view.state.selection.main.head).toBe(5);
    } finally {
      destroy();
    }
  });

  it("3 条可见空行：同样只收掉两条，剩下两条空行", () => {
    const { view, destroy } = createHarness("123\n\n\n\n\n456", 5);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n\n456");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("引用内同类间隙：删两整行（含 `>` marker），竖线不断开", () => {
    const twoVisible = createHarness("> 123\n>\n>\n>\n> 456", 9);
    try {
      pressKey(twoVisible.view, "Backspace");
      expect(twoVisible.view.state.doc.toString()).toBe("> 123\n>\n> 456");
      expect(twoVisible.view.state.selection.main.head).toBe(5);
    } finally {
      twoVisible.destroy();
    }
    const oneVisible = createHarness("> 123\n>\n>\n> 456", 9);
    try {
      pressKey(oneVisible.view, "Backspace");
      expect(oneVisible.view.state.doc.toString()).toBe("> 123\n>\n> 456");
      expect(oneVisible.view.state.selection.main.head).toBe(5);
    } finally {
      oneVisible.destroy();
    }
  });

  it("列表 / 任务项旁的同类间隙：一次收干净", () => {
    const list = createHarness("- 123\n\n\n\n456", 7);
    try {
      pressKey(list.view, "Backspace");
      expect(list.view.state.doc.toString()).toBe("- 123\n\n456");
      expect(list.view.state.selection.main.head).toBe(5);
    } finally {
      list.destroy();
    }
    const task = createHarness("- [ ] 123\n\n\n\n456", 11);
    try {
      pressKey(task.view, "Backspace");
      expect(task.view.state.doc.toString()).toBe("- [ ] 123\n\n456");
      expect(task.view.state.selection.main.head).toBe(9);
    } finally {
      task.destroy();
    }
  });

  it("前向 Delete：可见空行上只删这一条，两条空行并成一条（不动上方分隔行、不并段）", () => {
    // 下方就是下一段：删掉光标这条空行，分隔行留下。
    const oneVisible = createHarness("123\n\n\n456", 5);
    try {
      pressKey(oneVisible.view, "Delete");
      expect(oneVisible.view.state.doc.toString()).toBe("123\n\n456");
      expect(oneVisible.view.state.selection.main.head).toBe(5);
    } finally {
      oneVisible.destroy();
    }
    // 下方还有空行：同样只删一条，不越级删两条。
    const twoVisible = createHarness("123\n\n\n\n456", 5);
    try {
      pressKey(twoVisible.view, "Delete");
      expect(twoVisible.view.state.doc.toString()).toBe("123\n\n\n456");
      expect(twoVisible.view.state.selection.main.head).toBe(5);
    } finally {
      twoVisible.destroy();
    }
    const threeVisible = createHarness("123\n\n\n\n\n456", 5);
    try {
      pressKey(threeVisible.view, "Delete");
      expect(threeVisible.view.state.doc.toString()).toBe("123\n\n\n\n456");
    } finally {
      threeVisible.destroy();
    }
    // 引用内：只删一条 `>` 空行，竖线不断开。
    const quote = createHarness("> 123\n>\n>\n>\n> 456", 9);
    try {
      pressKey(quote.view, "Delete");
      expect(quote.view.state.doc.toString()).toBe("> 123\n>\n>\n> 456");
    } finally {
      quote.destroy();
    }
    // 上一段末尾的 Delete 沿用既有「把下一段吸上来」，一次只动一个事务。
    const paragraphEnd = createHarness("123\n\n456", 3);
    try {
      pressKey(paragraphEnd.view, "Delete");
      expect(paragraphEnd.view.state.doc.toString()).toBe("123456");
    } finally {
      paragraphEnd.destroy();
    }
  });
});

describe("退格粒度不变量：一次退格 = 撤回一次分段操作写入的换行", () => {
  it("文末连按 3 次 Enter 再连按 3 次退格：每步正好少一次 Enter 的产物", () => {
    const { view, destroy } = createHarness("123", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(view.state.selection.main.head).toBe(5);
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n\n");
      expect(view.state.selection.main.head).toBe(6);
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n\n\n");
      expect(view.state.selection.main.head).toBe(7);

      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n\n");
      expect(view.state.selection.main.head).toBe(6);
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(view.state.selection.main.head).toBe(5);
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123");
      expect(view.state.selection.main.head).toBe(3);

      // 撤销整体回到三次 Enter 之后的状态（不残留中间态）。
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n\n\n");
      expect(view.state.selection.main.head).toBe(7);
    } finally {
      destroy();
    }
  });
});

describe("段落分隔行：段首 Backspace / 段末 Delete", () => {
  it("段首 Backspace 直接合并成一段连续文本（不留 \\n，也不留 \\n\\n），一次撤销回退", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("甲乙");
      expect(view.state.selection.main.head).toBe(1);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\n\n乙");
    } finally {
      destroy();
    }
  });

  it("段末 Delete 同理（一次事务合并两段）", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 1);
    try {
      pressKey(view, "Delete");
      expect(view.state.doc.toString()).toBe("甲乙");
      expect(view.state.selection.main.head).toBe(1);
    } finally {
      destroy();
    }
  });

  it("引用内合并保留引用前缀（> 甲 / > / > 乙 ⇒ > 甲乙）", () => {
    const { view, destroy } = createHarness("> 甲\n>\n> 乙", 8);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("> 甲乙");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("上一段以硬换行结尾时，合并按硬换行处理（保留一个换行）", () => {
    const { view, destroy } = createHarness("甲\\\n\n乙", 4);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("甲\\\n乙");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("跨容器边界不合并：引用后的正文段仍交回既有行为", () => {
    const { view, destroy } = createHarness("> 甲\n\n乙", 5);
    try {
      pressKey(view, "Backspace");
      // 只删掉分隔空行里的一个换行（既有语义），不把正文塞进引用段落。
      expect(view.state.doc.toString()).toBe("> 甲\n乙");
    } finally {
      destroy();
    }
  });

  it("列表项内部/列表后的正文段不合并（列表几何与语义不变）", () => {
    const { view, destroy } = createHarness("- 甲\n\n乙", 5);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("- 甲\n乙");
    } finally {
      destroy();
    }
  });
});

describe("Enter 在已有两段之间新建空段：临时分隔行", () => {
  it("普通段落：既有分隔行在 Enter 后就地按分隔行渲染；首字输入后与真实分隔行交接", () => {
    const { view, destroy } = createHarness("123\n\n456", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n\n\n456");
      expect(view.state.selection.main.head).toBe(5);
      // 解析器只看到一段间隙（三条空行），Enter 前那条既有分隔行按来源继续折叠。
      expect(separatorPositions(view)).toEqual([4, 6]);
      expect(separatorKinds(view)).toEqual([null, "paragraph", null, "paragraph", null]);

      typeText(view, "X");
      expect(view.state.doc.toString()).toBe("123\n\nX\n\n456");
      expect(view.state.selection.main.head).toBe(6);
      // 真实分隔行就位：与临时标记按行首去重，没有重复装饰。
      expect(separatorPositions(view)).toEqual([4, 7]);
      expect(separatorKinds(view)).toEqual([null, "paragraph", null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("临时分隔行不在光标序列里：↑ 一次跨过两条空行，不停在不可见行上", () => {
    const { view, destroy } = createHarness("123\n\n456", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.selection.main.head).toBe(5);
      pressKey(view, "ArrowUp");
      const upper = view.state.selection.main.head;
      expect(separatorPositions(view)).not.toContain(upper);
      expect(upper).toBeLessThan(4);
      pressKey(view, "ArrowDown");
      expect(view.state.selection.main.head).toBeGreaterThan(upper);
    } finally {
      destroy();
    }
  });

  it("旧文档的手写额外空行不扩大折叠范围：只临时标记既有分隔行", () => {
    const { view, destroy } = createHarness("123\n\n\n456", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n\n\n\n456");
      // 第 5 行是旧文档里手写的第二条空行：保持整行高、保持可停靠，不参与临时折叠。
      expect(separatorPositions(view)).toEqual([4, 6]);
      expect(separatorKinds(view)).toEqual([null, "paragraph", null, "paragraph", null, null]);
    } finally {
      destroy();
    }
  });

  it("引用内同型间隙：临时分隔行保留引用行的分隔装饰", () => {
    const { view, destroy } = createHarness("> 123\n>\n> 456", 5);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("> 123\n>\n> \n>\n> 456");
      expect(view.state.selection.main.head).toBe(10);
      expect(separatorPositions(view)).toEqual([6, 11]);
      expect(separatorKinds(view)).toEqual([null, "quote", null, "quote", null]);

      typeText(view, "X");
      expect(view.state.doc.toString()).toBe("> 123\n>\n> X\n>\n> 456");
      expect(separatorPositions(view)).toEqual([6, 12]);
      expect(separatorKinds(view)).toEqual([null, "quote", null, "quote", null]);
    } finally {
      destroy();
    }
  });

  it("文末空段不记录临时分隔行（没有既有分隔）", () => {
    const { view, destroy } = createHarness("123", 3);
    try {
      pressKey(view, "Enter");
      expect(view.state.doc.toString()).toBe("123\n\n");
      expect(separatorPositions(view)).toEqual([4]);
      expect(separatorKinds(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("Enter + Backspace 一次回到原文档；撤销/重做连同临时分隔行一起回退", () => {
    const { view, destroy } = createHarness("123\n\n456", 3);
    try {
      pressKey(view, "Enter");
      const depth = undoDepth(view.state);
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("123\n\n456");
      expect(view.state.selection.main.head).toBe(3);
      expect(undoDepth(view.state) - depth).toBe(1);
      expect(separatorPositions(view)).toEqual([4]);

      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n\n\n456");
      expect(view.state.selection.main.head).toBe(5);
      expect(separatorPositions(view)).toEqual([4, 6]);

      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n456");
      expect(separatorPositions(view)).toEqual([4]);
    } finally {
      destroy();
    }
  });

  it("首字输入后撤销/重做：源码、光标与临时分隔行一致", () => {
    const { view, destroy } = createHarness("123\n\n456", 3);
    try {
      pressKey(view, "Enter");
      typeText(view, "X");
      expect(view.state.doc.toString()).toBe("123\n\nX\n\n456");
      expect(view.state.selection.main.head).toBe(6);

      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\n\n\n456");
      expect(view.state.selection.main.head).toBe(5);
      expect(separatorPositions(view)).toEqual([4, 6]);

      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("123\n\nX\n\n456");
      expect(view.state.selection.main.head).toBe(6);
      expect(separatorPositions(view)).toEqual([4, 7]);
    } finally {
      destroy();
    }
  });
});

describe("分隔行纵向落点：段边界规则只适用于真正非空正文边界", () => {
  it("段首 ↑ → 前段末、段末 ↓ → 后段首：边界落点不注入字符长度 / 像素列", () => {
    const { view, destroy } = createHarness("甲\n\n乙", 3);
    try {
      // 段首 ↑：原生第一步停在折叠行上，落点是「甲」行内某处；边界规则改写成行末，
      // 像素目标列原样带走。
      const up = separatorVerticalTarget(
        view.state,
        EditorSelection.cursor(3),
        {
          stepped: EditorSelection.cursor(2, 1, undefined, 42),
          landing: EditorSelection.cursor(0, 1, undefined, 42),
        },
        "backward",
        separatorLineSet(view.state),
      );
      expect(up?.head).toBe(1);
      // 段边界是字符锚点：不复用原生落点的字符长度当像素列，也不带像素目标列。
      expect(up?.goalColumn).toBeUndefined();
      // 段末 ↓：改写成「乙」的内容起点，同样只给字符位置。
      const down = separatorVerticalTarget(
        view.state.update({ selection: EditorSelection.cursor(1) }).state,
        EditorSelection.cursor(1),
        {
          stepped: EditorSelection.cursor(2, 1, undefined, 42),
          landing: EditorSelection.cursor(3, 1, undefined, 42),
        },
        "forward",
        separatorLineSet(view.state),
      );
      expect(down?.head).toBe(3);
      expect(down?.goalColumn).toBeUndefined();
    } finally {
      destroy();
    }
  });

  it("非边界跨过分隔行：直接沿用原生落点（像素目标列 / assoc 全部保留）", () => {
    const { view, destroy } = createHarness("MMMM\n\niiii", 2);
    try {
      const landing = EditorSelection.cursor(8, -1, undefined, 42);
      const target = separatorVerticalTarget(
        view.state,
        EditorSelection.cursor(2),
        { stepped: EditorSelection.cursor(5, -1, undefined, 42), landing },
        "forward",
        separatorLineSet(view.state),
      );
      expect(target).toBe(landing);
    } finally {
      destroy();
    }
  });

  it("手写可停靠的空行不是段落边界：↑ 不触发「前段末」，目标列不被重置", () => {
    const { view, destroy } = createHarness("甲\n\n\n乙", 3);
    try {
      const landing = EditorSelection.cursor(0, 1, undefined, 42);
      const target = separatorVerticalTarget(
        view.state,
        EditorSelection.cursor(3),
        { stepped: EditorSelection.cursor(2, 1, undefined, 42), landing },
        "backward",
        separatorLineSet(view.state),
      );
      expect(target).toBe(landing);
    } finally {
      destroy();
    }
  });

  it("原生命令没跨逻辑行（软折行内部移动）时不接管：旁有分隔行也保留行内方向键", () => {
    const { view, destroy } = createHarness("甲乙丙\n\n丁", 0);
    try {
      const sameLine = EditorSelection.cursor(2, 1, undefined, 42);
      expect(
        separatorVerticalTarget(
          view.state,
          EditorSelection.cursor(0),
          { stepped: sameLine, landing: sameLine },
          "forward",
          separatorLineSet(view.state),
        ),
      ).toBeNull();
      // 没跨过分隔行（普通软换行）同样交回原生。
      const inline = createHarness("甲乙\n丙", 0);
      try {
        const across = EditorSelection.cursor(3, 1, undefined, 42);
        expect(
          separatorVerticalTarget(
            inline.view.state,
            EditorSelection.cursor(0),
            { stepped: across, landing: across },
            "forward",
            separatorLineSet(inline.view.state),
          ),
        ).toBeNull();
      } finally {
        inline.destroy();
      }
    } finally {
      destroy();
    }
  });
});
