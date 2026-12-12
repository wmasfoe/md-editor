// @vitest-environment jsdom
/**
 * @file table-cell-line-break.test.ts
 * @description GFM 表格单元格内换行（Shift+Enter → 内联 `<br>`）的编辑侧契约。
 *
 * 背景：GFM 表格的一行只能是**一条物理行**，单元格里的换行唯一合法表示是内联 `<br>`。
 * 基线里单元格 Enter 分支把 Shift+Enter 一起吞掉（末行还会退出表格并新建段落），
 * 于是「单元格内换行」既写不出来，源码里的 `<br>` 也只能以字面文本显示。
 *
 * 本套件锁定四层契约：
 * 1. 读：源码 `<br>`（三种拼写 + 大小写）渲染成真实换行，代码 / 转义 / 链接目的地里的同名文本保持字面；
 * 2. 写：Shift+Enter 只在光标处插 `<br>`，不改源码其它字节，不改既有 Enter / Tab / 修饰键行为；
 * 3. 提交：抽取把换行元素回收成源码原拼写（零字节变更），粘贴/输入法带入的换行仍压成空格；
 * 4. 光标：换行后的占位与用户字符严格分开（用户自己的零宽空格不得被误删）。
 *
 * 浏览器层（真实键盘 + DOM）见 `apps/desktop/e2e/table-cell-line-break.spec.ts`。
 */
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
import {
  TableGridWidget,
  type TableGridValue,
} from "../../src/wysiwyg/widgets/table/table-widget.ts";
import {
  CELL_CARET_ANCHOR_CLASS,
  CELL_CARET_PLACEHOLDER_ATTRIBUTE,
  insertCellLineBreak,
  setCellEditorText,
} from "../../src/wysiwyg/widgets/table/dom.ts";

beforeAll(() => {
  preloadOptionalModules();
});

/** 最小单元格：cell > editor（与 `createEditableCell` 的结构一致）。 */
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

/** 把光标放到编辑器第 offset 个字符处（jsdom 的真实 Selection）。 */
function placeCaret(editor: HTMLElement, offset: number): void {
  const node = editor.firstChild;
  if (!node) {
    const text = document.createTextNode("");
    editor.append(text);
  }
  const range = document.createRange();
  range.setStart(editor.firstChild!, offset);
  range.collapse(true);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** 只读的裸 view 替身：只有 `dom` / `state` / `dispatch` / `focus`（表格 widget 的实际依赖）。 */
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

const DOC = "| A | B |\n| --- | --- |\n| 上下 | 2 |";
const TWO_ROW_DOC = "| A | B |\n| --- | --- |\n| 上 | 2 |\n| 3 | 4 |";

function gridValue(recordId: string, overrides: Partial<TableGridValue> = {}): TableGridValue {
  return {
    recordId,
    selected: false,
    headerCells: ["A", "B"],
    bodyRows: [["上下", "2"]],
    alignments: ["none", "none"],
    diagnostics: null,
    ...overrides,
  };
}

/** 挂载 widget，返回 DOM 与「第一个表体单元格编辑器」。 */
function mountWidget(doc = DOC, overrides: Partial<TableGridValue> = {}) {
  const table = createTableView(doc);
  const widget = new TableGridWidget(gridValue(table.recordId, overrides));
  const dom = widget.toDOM(table.view) as HTMLElement;
  document.body.append(dom);
  const editor = dom.querySelector<HTMLElement>(
    'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
  )!;
  return { ...table, widget, dom, editor, cell: editor.closest("td")! };
}

describe("读：单元格源码里的真实换行渲染为 <br>", () => {
  it("三种拼写都渲染成换行元素，其它文本原样", () => {
    for (const spelling of ["<br>", "<br/>", "<br />"]) {
      const { editor } = createCell();
      setCellEditorText(editor, `上${spelling}下`);
      expect(editor.childNodes).toHaveLength(3);
      expect(editor.childNodes[1].nodeName).toBe("BR");
      expect(editor.textContent).toBe("上下");
    }
  });

  it("大小写拼写 <BR> 也是换行，并保留原字节", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上<BR>下");
    expect(editor.querySelectorAll("br")).toHaveLength(1);
    expect(extractCellEditorText(cell)).toBe("上<BR>下");
  });

  it("代码跨度 / 转义 / 链接目的地 / 字面实体里的 <br> 保持字面，不渲染换行", () => {
    for (const source of [
      "`a<br>b`",
      "a\\<br>b",
      "[link](<br>)",
      "&lt;br&gt;",
      'x<br class="k">y',
    ]) {
      const { cell, editor } = createCell();
      setCellEditorText(editor, source);
      expect(editor.querySelectorAll("br")).toHaveLength(0);
      expect(editor.textContent).toBe(source);
      expect(extractCellEditorText(cell)).toBe(source);
    }
  });

  it("widget 构建时表头与表体都按换行渲染", () => {
    const { dom } = mountWidget("| 甲<br>乙 | B |\n| --- | --- |\n| 上<br />下 | 2 |", {
      headerCells: ["甲<br>乙", "B"],
      bodyRows: [["上<br />下", "2"]],
    });
    try {
      const headerEditor = dom.querySelector<HTMLElement>(
        'th[data-col-index="0"] .cm-md-table-widget__cell-editor',
      )!;
      expect(headerEditor.querySelectorAll("br")).toHaveLength(1);
      expect(dom.querySelectorAll("br")).toHaveLength(2);
    } finally {
      dom.remove();
    }
  });
});

