// @vitest-environment jsdom
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { defaultKeymap, history, redo, undo } from "@codemirror/commands";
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
  canonicalizeHardBreakSelection,
  danglingTrackedHardBreaks,
  hardBreakRanges,
  normalizeTrackedHardBreaks,
  restoreHardBreaksInPastedText,
  trackedHardBreakMarks,
} from "../../src/wysiwyg/editing/hard-break.ts";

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

function lineTexts(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map(
    (line) => line.textContent ?? "",
  );
}

/** 模拟一次键入（走 CodeMirror 的 inputHandler 链，和浏览器输入同一条路径）。 */
function simulateTyping(view: EditorView, from: number, text: string): boolean {
  const handlers = view.state.facet(EditorView.inputHandler);
  return handlers.some((handler) =>
    handler(view, from, from, text, () => view.state.update({ changes: { from, insert: text } })),
  );
}

function serializeClipboard(view: EditorView): string {
  const raw = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
  return view.state
    .facet(EditorView.clipboardOutputFilter)
    .reduce((text, filter) => filter(text, view.state), raw);
}

function filterPasted(view: EditorView, text: string): string {
  return view.state
    .facet(EditorView.clipboardInputFilter)
    .reduce((value, filter) => filter(value, view.state), text);
}

describe("正文 Shift+Enter：CommonMark 硬换行", () => {
  it("写入反斜杠 + 换行；反斜杠在所见即所得里不可见", () => {
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressKey(view, "Enter", true);
      expect(view.state.doc.toString()).toBe("甲\\\n");
      expect(view.state.selection.main.head).toBe(3);
      expect(lineTexts(view)[0]).toBe("甲");
      expect(hardBreakRanges(view.state, 0, view.state.doc.length)).toEqual([{ from: 1, to: 2 }]);
    } finally {
      destroy();
    }
  });

  it("所见即所得里**始终不披露**反斜杠：光标进入该行也不出现标记元素", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 3);
    try {
      // 光标在下一行：上一行的反斜杠隐藏。
      expect(lineTexts(view)[0]).toBe("甲");
      // 光标进入该行：仍然不披露（属主口径：用户不该看见自动生成的字符）。
      view.dispatch({ selection: EditorSelection.cursor(0) });
      expect(lineTexts(view)[0]).toBe("甲");
      expect(view.contentDOM.querySelector(".cm-md-hard-break-marker")).toBeNull();
      expect(view.contentDOM.querySelector("[class*='hard-break']")).toBeNull();
      // 源码字节不变，源码模式照常显示。
      expect(view.state.doc.toString()).toBe("甲\\\n乙");
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(lineTexts(view)[0]).toBe("甲\\");
    } finally {
      destroy();
    }
  });

  it("引用 / 列表项 / 任务项内同样写硬换行并隐藏反斜杠", () => {
    const quote = createHarness("> 甲", 3);
    try {
      pressKey(quote.view, "Enter", true);
      expect(quote.view.state.doc.toString()).toBe("> 甲\\\n> ");
      // 引用 marker 与硬换行反斜杠都在所见即所得里隐藏。
      expect(lineTexts(quote.view)[0]).toBe("甲");
    } finally {
      quote.destroy();
    }
    const list = createHarness("- 甲", 3);
    try {
      pressKey(list.view, "Enter", true);
      expect(list.view.state.doc.toString()).toBe("- 甲\\\n  ");
    } finally {
      list.destroy();
    }
    const task = createHarness("- [ ] 甲", 7);
    try {
      pressKey(task.view, "Enter", true);
      expect(task.view.state.doc.toString()).toBe("- [ ] 甲\\\n      ");
    } finally {
      task.destroy();
    }
  });

  it("源码模式照常显示反斜杠", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 0);
    try {
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(lineTexts(view)[0]).toBe("甲\\");
    } finally {
      destroy();
    }
  });

  it("行尾两空格的硬换行保持既有行为（不改写字节）", () => {
    const doc = "甲  \n乙";
    const { view, destroy } = createHarness(doc, 0);
    try {
      expect(lineTexts(view)[0]).toBe("甲  ");
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      destroy();
    }
  });
});

