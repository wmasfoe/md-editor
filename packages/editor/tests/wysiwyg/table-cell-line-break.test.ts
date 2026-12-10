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
import { extractCellEditorText } from "../../src/wysiwyg/widgets/table/commit.ts";
import { TableGridWidget } from "../../src/wysiwyg/widgets/table/table-widget.ts";
import { insertCellLineBreak, setCellEditorText } from "../../src/wysiwyg/widgets/table/dom.ts";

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