describe("提交：换行回收为源码原拼写，零字节变更", () => {
  it("抽取把换行元素回收成一条物理行里的 <br>", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上<br>下");
    expect(extractCellEditorText(cell)).toBe("上<br>下");
  });

  it("真实换行保留原始拼写：编辑相邻文字不会把 <br /> 改写成 <br>", () => {
    const { dom, editor, cell } = mountWidget("| A | B |\n| --- | --- |\n| 上<br />下 | 2 |", {
      bodyRows: [["上<br />下", "2"]],
    });
    try {
      // 模拟在相邻文字处输入：只改文本节点，换行标记保持原拼写。
      editor.prepend(document.createTextNode("前"));
      expect(extractCellEditorText(cell)).toBe("前上<br />下");
    } finally {
      dom.remove();
    }
  });

  it("未编辑的 <br /> 不触发重写（hasUncommittedCellInput 为 false）", () => {
    const { dom, editor, cell, recordId, widget } = mountWidget(
      "| A | B |\n| --- | --- |\n| 上<br />下 | 2 |",
      { bodyRows: [["上<br />下", "2"]] },
    );
    try {
      expect(extractCellEditorText(cell)).toBe("上<br />下");
      expect(hasUncommittedCellInput(cell, widget.value)).toBe(false);
      // 换行渲染后编辑区文本仍是「上下」（br 不占字符），源码侧仍是 `<br />`。
      expect(editor.textContent).toBe("上下");
      expect(recordId.length).toBeGreaterThan(0);
    } finally {
      dom.remove();
    }
  });

  it("粘贴 / 输入法带入的裸换行压成空格，不写出第二条物理行", () => {
    const { cell, editor } = createCell();
    editor.textContent = "上\n下";
    expect(extractCellEditorText(cell)).toBe("上 下");
  });

  it("浏览器 filler <br>（无内部标记）按基线压成空格，不当成换行也不丢字", () => {
    const { cell, editor } = createCell();
    setCellEditorText(editor, "上");
    editor.append(document.createElement("br"), document.createTextNode("下"));
    expect(extractCellEditorText(cell)).toBe("上 下");
  });

  it("转义管道 / 内联代码 / 零宽空格与换行共存时不丢字符", () => {
    const { cell, editor } = createCell();
    const source = "a\\|b`c<d>`e<br>f\u200bg";
    setCellEditorText(editor, source);
    expect(editor.querySelectorAll("br")).toHaveLength(1);
    expect(extractCellEditorText(cell)).toBe(source);
  });

  it("块级粘贴 DOM 以单个空格保留分隔，不把多块拼成一段", () => {
    const { cell, editor } = createCell();
    const first = document.createElement("div");
    first.textContent = "a";
    const second = document.createElement("div");
    second.textContent = "b";
    editor.replaceChildren(first, second);
    expect(extractCellEditorText(cell)).toBe("a b");
  });
});

