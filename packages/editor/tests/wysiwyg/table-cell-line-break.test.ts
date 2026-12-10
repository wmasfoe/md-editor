// @vitest-environment jsdom
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { beforeAll, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  extractCellEditorText,
  hasUncommittedCellInput,
} from "../../src/wysiwyg/widgets/table/commit.ts";
import { TableGridWidget } from "../../src/wysiwyg/widgets/table/table-widget.ts";
import {
  CELL_CARET_ANCHOR_CLASS,
  CELL_CARET_PLACEHOLDER_ATTRIBUTE,
  insertCellLineBreak,
  insertCellPlainText,
  setCellEditorText,
} from "../../src/wysiwyg/widgets/table/dom.ts";

beforeAll(() => {
  preloadOptionalModules();
});

function createCell(): { cell: HTMLElement; editor: HTMLElement } {
  const cell = document.createElement("td");
  cell.className = "cm-md-table-widget__cell";
  const editor = document.createElement("div");
  editor.className = "cm-md-table-widget__cell-editor";
  editor.contentEditable = "plaintext-only";
  cell.append(editor);
  document.body.append(cell);
  return { cell, editor };
}

function createTableState(doc: string) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(0),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
    ],
  });
  const dom = document.createElement("div");
  document.body.append(dom);
  const view = {
    dom,
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    focus() {},
  } as unknown as EditorView;
  const record = state.field(markdownRangeIndexField).byKind("table")[0];
  return { view, recordId: record.id, dom };
}

