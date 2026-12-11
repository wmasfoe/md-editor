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
  separatorBoundaryTarget,
  snapSelectionOffSeparators,
} from "../../src/wysiwyg/editing/paragraph-separator.ts";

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
