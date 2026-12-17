// @vitest-environment jsdom
/**
 * @file table-inline-formatting.test.ts
 * @description GFM 表格单元格非激活态行内格式渲染、激活切回源码、固定列数与超列源码保留。
 *
 * 契约：
 * 1. 非激活单元格显示粗体/斜体/删除线/行内代码/普通链接与无属性 `<br>`，不注入不可信 HTML；
 * 2. 激活（聚焦/指针）切回精确源码编辑；格式显示文本永不写回源码；
 * 3. 列数以表头为准（少列补空、多列不显示）；显示忽略的超列源码字段在编辑别格后仍原样保留。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { beforeAll, describe, expect, it } from "vitest";
import { preloadOptionalModules } from "../../src/module-loader.ts";

if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
}

import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import { commitTableCell } from "../../src/wysiwyg/editing/table-editing.ts";
import {
  activateCellEditor,
  getCellEditorDisplayMode,
  getCellEditorSource,
  placeCellEditorCaretAtSourceOffset,
  setCellEditorFormattedText,
  setCellEditorText,
} from "../../src/wysiwyg/widgets/table/dom.ts";
import {
  buildFormattedCellNodes,
  mapCellFormattedPointToSource,
} from "../../src/wysiwyg/widgets/table/inline-content.ts";
import {
  extractCellCopyText,
  flushCellCommit,
  hasUncommittedCellInput,
} from "../../src/wysiwyg/widgets/table/commit.ts";
import { prepareCellEditorForPointer } from "../../src/wysiwyg/widgets/table/pointer-caret.ts";
import {
  TableGridWidget,
  type TableGridValue,
} from "../../src/wysiwyg/widgets/table/table-widget.ts";

beforeAll(() => {
  preloadOptionalModules();
});

function renderContainer(text: string): HTMLElement {
  const container = document.createElement("div");
  container.append(...buildFormattedCellNodes(document, text));
  document.body.append(container);
  return container;
}

function createEditor(): { editor: HTMLElement; cell: HTMLElement } {
  const cell = document.createElement("td");
  cell.dataset.rowKind = "body";
  cell.dataset.rowIndex = "0";
  cell.dataset.colIndex = "0";
  const editor = document.createElement("div");
  editor.className = "cm-md-table-widget__cell-editor";
  editor.contentEditable = "plaintext-only";
  cell.append(editor);
  document.body.append(cell);
  return { editor, cell };
}

function createTableView(doc: string) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(0),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
    ],
  });
  const dispatches: unknown[] = [];
  const dom = document.createElement("div");
  document.body.append(dom);
  const view = {
    dom,
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      dispatches.push(spec);
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    focus() {},
  } as unknown as EditorView;
  return {
    view,
    recordId: state.field(markdownRangeIndexField).byKind("table")[0]!.id,
    dispatches,
  };
}

function gridValue(overrides: Partial<TableGridValue> = {}): TableGridValue {
  return {
    recordId: "table:1",
    selected: false,
    headerCells: ["A", "B"],
    bodyRows: [["1", "2"]],
    alignments: ["none", "none"],
    diagnostics: null,
    ...overrides,
  };
}

function cellEditorText(cell: HTMLElement): string {
  return cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor")!.textContent;
}

describe("表格行内格式渲染（安全 DOM）", () => {
  it("粗体/斜体/删除线/行内代码/普通链接显示为对应格式元素，定界符隐藏", () => {
    const container = renderContainer(
      "**bold** *it* ~~del~~ `code` [link](https://example.com) 文本",
    );
    try {
      expect(container.querySelector("strong.cm-md-bold")?.textContent).toBe("bold");
      expect(container.querySelector("em.cm-md-italic")?.textContent).toBe("it");
      expect(container.querySelector("del.cm-md-strikethrough")?.textContent).toBe("del");
      expect(container.querySelector("code.cm-md-inline-code")?.textContent).toBe("code");
      const anchor = container.querySelector("a.cm-md-link-label")!;
      expect(anchor.textContent).toBe("link");
      expect(anchor.getAttribute("href")).toBe("https://example.com");
      expect(container.textContent).toBe("bold it del code link 文本");
    } finally {
      container.remove();
    }
  });

  it("嵌套强调与链接标签内的强调都能正确递归渲染", () => {
    const container = renderContainer("**bold *both*** [**lab**](https://example.com)");
    try {
      expect(container.querySelector("strong em")?.textContent).toBe("both");
      const anchor = container.querySelector("a")!;
      expect(anchor.querySelector("strong")?.textContent).toBe("lab");
    } finally {
      container.remove();
    }
  });

  it("无属性 <br>/<br />/<BR> 渲染为换行元素且保留原拼写", () => {
    const container = renderContainer("上<br>中<br />下<BR>尾");
    try {
      const breaks = [...container.querySelectorAll("br")];
      expect(breaks).toHaveLength(3);
      expect(breaks.map((br) => br.getAttribute("data-md-cell-line-break-source"))).toEqual([
        "<br>",
        "<br />",
        "<BR>",
      ]);
      expect(container.textContent).toBe("上中下尾");
    } finally {
      container.remove();
    }
  });

  it("代码跨度里的标记与 <br> 保持字面，不生成格式元素", () => {
    const container = renderContainer("`**not bold** <br>`");
    try {
      expect(container.querySelectorAll("strong")).toHaveLength(0);
      expect(container.querySelectorAll("br")).toHaveLength(0);
      expect(container.querySelector("code")?.textContent).toBe("**not bold** <br>");
    } finally {
      container.remove();
    }
  });

  it("尖括号包裹的链接目的地按现有 Markdown 目的地解释去掉尖括号后再做安全校验", () => {
    const container = renderContainer(
      "[绝对](<https://example.com/path?q=1>) [相对](</docs/a.md>) [坏](<javascript:alert(1)>)",
    );
    try {
      const anchors = [...container.querySelectorAll("a")];
      expect(anchors).toHaveLength(3);
      expect(anchors[0]!.getAttribute("href")).toBe("https://example.com/path?q=1");
      expect(anchors[1]!.getAttribute("href")).toBe("/docs/a.md");
      // 尖括号包裹的 javascript: 同样被安全校验拒绝。
      expect(anchors[2]!.getAttribute("href")).toBeNull();
      expect(anchors[2]!.textContent).toBe("坏");
    } finally {
      container.remove();
    }
  });

  it("不安全链接协议只显示标签文本、不写 href；原始 HTML 不注入 DOM", () => {
    const unsafe = renderContainer("[click](javascript:alert(1))");
    const html = renderContainer("a<img src=x onerror=alert(1)>b");
    try {
      const anchor = unsafe.querySelector("a")!;
      expect(anchor.textContent).toBe("click");
      expect(anchor.getAttribute("href")).toBeNull();
      expect(unsafe.querySelectorAll("[onerror]")).toHaveLength(0);

      expect(html.querySelector("img")).toBeNull();
      expect(html.textContent).toBe("a<img src=x onerror=alert(1)>b");
    } finally {
      unsafe.remove();
      html.remove();
    }
  });

  it("转义反斜杠与未支持的行内节点按源码字面显示（不丢字符）", () => {
    for (const source of ["\\*not em\\*", "![alt](https://example.com/a.png)", "&lt;br&gt;"]) {
      const container = renderContainer(source);
      try {
        expect(container.textContent).toBe(source);
        expect(container.querySelectorAll("em, img, br")).toHaveLength(0);
      } finally {
        container.remove();
      }
    }
  });
});

describe("格式显示态与源码编辑态切换", () => {
  it("格式态保留源码；激活后切回精确源码并移除格式元素", () => {
    const { editor, cell } = createEditor();
    try {
      setCellEditorFormattedText(editor, "**bold** 与 *it*");
      expect(getCellEditorDisplayMode(editor)).toBe("formatted");
      expect(editor.dataset.cellDisplay).toBe("formatted");
      expect(getCellEditorSource(editor)).toBe("**bold** 与 *it*");
      expect(editor.querySelector("strong")?.textContent).toBe("bold");
      expect(editor.querySelector("em")?.textContent).toBe("it");

      expect(activateCellEditor(editor)).toBe(true);
      expect(getCellEditorDisplayMode(editor)).toBe("source");
      expect(editor.querySelector("strong")).toBeNull();
      expect(editor.textContent).toBe("**bold** 与 *it*");
      // 幂等：再次激活不改写。
      expect(activateCellEditor(editor)).toBe(false);
      expect(editor.textContent).toBe("**bold** 与 *it*");
      // 源码态写入同样保留原始拼写。
      setCellEditorText(editor, "**bold** 与 *it*");
      expect(extractCellCopyText(cell)).toBe("**bold** 与 *it*");
    } finally {
      cell.remove();
    }
  });

  it("纯文本单元格格式显示与源码一致时保持源码态（不重建 DOM）", () => {
    const { editor, cell } = createEditor();
    try {
      setCellEditorFormattedText(editor, "plain text");
      expect(getCellEditorDisplayMode(editor)).toBe("source");
      expect(editor.dataset.cellDisplay).toBe("source");
      expect(editor.textContent).toBe("plain text");
    } finally {
      cell.remove();
    }
  });

  it("格式化细胞按格式 DOM 落点映射回精确源码偏移（跳过隐藏定界符）", () => {
    const { editor, cell } = createEditor();
    try {
      setCellEditorFormattedText(editor, "**粗体** 与 *斜体*");
      const strongText = editor.querySelector("strong")!.firstChild as Text;
      const middleText = [...editor.childNodes].find(
        (node) => node.nodeType === 3 && (node as Text).data.includes("与"),
      ) as Text;
      const emText = editor.querySelector("em")!.firstChild as Text;
      const docWithCaret = document as unknown as {
        caretPositionFromPoint?: (
          x: number,
          y: number,
        ) => { readonly offsetNode: Node; readonly offset: number };
      };
      const original = docWithCaret.caretPositionFromPoint;
      docWithCaret.caretPositionFromPoint = (x, y) => {
        if (x === 0) return { offsetNode: strongText, offset: 1 };
        if (x === 1) return { offsetNode: middleText, offset: 1 };
        return { offsetNode: emText, offset: y };
      };
      try {
        // `**粗体**` 内容起点为 2：strong 文本第 1 个字符 → 2 + 1 = 3。
        expect(mapCellFormattedPointToSource(editor, 0, 0)).toBe(3);
        // ` 与 ` 文本节点覆盖源码 6..9：'与' → 6 + 1 = 7。
        expect(mapCellFormattedPointToSource(editor, 1, 0)).toBe(7);
        // `*斜体*` 内容覆盖源码 10..12：第 1 个字符 → 10 + 1 = 11。
        expect(mapCellFormattedPointToSource(editor, 2, 1)).toBe(11);
      } finally {
        if (original === undefined) {
          delete docWithCaret.caretPositionFromPoint;
        } else {
          docWithCaret.caretPositionFromPoint = original;
        }
      }
    } finally {
      cell.remove();
    }
  });

  it("触屏首次激活格式化格取消 pointerdown 默认（抑制兼容鼠标覆盖）且仅限映射成功的主指针", () => {
    const { editor, cell } = createEditor();
    try {
      setCellEditorFormattedText(editor, "**粗体** 与 *斜体*");
      const strongText = editor.querySelector("strong")!.firstChild as Text;
      let prevented = false;
      const event = {
        target: editor,
        clientX: 10,
        clientY: 10,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
        preventDefault() {
          prevented = true;
        },
      } as unknown as Event;
      const docWithCaret = document as unknown as {
        caretPositionFromPoint?: (
          x: number,
          y: number,
        ) => { readonly offsetNode: Node; readonly offset: number };
      };
      const original = docWithCaret.caretPositionFromPoint;
      docWithCaret.caretPositionFromPoint = () => ({ offsetNode: strongText, offset: 0 });
      try {
        prepareCellEditorForPointer(event);
        expect(prevented).toBe(true);
        expect(getCellEditorDisplayMode(editor)).toBe("source");
        expect(document.getSelection()!.anchorNode).toBe(editor.firstChild);
        expect(document.getSelection()!.anchorOffset).toBe(2);
      } finally {
        if (original === undefined) {
          delete docWithCaret.caretPositionFromPoint;
        } else {
          docWithCaret.caretPositionFromPoint = original;
        }
      }

      // 已激活（源码态）单元格：同样触屏 tap 不再被拦截，保留原生选择/输入行为。
      prevented = false;
      prepareCellEditorForPointer({
        target: editor,
        clientX: 10,
        clientY: 10,
        pointerType: "touch",
        button: 0,
        isPrimary: true,
        preventDefault() {
          prevented = true;
        },
      } as unknown as Event);
      expect(prevented).toBe(false);

      // 非主键（右键）：不拦截默认。
      setCellEditorFormattedText(editor, "**粗体** 与 *斜体*");
      prevented = false;
      docWithCaret.caretPositionFromPoint = () => ({ offsetNode: strongText, offset: 0 });
      try {
        prepareCellEditorForPointer({
          target: editor,
          clientX: 10,
          clientY: 10,
          pointerType: "mouse",
          button: 2,
          isPrimary: true,
          preventDefault() {
            prevented = true;
          },
        } as unknown as Event);
        expect(prevented).toBe(false);
      } finally {
        if (original === undefined) {
          delete docWithCaret.caretPositionFromPoint;
        } else {
          docWithCaret.caretPositionFromPoint = original;
        }
      }
    } finally {
      cell.remove();
    }
  });

  it("格式化表头内的列操作按钮 pointerdown 不进入映射激活分支，按钮默认行为不被取消", () => {
    const table = createTableView("| **H** | B |\n| --- | --- |\n| 1 | 2 |");
    const widget = new TableGridWidget(
      gridValue({ recordId: table.recordId, headerCells: ["**H**", "B"] }),
    );
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const editor = dom.querySelector<HTMLElement>(
        'th[data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      expect(getCellEditorDisplayMode(editor)).toBe("formatted");
      const button = dom.querySelector<HTMLElement>("[data-table-toggle='col']")!;
      const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(getCellEditorDisplayMode(editor)).toBe("formatted");
    } finally {
      dom.remove();
    }
  });

  it("源码态按单元格源码偏移显式放置光标（含 <br> 元素映射）", () => {
    const { editor, cell } = createEditor();
    try {
      setCellEditorFormattedText(editor, "**粗体** 与 *斜体*");
      activateCellEditor(editor);
      expect(placeCellEditorCaretAtSourceOffset(editor, 3)).toBe(true);
      const selection = document.getSelection()!;
      expect(selection.anchorNode).toBe(editor.firstChild);
      expect(selection.anchorOffset).toBe(3);

      setCellEditorText(editor, "上<br>下");
      expect(placeCellEditorCaretAtSourceOffset(editor, 1)).toBe(true);
      expect(document.getSelection()!.anchorNode).toBe(editor.firstChild);
      expect(document.getSelection()!.anchorOffset).toBe(1);
      // 偏移 5 = 越过 `<br>`（1..5），落在换行后的文本起点。
      expect(placeCellEditorCaretAtSourceOffset(editor, 5)).toBe(true);
      expect(document.getSelection()!.anchorNode).toBe(editor);
      expect(document.getSelection()!.anchorOffset).toBe(2);
    } finally {
      cell.remove();
    }
  });

  it("格式显示态不产生未提交输入，flush 不回写源码", () => {
    const table = createTableView("| **A** | B |\n| --- | --- |\n| 1 | 2 |");
    const widget = new TableGridWidget(
      gridValue({ recordId: table.recordId, headerCells: ["**A**", "B"] }),
    );
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const cell = dom.querySelector<HTMLElement>('th[data-col-index="0"]')!;
      const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor")!;
      expect(getCellEditorDisplayMode(editor)).toBe("formatted");
      expect(cell.querySelector("strong")?.textContent).toBe("A");
      expect(editor.textContent).toBe("A");
      expect(editor.dataset.cellDisplay).toBe("formatted");

      expect(hasUncommittedCellInput(cell, widget.value)).toBe(false);
      flushCellCommit(table.view, dom, cell, table.recordId);
      expect(table.dispatches).toHaveLength(0);
      expect(table.view.state.doc.toString()).toBe("| **A** | B |\n| --- | --- |\n| 1 | 2 |");
    } finally {
      dom.remove();
    }
  });

  it("跨格复制取源码语义：标记不丢失，<br> 压成空格", () => {
    const table = createTableView("| **A** | B |\n| --- | --- |\n| 1 | 2 |");
    const widget = new TableGridWidget(
      gridValue({
        recordId: table.recordId,
        headerCells: ["**A**", "B"],
        bodyRows: [["`a<br>b`<br>下", "2"]],
      }),
    );
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const headerEditor = dom.querySelector<HTMLElement>(
        'th[data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      const headerCell = headerEditor.closest<HTMLElement>("th")!;
      const bodyCell = dom.querySelector<HTMLElement>('td[data-col-index="0"]')!;
      expect(getCellEditorDisplayMode(headerEditor)).toBe("formatted");
      expect(extractCellCopyText(headerCell)).toBe("**A**");
      expect(extractCellCopyText(bodyCell)).toBe("`a<br>b` 下");
    } finally {
      dom.remove();
    }
  });
});

describe("列数以表头为准（少列补空、多列不显示）", () => {
  it("正文行少列补空 td、多列只渲染表头列数，对齐跟随 delimiter 行", () => {
    const table = createTableView("| A | B |\n| :--- | ---: |\n| 1 |");
    const widget = new TableGridWidget(
      gridValue({
        recordId: table.recordId,
        headerCells: ["A", "B"],
        bodyRows: [["1"], ["x", "y", "z", "extra"]],
        alignments: ["left", "right"],
      }),
    );
    const dom = widget.toDOM(table.view) as HTMLElement;
    document.body.append(dom);
    try {
      const headerCells = [...dom.querySelectorAll<HTMLElement>("thead th")];
      expect(headerCells).toHaveLength(2);
      const rows = [...dom.querySelectorAll<HTMLElement>("tbody tr")];
      expect(rows).toHaveLength(2);
      const rowCells = rows.map((row) => [...row.querySelectorAll<HTMLElement>("td")]);
      expect(rowCells[0]).toHaveLength(2);
      expect(rowCells[0]!.map(cellEditorText)).toEqual(["1", ""]);
      expect(rowCells[1]).toHaveLength(2);
      expect(rowCells[1]!.map(cellEditorText)).toEqual(["x", "y"]);
      expect(dom.textContent).not.toContain("extra");
      // 对齐跟随表头分隔行（left / right）。
      expect(rowCells[0]![0]!.style.textAlign).toBe("left");
      expect(rowCells[0]![1]!.style.textAlign).toBe("right");
    } finally {
      dom.remove();
    }
  });
});

describe("超列源码保留与补空列提交", () => {
  it("编辑表头列内的单元格时原样保留同行超出的源码字段（含空白字节）", () => {
    const doc = "| a | b |\n| - | - |\n| 1 | 2 |  extra  |  more |";
    const { view, recordId } = createTableView(doc);
    expect(
      commitTableCell(view, { recordId, rowKind: "body", rowIndex: 0, colIndex: 0 }, "x"),
    ).toBe(true);
    expect(view.state.doc.toString()).toBe("| a | b |\n| - | - |\n| x | 2 |  extra  |  more |");
  });

  it("无前导管道的超列行同样保留超列源字节", () => {
    const doc = "a | b\n--- | ---\n1 | 2 | tail";
    const { view, recordId } = createTableView(doc);
    expect(
      commitTableCell(view, { recordId, rowKind: "body", rowIndex: 0, colIndex: 0 }, "x"),
    ).toBe(true);
    expect(view.state.doc.toString()).toBe("a | b\n--- | ---\nx | 2 | tail");
  });

  it("在补空的缺失列中输入能提交并补全该格，同时保留已有超列字段", () => {
    const missing = "| a | b |\n| - | - |\n| 1 |";
    const { view: view1, recordId: id1 } = createTableView(missing);
    expect(
      commitTableCell(view1, { recordId: id1, rowKind: "body", rowIndex: 0, colIndex: 1 }, "2"),
    ).toBe(true);
    expect(view1.state.doc.toString()).toBe("| a | b |\n| - | - |\n| 1 | 2 |");

    const withExtra = "| a | b |\n| - | - |\n| 1 | 2 | extra |";
    const { view: view2, recordId: id2 } = createTableView(withExtra);
    expect(
      commitTableCell(view2, { recordId: id2, rowKind: "body", rowIndex: 0, colIndex: 0 }, "x"),
    ).toBe(true);
    expect(view2.state.doc.toString()).toBe("| a | b |\n| - | - |\n| x | 2 | extra |");
  });
});