describe("写：Shift+Enter 在单元格内插入 <br>", () => {
  it("光标处插入换行，抽取结果是 <br> 且源码不变", () => {
    const { dom, editor, cell, view } = mountWidget();
    try {
      const before = view.state.doc.toString();
      editor.focus();
      placeCaret(editor, 1);
      insertCellLineBreak(editor);
      expect(editor.querySelectorAll("br")).toHaveLength(1);
      expect(extractCellEditorText(cell)).toBe("上<br>下");
      // 只插 DOM，不派发源码事务（提交仍由 Enter/Tab/blur 触发）。
      expect(view.state.doc.toString()).toBe(before);
    } finally {
      dom.remove();
    }
  });

  it("Shift+Enter 键事件在 widget 内插入 <br>，普通 Enter 仍提交并跳到下一格", () => {
    const { dom, editor, view } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(dom.querySelectorAll("br")).toHaveLength(1);
      // 光标仍在本格（没有被当成 Enter 跳格）
      expect(dom.ownerDocument.activeElement).toBe(editor);
      expect(view.state.doc.toString()).toBe(DOC);
    } finally {
      dom.remove();
    }
  });

  it("Shift+Enter 在最后一个表体行也不退出表格", () => {
    const { dom, editor, view } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      // 未在表格之后插入新段落（基线缺陷：末行 Shift+Enter 会把后续文字送到表外）。
      expect(view.state.doc.toString()).toBe(DOC);
      expect(view.state.doc.lines).toBe(3);
    } finally {
      dom.remove();
    }
  });

  it("普通 Enter 在最后一格退出表格并新建段落（既有行为保留）", () => {
    const { dom, editor, view } = mountWidget();
    try {
      editor.focus();
      // 光标移到表体最后一行最后一列
      const lastEditor = dom.querySelector<HTMLElement>(
        'td[data-row-index="0"][data-col-index="1"] .cm-md-table-widget__cell-editor',
      )!;
      lastEditor.focus();
      lastEditor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      expect(view.state.doc.lines).toBeGreaterThan(3);
    } finally {
      dom.remove();
    }
  });

  it("带其它修饰键的 Enter（Ctrl/Cmd/Alt/Ctrl+Shift）不插 <br>，沿用既有回车行为", () => {
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { ctrlKey: true, shiftKey: true },
    ]) {
      // 两行表体：回车只跳到下一格，不触发末行退出，便于断言源码零变更。
      const { dom, view } = mountWidget(TWO_ROW_DOC, {
        bodyRows: [
          ["上", "2"],
          ["3", "4"],
        ],
      });
      try {
        const editor = dom.querySelector<HTMLElement>(
          'td[data-row-index="0"][data-col-index="0"] .cm-md-table-widget__cell-editor',
        )!;
        editor.focus();
        placeCaret(editor, 1);
        editor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
        expect(dom.querySelectorAll("br")).toHaveLength(0);
        expect(view.state.doc.toString()).toBe(TWO_ROW_DOC);
      } finally {
        dom.remove();
      }
    }
  });

  it("IME 组合中的 Enter 不提交、不跳格、不插 <br>", () => {
    const { dom, editor, view } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(dom.querySelectorAll("br")).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      expect(dom.ownerDocument.activeElement).toBe(editor);
    } finally {
      dom.remove();
    }
  });
});

describe("光标：换行后的占位与用户字符严格分开", () => {
  it("插入换行后光标落在锚点内的空文本节点上，占位是专用元素", () => {
    const { dom, editor } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      insertCellLineBreak(editor);
      const anchor = editor.querySelector(`.${CELL_CARET_ANCHOR_CLASS}`)!;
      const placeholder = anchor.querySelector(`[${CELL_CARET_PLACEHOLDER_ATTRIBUTE}]`);
      expect(placeholder).not.toBeNull();
      // 占位不是用户字符：占位自身不可编辑，且明确带标记。
      expect((placeholder as HTMLElement).getAttribute("contenteditable")).toBe("false");
      const selection = document.getSelection()!;
      expect(selection.anchorNode?.nodeType).toBe(3);
      expect((selection.anchorNode as Text).data).toBe("");
    } finally {
      dom.remove();
    }
  });

  it("用户自己在锚点内输入的零宽空格完整保留，只有占位被剔除", () => {
    const { dom, editor, cell } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      insertCellLineBreak(editor);
      const selection = document.getSelection()!;
      // 模拟用户输入：把字符插到当前光标所在的文本节点里（浏览器键入的落点）。
      const caret = selection.anchorNode as Text;
      caret.data = "A\u200bB";
      // 换行把原文切成「上」「下」两段：锚点位于两者之间，用户字符落在锚点里。
      expect(extractCellEditorText(cell)).toBe("上<br>A\u200bB下");
    } finally {
      dom.remove();
    }
  });

  it("用户单元格里本就有的零宽空格保留（不是占位）", () => {
    const { cell, editor } = createCell();
    editor.textContent = "a\u200bb";
    expect(extractCellEditorText(cell)).toBe("a\u200bb");
  });
});

/** 选中全部表体单元格后派发 copy 事件，返回写进剪贴板的 TSV 文本。 */
function copyRange(dom: HTMLElement): string {
  for (const cell of dom.querySelectorAll<HTMLElement>("td.cm-md-table-widget__cell")) {
    cell.classList.add("cm-md-table-widget__cell--range-selected");
  }
  let copied = "";
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { setData: (_type: string, value: string) => (copied = value) },
  });
  dom.dispatchEvent(event);
  return copied;
}

describe("复制：跨格 range 复制保持单行 TSV", () => {
  it("真实换行在 TSV 里输出空格，代码里的字面 <br> 原样保留", () => {
    const { dom } = mountWidget("| A | B |\n| --- | --- |\n| `a<br>b`<br>下 | 2 |", {
      bodyRows: [["`a<br>b`<br>下", "2"]],
    });
    try {
      const copied = copyRange(dom);
      expect(copied).toBe("`a<br>b` 下\t2");
      expect(copied.split("\n")).toHaveLength(1);
    } finally {
      dom.remove();
    }
  });

  it("单元格内部 <br> 不额外占行、不泄漏光标锚点", () => {
    const { dom, editor } = mountWidget();
    try {
      editor.focus();
      placeCaret(editor, 1);
      insertCellLineBreak(editor);
      const copied = copyRange(dom);
      expect(copied).toBe("上 下\t2");
      expect(copied.split("\n")).toHaveLength(1);
      expect(copied).not.toContain("\u200b");
    } finally {
      dom.remove();
    }
  });
});