describe("GFM 表格单元格内换行（Shift+Enter → 内联 <br>）", () => {
  it("把源码里的 <br> 渲染成真实换行，其它文本原样", () => {
    const { editor } = createCell();
    setCellEditorText(editor, "上<br>下");
    expect(editor.childNodes).toHaveLength(3);
    expect(editor.childNodes[1].nodeName).toBe("BR");
    expect(editor.textContent).toBe("上下");
  });

  it("提交抽取把换行元素回收成一条物理行里的 <br>", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上<br>下");
    expect(extractCellEditorText(cell)).toBe("上<br>下");
  });

  it("粘贴 / 输入法带入的换行被压成空格，不写出第二条物理行", () => {
    const { cell, editor } = createCell();
    editor.textContent = "上\n下";
    expect(extractCellEditorText(cell)).toBe("上 下");
  });

  it("光标处插入换行，抽取结果是 <br> 且保持单物理行", () => {
    const { cell, editor } = createCell();
    editor.textContent = "上下";
    const range = document.createRange();
    range.setStart(editor.firstChild!, 1);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    insertCellLineBreak(editor);

    expect(editor.querySelectorAll("br")).toHaveLength(1);
    expect(extractCellEditorText(cell)).toBe("上<br>下");
  });

  it("代码跨度 / 转义 / 链接目的地里的 <br> 是字面文本，不渲染为换行、不改写", () => {
    for (const source of ["`a<br>b`", "a\\<br>b", "[link](<br>)"]) {
      const { cell, editor } = createCell();
      setCellEditorText(editor, source);
      expect(editor.querySelectorAll("br")).toHaveLength(0);
      expect(editor.textContent).toBe(source);
      expect(extractCellEditorText(cell)).toBe(source);
    }
  });

  it("真实换行保留原始拼写；编辑相邻文字不会把 <br /> 改写成 <br>", () => {
    const doc = "| A |\n| --- |\n| 上<br />下 |";
    const table = createTableState(doc);
    const value = {
      recordId: table.recordId,
      selected: false,
      headerCells: ["A"],
      bodyRows: [["上<br />下"]],
      alignments: ["none" as const],
      diagnostics: null,
    };
    const widget = new TableGridWidget(value);
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const editor = dom.querySelector<HTMLElement>(
        'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      // 模拟在相邻文字处输入：文本节点改变，换行标记保持原拼写。
      editor.prepend(document.createTextNode("前"));
      const cell = editor.closest("td")!;
      expect(extractCellEditorText(cell)).toBe("前上<br />下");
    } finally {
      dom.remove();
    }
  });

  it("大写字面拼写 <BR> 也按真实换行显示并保留原字节", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上<BR>下");
    expect(editor.querySelectorAll("br")).toHaveLength(1);
    expect(extractCellEditorText(cell)).toBe("上<BR>下");
  });

  it("Shift+Enter 后在锚点内粘贴 A\u200bB：只剔除占位，用户零宽空格保留", () => {
    const { cell, editor } = createCell();
    editor.textContent = "一";
    const range = document.createRange();
    range.setStart(editor.firstChild!, 1);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    insertCellLineBreak(editor);
    // 占位是专用元素（非用户字符），落点是其后的空文本节点。
    const anchor = editor.querySelector(`.${CELL_CARET_ANCHOR_CLASS}`)!;
    expect(anchor.querySelector(`[${CELL_CARET_PLACEHOLDER_ATTRIBUTE}]`)).not.toBeNull();
    expect(selection.anchorNode?.nodeType).toBe(3);
    expect((selection.anchorNode as Text).data).toBe("");

    insertCellPlainText(editor, "A\u200bB");
    expect(extractCellEditorText(cell)).toBe("一<br>A\u200bB");
    // 用户字符在锚点元素内部也完整保留。
    expect(anchor.textContent).toContain("A\u200bB");
  });

  it("在锚点内首字就是用户自己的零宽空格也保留", () => {
    const { cell, editor } = createCell();
    editor.textContent = "一";
    const range = document.createRange();
    range.setStart(editor.firstChild!, 1);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    insertCellLineBreak(editor);
    insertCellPlainText(editor, "\u200b");
    expect(extractCellEditorText(cell)).toBe("一<br>\u200b");
  });

  it("用户自己输入的零宽空格保留；只有我们插入的光标锚点被忽略", () => {
    const { cell, editor } = createCell();
    editor.textContent = "a\u200bb";
    expect(extractCellEditorText(cell)).toBe("a\u200bb");
  });

  it("浏览器 filler <br>（无内部标记）不写入源码", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上");
    editor.append(document.createElement("br"));
    expect(extractCellEditorText(cell)).toBe("上");
  });

  it("块级粘贴 DOM 以空格保留分隔，不把多块拼成一段", () => {
    const { cell, editor } = createCell();
    const first = document.createElement("div");
    first.textContent = "a";
    const second = document.createElement("div");
    second.textContent = "b";
    editor.replaceChildren(first, second);
    expect(extractCellEditorText(cell)).toBe("a b");
  });

  it("未编辑的 <br /> 不触发重写（零字节变更）", () => {
    const doc = "| A |\n| --- |\n| 上<br />下 |";
    const table = createTableState(doc);
    const value = {
      recordId: table.recordId,
      selected: false,
      headerCells: ["A"],
      bodyRows: [["上<br />下"]],
      alignments: ["none" as const],
      diagnostics: null,
    };
    const widget = new TableGridWidget(value);
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const editor = dom.querySelector<HTMLElement>(
        'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      const cell = editor.closest("td")!;
      // 未编辑时保留源码原拼写 `<br />`，零字节变更。
      expect(extractCellEditorText(cell)).toBe("上<br />下");
      expect(hasUncommittedCellInput(cell, value)).toBe(false);
    } finally {
      dom.remove();
    }
  });

  it("单元格 Ctrl/Cmd/Alt+Enter 沿用既有行为（等同 Enter），不插 <br>；Ctrl+Shift+Enter 也不走软换行", () => {
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { ctrlKey: true, shiftKey: true },
    ]) {
      const table = createTableState("| A | B |\n| --- | --- |\n| 上 | 2 |\n| 3 | 4 |");
      const widget = new TableGridWidget({
        recordId: table.recordId,
        selected: false,
        headerCells: ["A", "B"],
        bodyRows: [
          ["上", "2"],
          ["3", "4"],
        ],
        alignments: ["none", "none"],
        diagnostics: null,
      });
      const dom = widget.toDOM(table.view) as HTMLElement;
      document.body.append(dom);
      try {
        const editor = dom.querySelector<HTMLElement>(
          'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
        )!;
        editor.focus();
        editor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
        expect(dom.querySelectorAll("br")).toHaveLength(0);
        expect(table.view.state.doc.toString()).toBe(
          "| A | B |\n| --- | --- |\n| 上 | 2 |\n| 3 | 4 |",
        );
      } finally {
        dom.remove();
      }
    }
  });

  it("范围内复制 TSV：真实换行输出空格，代码里的字面 <br> 原样保留", () => {
    const doc = "| A | B |\n| --- | --- |\n| `a<br>b`<br>下 | 2 |";
    const table = createTableState(doc);
    const widget = new TableGridWidget({
      recordId: table.recordId,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["`a<br>b`<br>下", "2"]],
      alignments: ["none", "none"],
      diagnostics: null,
    });
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const cells = [...dom.querySelectorAll<HTMLElement>("td.cm-md-table-widget__cell")];
      for (const cell of cells) {
        cell.classList.add("cm-md-table-widget__cell--range-selected");
      }
      let copied = "";
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { setData: (_type: string, value: string) => (copied = value) },
      });
      dom.dispatchEvent(event);
      expect(copied).toBe("`a<br>b` 下\t2");
      expect(copied.split("\n")).toHaveLength(1);
    } finally {
      dom.remove();
    }
  });

  it("范围内复制 TSV：单元格内部 <br> 不额外占行、不泄漏锚点", () => {
    const doc = "| A | B |\n| --- | --- |\n| 上<br>下 | 2 |";
    const table = createTableState(doc);
    const widget = new TableGridWidget({
      recordId: table.recordId,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["上<br>下", "2"]],
      alignments: ["none", "none"],
      diagnostics: null,
    });
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const cells = [...dom.querySelectorAll<HTMLElement>("td.cm-md-table-widget__cell")];
      for (const cell of cells) {
        cell.classList.add("cm-md-table-widget__cell--range-selected");
      }
      let copied = "";
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", {
        value: { setData: (_type: string, value: string) => (copied = value) },
      });
      dom.dispatchEvent(event);
      expect(copied.split("\n")).toHaveLength(1);
      expect(copied).toBe("上 下\t2");
      expect(copied).not.toContain("\u200b");
    } finally {
      dom.remove();
    }
  });

  it("Shift+Enter 在 widget 单元格里插入 <br>，Enter 仍为跳到下一单元格；源码保持单行", () => {
    const doc = "| A | B |\n| --- | --- |\n| 上下 | 2 |";
    let state = EditorState.create({
      doc,
      selection: EditorSelection.single(0),
      extensions: [
        markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
        editorModeField,
        markdownRangeIndexField,
      ],
    });
    const dom = document.createElement("div");
    document.body.append(dom);
    const view = {
      dom,
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
        state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
      },
      focus() {},
    } as unknown as EditorView;
    try {
      const table = state.field(markdownRangeIndexField).byKind("table")[0];
      const widget = new TableGridWidget({
        recordId: table.id,
        selected: false,
        headerCells: ["A", "B"],
        bodyRows: [["上下", "2"]],
        alignments: ["none", "none"],
        diagnostics: null,
      });
      const widgetDom = widget.toDOM(view) as HTMLElement;
      document.body.append(widgetDom);

      const cellEditor = widgetDom.querySelector<HTMLElement>(
        'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      cellEditor.focus();
      const range = document.createRange();
      range.setStart(cellEditor.firstChild!, 1);
      range.collapse(true);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);

      cellEditor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      expect(widgetDom.querySelectorAll("br")).toHaveLength(1);
      // 未 at 焦点转移前源码不变；抽取的结果仍是单行、可写回表格。
      expect(extractCellEditorText(cellEditor.closest("td")!)).toBe("上<br>下");
    } finally {
      dom.remove();
    }
  });
});
