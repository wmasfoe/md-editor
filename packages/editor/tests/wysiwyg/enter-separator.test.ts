// @vitest-environment jsdom
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { defaultKeymap, history, redo, undo } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  generatedEnterSeparators,
  separatorPosition,
} from "../../src/wysiwyg/editing/enter-separator.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField, setEditorModeEffect } from "../../src/mode.ts";
import { createWysiwygProjectionExtensions } from "../../src/wysiwyg/index.ts";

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
  view.focus();
  return {
    view,
    destroy() {
      view.destroy();
      dom.remove();
    },
  };
}

function pressEnter(view: EditorView): void {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
}

function lineElements(view: EditorView): HTMLElement[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
}

function separatorAttributes(view: EditorView): (string | null)[] {
  return lineElements(view).map((line) => line.getAttribute("data-md-enter-separator"));
}

describe("Enter 生成分隔行的精确标记与显示", () => {
  it("普通新段：只标记本次生成的语法分隔行，光标行与既有空行不标记", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("甲\n\n");
      const lines = lineElements(view);
      expect(lines.map((line) => line.textContent)).toEqual(["甲", "", ""]);
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      // 显示只引用既有 token：宿主未提供时回落到正文行高，不写死数值。
      expect(lines[1].getAttribute("style")).toContain("--theme-editor-paragraph-spacing");
      expect(lines[1].getAttribute("style")).toContain("--theme-editor-line-height");
    } finally {
      destroy();
    }
  });

  it("旧文档 / 已有空行不被装饰（不按形状猜）", () => {
    const doc = "甲\n\n乙\n\n\n丙";
    const { view, destroy } = createHarness(doc, 0);
    try {
      expect(view.state.doc.toString()).toBe(doc);
      expect(separatorAttributes(view)).toEqual([null, null, null, null, null, null]);
    } finally {
      destroy();
    }
  });

  it("引用内新段落：`>` 分隔行按引用分隔行标记，保留引用行 class（竖线/底色沿用既有）", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n>\n> ");
      const lines = lineElements(view);
      expect(separatorAttributes(view)).toEqual([null, "quote", null]);
      expect(lines[1].classList.contains("cm-md-block-line--quote")).toBe(true);
    } finally {
      destroy();
    }
  });

  it("退出引用到正文：分隔行是普通段落分隔，不带引用 class（不延长已退出的竖线）", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      pressEnter(view);
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n\n");
      const lines = lineElements(view);
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      expect(lines[1].classList.contains("cm-md-block-line--quote")).toBe(false);
    } finally {
      destroy();
    }
  });

  it("列表 / 列表内的生成行不附加段落间距装饰", () => {
    const list = createHarness("- 甲", 3);
    try {
      pressEnter(list.view);
      expect(list.view.state.doc.toString()).toBe("- 甲\n- ");
      expect(separatorAttributes(list.view).every((value) => value === null)).toBe(true);
    } finally {
      list.destroy();
    }
    const inItem = createHarness("- > 甲", 5);
    try {
      pressEnter(inItem.view);
      expect(inItem.view.state.doc.toString()).toBe("- > 甲\n  >\n  > ");
      expect(separatorAttributes(inItem.view).every((value) => value === null)).toBe(true);
    } finally {
      inItem.destroy();
    }
  });

  it("在分隔行写入内容后标记清除；源码模式只显示真实行，往返后恢复", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      // 只移动光标不影响标记。
      view.dispatch({ selection: EditorSelection.cursor(2), userEvent: "select" });
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      // 在分隔行写入内容 ⇒ 标记清除。
      view.dispatch({
        changes: { from: 2, insert: "X" },
        selection: EditorSelection.cursor(3),
        userEvent: "input.type",
      });
      expect(view.state.doc.toString()).toBe("甲\nX\n");
      expect(separatorAttributes(view)).toEqual([null, null, null]);
      // 撤销这次键入：分隔行恢复为空行 ⇒ 旧装饰恢复（可逆 remove 效应）；
      // 重做键入：行又有内容 ⇒ 装饰消失。
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\nX\n");
      expect(separatorAttributes(view)).toEqual([null, null, null]);
    } finally {
      destroy();
    }
  });

  it("撤销/重做 Enter：文档回退后装饰隐藏，重做后恢复", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲");
      expect(separatorAttributes(view).every((value) => value === null)).toBe(true);
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("源码模式不显示装饰（真实行照常），切回 WYSIWYG 恢复", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(separatorAttributes(view).every((value) => value === null)).toBe(true);
      view.dispatch({ effects: setEditorModeEffect.of("wysiwyg") });
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("退出引用的撤销恢复旧 quote 装饰，重做恢复退出后的普通装饰", () => {
    const { view, destroy } = createHarness("> 甲", 3);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n>\n> ");
      expect(separatorAttributes(view)).toEqual([null, "quote", null]);
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("> 甲\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("> 甲\n>\n> ");
      expect(separatorAttributes(view)).toEqual([null, "quote", null]);
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("> 甲\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("回到上一段行末键入：装饰保留并跟随真实的分隔行起点", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      expect(view.state.doc.toString()).toBe("甲\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      // 回到上一段行末（原来的插入点）键入：文本属于上一段，分隔行右移到真实行首。
      view.dispatch({
        changes: { from: 1, insert: "丙" },
        selection: EditorSelection.cursor(2),
        userEvent: "input.type",
      });
      expect(view.state.doc.toString()).toBe("甲丙\n\n");
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      expect(generatedEnterSeparators(view.state).map(separatorPosition)).toEqual([3]);
    } finally {
      destroy();
    }
  });

  it("文首 / 文尾非邻接粘贴与输入只映射标记，不全局清空", () => {
    const doc = "existing\n\n正文";
    const { view, destroy } = createHarness(doc, doc.length);
    try {
      pressEnter(view);
      expect(separatorAttributes(view)).toEqual([null, null, null, "paragraph", null]);
      // 文首粘贴 7 个字符：分隔行从 13 映射到 20，装饰仍在。
      view.dispatch({
        changes: { from: 0, insert: "prefix " },
        selection: EditorSelection.cursor(7),
        userEvent: "input.paste",
      });
      expect(view.state.doc.toString()).toBe("prefix existing\n\n正文\n\n");
      expect(separatorAttributes(view).filter((value) => value !== null)).toEqual(["paragraph"]);
      expect(separatorAttributes(view).lastIndexOf("paragraph")).toBe(3);
      // 文尾输入同样不命中分隔行。
      view.dispatch({
        changes: { from: view.state.doc.length, insert: "尾" },
        selection: EditorSelection.cursor(view.state.doc.length + 1),
        userEvent: "input.type",
      });
      expect(separatorAttributes(view).filter((value) => value !== null)).toEqual(["paragraph"]);
    } finally {
      destroy();
    }
  });

  it("粘贴覆盖分隔行则移除该标记；撤销粘贴后旧装饰恢复", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
      view.dispatch({
        changes: { from: 2, to: 3, insert: "覆盖" },
        selection: EditorSelection.cursor(4),
        userEvent: "input.paste",
      });
      expect(separatorAttributes(view).every((value) => value === null)).toBe(true);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(separatorAttributes(view)).toEqual([null, "paragraph", null]);
    } finally {
      destroy();
    }
  });

  it("撤销 Enter 后手工输入外观相同的空行不会复活标记", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲");
      // 手工制造同样的「段落 + 空行」（非结构命令，无标记效应）。
      view.dispatch({
        changes: { from: 1, insert: "\n\n" },
        selection: EditorSelection.cursor(3),
        userEvent: "input.type",
      });
      expect(view.state.doc.toString()).toBe("甲\n\n");
      expect(separatorAttributes(view).every((value) => value === null)).toBe(true);
    } finally {
      destroy();
    }
  });

  it("粘贴 / 整篇替换清空所有标记", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressEnter(view);
      view.dispatch({
        changes: { from: 2, insert: "Z" },
        selection: EditorSelection.cursor(3),
        userEvent: "input.paste",
        annotations: Transaction.addToHistory.of(false),
      });
      expect(separatorAttributes(view).every((value) => value === null)).toBe(true);
    } finally {
      destroy();
    }
  });
});