describe("段末悬空反斜杠：只回收本编辑器写入的标记（持久化 / 导出前）", () => {
  it("Shift+Enter 在段末写下的标记会被回收（可撤销），撤销后标记恢复", () => {
    // `甲` + Shift+Enter：段落到此结束，反斜杠在 CommonMark 里是字面字符（错误产物）。
    const { view, destroy } = createHarness("甲", 1);
    try {
      pressKey(view, "Enter", true);
      expect(view.state.doc.toString()).toBe("甲\\\n");
      expect(trackedHardBreakMarks(view.state)).toHaveLength(1);
      expect(danglingTrackedHardBreaks(view.state)).toEqual([1]);
      expect(normalizeTrackedHardBreaks(view)).toBe(true);
      expect(view.state.doc.toString()).toBe("甲\n");
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\\\n");
      expect(danglingTrackedHardBreaks(view.state)).toEqual([1]);
    } finally {
      destroy();
    }
  });

  it("用户手写的行尾反斜杠是内容：一个字节都不动（路径 / 标题 / 列表 / 引用）", () => {
    for (const doc of ["路径 D:\\", "路径 D:\\\n\n乙", "# 标题\\", "- 项目\\", "> 引用 C:\\"]) {
      const { view, destroy } = createHarness(doc, 0);
      try {
        expect(trackedHardBreakMarks(view.state)).toHaveLength(0);
        expect(danglingTrackedHardBreaks(view.state)).toEqual([]);
        expect(normalizeTrackedHardBreaks(view)).toBe(false);
        expect(view.state.doc.toString()).toBe(doc);
      } finally {
        destroy();
      }
    }
  });

  it("真正的硬换行（HardBreak 节点）不在回收集合里；代码块里的反斜杠同样不动", () => {
    const real = createHarness("甲\\\n乙", 3);
    try {
      expect(danglingTrackedHardBreaks(real.view.state)).toEqual([]);
      expect(normalizeTrackedHardBreaks(real.view)).toBe(false);
      expect(real.view.state.doc.toString()).toBe("甲\\\n乙");
    } finally {
      real.destroy();
    }
    const code = createHarness("```\ncode\\\n```\n", 0);
    try {
      expect(normalizeTrackedHardBreaks(code.view)).toBe(false);
      expect(code.view.state.doc.toString()).toBe("```\ncode\\\n```\n");
    } finally {
      code.destroy();
    }
  });

  it("用户手写的段末反斜杠在所见即所得里保持可见；只有本编辑器写入的标记才隐藏", () => {
    const typed = createHarness("路径 D:\\\n\n乙", 0);
    try {
      // 用户内容：照常显示（不被当作硬换行标记隐藏）。
      expect(lineTexts(typed.view)[0]).toBe("路径 D:\\");
    } finally {
      typed.destroy();
    }
    const marker = createHarness("甲", 1);
    try {
      pressKey(marker.view, "Enter", true);
      expect(lineTexts(marker.view)[0]).toBe("甲");
      expect(hardBreakRanges(marker.view.state, 0, marker.view.state.doc.length)).toEqual([
        { from: 1, to: 2 },
      ]);
    } finally {
      marker.destroy();
    }
  });
});

describe("硬换行的光标跨越（真实按键）", () => {
  it("← 从下一行行首跨过反斜杠到上一行末；再按 ← 进入上一行内容", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 3);
    try {
      pressKey(view, "ArrowLeft");
      expect(view.state.selection.main.head).toBe(1);
      pressKey(view, "ArrowLeft");
      expect(view.state.selection.main.head).toBe(0);
    } finally {
      destroy();
    }
  });

  it("→ 从行末跨过硬换行到下一行行首（必然经过反斜杠，但不停靠）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 1);
    try {
      pressKey(view, "ArrowRight");
      expect(view.state.selection.main.head).toBe(3);
    } finally {
      destroy();
    }
  });

  it("行首 Backspace 删除整个硬换行（含反斜杠），一次撤销回退", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 3);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("甲乙");
      // 一次退格撤掉整个硬换行：不残留反斜杠、不留半截换行。
      expect(view.state.doc.toString()).not.toContain("\\");
      expect(view.state.doc.toString()).not.toContain("\n");
      expect(view.state.selection.main.head).toBe(1);
      undo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲\\\n乙");
      redo({ state: view.state, dispatch: (transaction) => view.dispatch(transaction) });
      expect(view.state.doc.toString()).toBe("甲乙");
    } finally {
      destroy();
    }
  });

  it("引用 / 列表续行的行首 Backspace 删除整个硬换行（含不可见前缀）", () => {
    const quote = createHarness("> 甲\\\n> 乙", 7);
    try {
      pressKey(quote.view, "Backspace");
      expect(quote.view.state.doc.toString()).toBe("> 甲乙");
      expect(quote.view.state.selection.main.head).toBe(3);
    } finally {
      quote.destroy();
    }
    const list = createHarness("- 甲\\\n  乙", 7);
    try {
      pressKey(list.view, "Backspace");
      expect(list.view.state.doc.toString()).toBe("- 甲乙");
      expect(list.view.state.selection.main.head).toBe(3);
    } finally {
      list.destroy();
    }
  });

  it("行尾已带硬换行时再按 Shift+Enter 生成新的硬换行，不会写成两个反斜杠", () => {
    // head=2 是「反斜杠之后、换行之前」的行末非规范落点（例如按 End 之后）。
    const { view, destroy } = createHarness("甲\\\n乙", 2);
    try {
      pressKey(view, "Enter", true);
      expect(view.state.doc.toString()).toBe("甲\\\n\\\n乙");
    } finally {
      destroy();
    }
    const lineEnd = createHarness("甲\\\n乙", 3);
    try {
      pressKey(lineEnd.view, "Enter", true);
      expect(lineEnd.view.state.doc.toString()).toBe("甲\\\n\\\n乙");
    } finally {
      lineEnd.destroy();
    }
  });

  it("行末 Backspace 只删反斜杠（保留换行，视觉不跳动）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 1);
    try {
      pressKey(view, "Backspace");
      expect(view.state.doc.toString()).toBe("甲\n乙");
    } finally {
      destroy();
    }
  });

  it("行末 Delete 删除整个硬换行（不给下一行首字符留下转义反斜杠）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 1);
    try {
      pressKey(view, "Delete");
      expect(view.state.doc.toString()).toBe("甲乙");
      expect(view.state.selection.main.head).toBe(1);
    } finally {
      destroy();
    }
  });

  it("粘贴 / 拖放前把行末落点收敛到反斜杠之前（不会被转义）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 2);
    try {
      canonicalizeHardBreakSelection(view);
      expect(view.state.selection.main.head).toBe(1);
      // 已在规范落点或普通位置时不产生额外事务。
      const before = view.state;
      canonicalizeHardBreakSelection(view);
      expect(view.state).toBe(before);
    } finally {
      destroy();
    }
  });

  it("行尾键入收敛到反斜杠之前（不会把标记变成字面文本）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 2);
    try {
      expect(simulateTyping(view, 2, "丙")).toBe(true);
      expect(view.state.doc.toString()).toBe("甲丙\\\n乙");
    } finally {
      destroy();
    }
  });
});

describe("硬换行的剪贴板往返", () => {
  it("复制跨硬换行的文本得到纯文本两行（不带反斜杠）", () => {
    const { view, destroy } = createHarness("甲\\\n乙", 0);
    try {
      view.dispatch({ selection: EditorSelection.range(0, 4) });
      expect(serializeClipboard(view)).toBe("甲\n乙");
    } finally {
      destroy();
    }
  });

  it("代码块里的反斜杠换行不被剥离（字面内容）", () => {
    const { view, destroy } = createHarness("```\n甲\\\n```", 0);
    try {
      view.dispatch({ selection: EditorSelection.range(0, view.state.doc.length) });
      expect(serializeClipboard(view)).toContain("甲\\");
    } finally {
      destroy();
    }
  });

  it("粘贴把单个换行还原成硬换行，段落空行保持原样", () => {
    const { view, destroy } = createHarness("", 0);
    try {
      expect(filterPasted(view, "甲\n乙")).toBe("甲\\\n乙");
      expect(filterPasted(view, "甲\n\n乙")).toBe("甲\n\n乙");
      expect(filterPasted(view, "甲\\\n乙")).toBe("甲\\\n乙");
      expect(restoreHardBreaksInPastedText("甲\r\n乙")).toBe("甲\\\n乙");
    } finally {
      destroy();
    }
  });

  it("源码模式下粘贴不还原硬换行", () => {
    const { view, destroy } = createHarness("", 0);
    try {
      view.dispatch({ effects: setEditorModeEffect.of("source") });
      expect(filterPasted(view, "甲\n乙")).toBe("甲\n乙");
    } finally {
      destroy();
    }
  });
});
