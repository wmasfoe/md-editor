// @vitest-environment jsdom
/**
 * @file table-cell-overflow.test.ts
 * @description GFM 表格正文行多于表头列数（GFM §4.10 / 例 204）的可视化与源码保真回归。
 *
 * 契约：
 * - 网格显示、按键导航、选择与编辑只覆盖表头定义的可见列；短行显示空位；
 * - 表头/分隔行列数不匹配保持非表格；
 * - 额外格不属于网格，但源码逐字节保留（含空白、转义竖线、有无收尾竖线）；
 * - 插列/删列只改可见列，额外格从边界到行尾原始字节原样留在可见列之外；
 * - 单元格编辑、粘贴、行操作、对齐切换与撤销重做不得改写/搬移/丢失额外格。
 */
import { markdown } from "@codemirror/lang-markdown";
import { history, redo, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { WysiwygDiagnostics } from "../../src/diagnostics.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import { aiSuggestionField } from "../../src/wysiwyg/view/suggestion.ts";
import {
  commitTableCell,
  commitTableCellRange,
  deleteTableBodyRow,
  deleteTableColumn,
  insertTableBodyRow,
  insertTableColumn,
  setTableColumnAlignment,
} from "../../src/wysiwyg/editing/table-editing.ts";
import { TableGridWidget } from "../../src/wysiwyg/widgets/table/index.ts";

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views) {
    view.destroy();
  }
  views.length = 0;
  document.body.replaceChildren();
});

function createState(doc: string, withHistory = false): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      ...(withHistory ? [history()] : []),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["tables"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
      aiSuggestionField,
    ],
  });
}

function createView(doc: string, withHistory = false) {
  let state = createState(doc, withHistory);
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    destroy() {},
  } as unknown as EditorView;
  return { view, text: () => state.doc.toString() };
}

async function waitForActiveCell(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function tableOf(state: EditorState) {
  return state.field(markdownRangeIndexField).byKind("table")[0]!;
}

function mountTableView(doc: string) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const state = createState(doc);
  const view = new EditorView({ parent, state });
  views.push(view);
  return view;
}

function pressKey(target: HTMLElement, key: string, shiftKey = false): void {
  target.focus();
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
  );
}

function mountedWidget(view: EditorView): HTMLElement {
  const widget = view.dom.querySelector<HTMLElement>(".cm-md-table-widget");
  if (!widget) {
    throw new Error("table widget did not mount");
  }
  return widget;
}

describe("GFM 正文额外格：可视化网格限制在表头列数", () => {
  it("两列表头只渲染两列；短行补空位；额外格文本不进入 DOM", () => {
    const doc = ["| abc | def |", "| --- | --- |", "| bar |", "| bar | baz | boo |", ""].join("\n");
    const view = mountTableView(doc);
    const widget = mountedWidget(view);
    const grid = widget.querySelector("table.cm-md-table-widget__grid")!;
    const headerCells = [...grid.querySelectorAll("thead th")];
    const bodyRows = [...grid.querySelectorAll("tbody tr")];
    expect(headerCells).toHaveLength(2);
    expect(bodyRows).toHaveLength(2);
    for (const row of bodyRows) {
      expect(row.querySelectorAll("td")).toHaveLength(2);
    }
    expect(widget.textContent).not.toContain("boo");
    const bodyEditors = [...grid.querySelectorAll("tbody .cm-md-table-widget__cell-editor")];
    expect(bodyEditors.map((editor) => editor.textContent)).toEqual(["bar", "", "bar", "baz"]);
  });

  it("即使传入的 TableGridValue 带有额外正文格，DOM 也按表头列数生成", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 | overflow |";
    const view = mountTableView(doc);
    const table = tableOf(view.state);
    const widget = new TableGridWidget({
      recordId: table.id,
      selected: false,
      headerCells: ["A", "B"],
      bodyRows: [["1", "2", "overflow", "more"]],
      alignments: ["none", "none"],
      diagnostics: new WysiwygDiagnostics(),
    });
    const dom = widget.toDOM(view);
    const row = dom.querySelector("tbody tr")!;
    expect(row.querySelectorAll("td")).toHaveLength(2);
    expect(dom.textContent).not.toContain("overflow");
    expect(dom.textContent).not.toContain("more");
  });

  it("键盘导航只经过可见格：Tab/Shift+Tab 与末行末列 Tab 边界均不产出额外列", async () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 | boom |\n| 3 | 4 | extra |";
    const view = mountTableView(doc);
    const widget = mountedWidget(view);
    const cell = (rowKind: "header" | "body", rowIndex: number, colIndex: number) =>
      widget.querySelector<HTMLElement>(
        `[data-row-kind="${rowKind}"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"]`,
      )!;
    const editor = (rowKind: "header" | "body", rowIndex: number, colIndex: number) =>
      cell(rowKind, rowIndex, colIndex).querySelector<HTMLElement>(
        ".cm-md-table-widget__cell-editor",
      )!;
    pressKey(editor("header", 0, 1), "Tab");
    expect(document.activeElement).toBe(editor("body", 0, 0));
    pressKey(editor("body", 0, 1), "Tab");
    expect(document.activeElement).toBe(editor("body", 1, 0));
    pressKey(editor("body", 0, 0), "Tab", true);
    expect(document.activeElement).toBe(editor("header", 0, 1));

    // 末行末可见列 Tab：新增行也只有可见列，旧行额外格原样保留。
    pressKey(editor("body", 1, 1), "Tab");
    const expectedAfterTab =
      "| A | B |\n| --- | --- |\n| 1 | 2 | boom |\n| 3 | 4 | extra |\n|  |  |\n";
    await waitForActiveCell(() => {
      if (view.state.doc.toString() !== expectedAfterTab) return false;
      const nextEditor = mountedWidget(view).querySelector<HTMLElement>(
        'tbody tr:nth-child(3) td[data-col-index="0"] .cm-md-table-widget__cell-editor',
      );
      return nextEditor !== null && document.activeElement === nextEditor;
    });
    expect(view.state.doc.toString()).toBe(expectedAfterTab);
    const currentWidget = mountedWidget(view);
    expect(currentWidget.querySelectorAll("tbody tr")[1]!.querySelectorAll("td")).toHaveLength(2);
    expect(currentWidget.querySelectorAll("tbody tr")[2]!.querySelectorAll("td")).toHaveLength(2);
    expect(document.activeElement).toBe(
      currentWidget.querySelector<HTMLElement>(
        'tbody tr:nth-child(3) td[data-col-index="0"] .cm-md-table-widget__cell-editor',
      ),
    );
  });

  it("多表格文档中末行 Tab 新增行只聚焦当前表格的新行", async () => {
    const doc = [
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "| C | D |",
      "| --- | --- |",
      "| 3 | 4 |",
      "",
    ].join("\n");
    const view = mountTableView(doc);
    const widgets = [...view.dom.querySelectorAll<HTMLElement>(".cm-md-table-widget")];
    expect(widgets).toHaveLength(2);
    const second = widgets[1]!;
    const editor = second.querySelector<HTMLElement>(
      'tbody tr:last-child td[data-col-index="1"] .cm-md-table-widget__cell-editor',
    )!;
    editor.focus();
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
    await waitForActiveCell(() => {
      const active = document.activeElement as HTMLElement | null;
      const currentWidgets = [...view.dom.querySelectorAll<HTMLElement>(".cm-md-table-widget")];
      const cell = active?.closest<HTMLElement>(".cm-md-table-widget__cell");
      return (
        active?.closest(".cm-md-table-widget") === currentWidgets[1] &&
        cell?.dataset.rowKind === "body" &&
        cell.dataset.rowIndex === "1" &&
        cell.dataset.colIndex === "0"
      );
    });
    const active = document.activeElement as HTMLElement | null;
    const currentWidgets = [...view.dom.querySelectorAll<HTMLElement>(".cm-md-table-widget")];
    expect(active?.closest(".cm-md-table-widget")).toBe(currentWidgets[1]);
    expect(active?.closest<HTMLElement>(".cm-md-table-widget__cell")?.dataset).toMatchObject({
      rowKind: "body",
      rowIndex: "1",
      colIndex: "0",
    });
  });
});

describe("GFM 表头/分隔行列数不匹配保持非表格", () => {
  it.each([
    ["表头 2 列 / 分隔 1 列", "| a | b |\n| --- |\n| 1 | 2 |"],
    ["表头 1 列 / 分隔 2 列", "| a |\n| --- | --- |\n| 1 | 2 |"],
    ["带额外正文格也不改变判定", "| a | b |\n| --- |\n| 1 | 2 | overflow |"],
  ])("%s", (_label, doc) => {
    const { view } = createView(doc);
    expect(view.state.field(markdownRangeIndexField).byKind("table")).toEqual([]);
    const mounted = mountTableView(doc);
    expect(mounted.dom.querySelector(".cm-md-table-widget")).toBeNull();
  });
});

describe("被动路径逐字节保留额外格原始源码", () => {
  const docWithOverflow =
    "| A | B |\n| --- | --- |\n| two | three | overflow \\| x  |  \n| only |\n\n尾巴\n";

  it("修改任一可见格只改目标跨度，额外格空格/转义/行尾逐字保留", () => {
    const row0 = "| two | three | overflow \\| x  |  ";
    const cases: readonly {
      readonly address: {
        readonly rowKind: "header" | "body";
        readonly rowIndex: number;
        readonly colIndex: number;
      };
      readonly expected: string;
    }[] = [
      {
        address: { rowKind: "header", rowIndex: 0, colIndex: 0 },
        expected: docWithOverflow.replace("| A | B |", "| 改 | B |"),
      },
      {
        address: { rowKind: "header", rowIndex: 0, colIndex: 1 },
        expected: docWithOverflow.replace("| A | B |", "| A | 改 |"),
      },
      {
        address: { rowKind: "body", rowIndex: 0, colIndex: 0 },
        expected: docWithOverflow.replace(row0, "| 改 | three | overflow \\| x  |  "),
      },
      {
        address: { rowKind: "body", rowIndex: 0, colIndex: 1 },
        expected: docWithOverflow.replace(row0, "| two | 改 | overflow \\| x  |  "),
      },
      {
        address: { rowKind: "body", rowIndex: 1, colIndex: 0 },
        expected: docWithOverflow.replace("| only |", "| 改 |"),
      },
      {
        address: { rowKind: "body", rowIndex: 1, colIndex: 1 },
        expected: docWithOverflow.replace("| only |", "| only | 改 |"),
      },
    ];
    for (const testCase of cases) {
      const { view, text } = createView(docWithOverflow);
      const table = tableOf(view.state);
      expect(commitTableCell(view, { recordId: table.id, ...testCase.address }, "改")).toBe(true);
      expect(text()).toBe(testCase.expected);
    }
  });

  it("同内容提交与仅点击缺失可见格不改写文档", () => {
    const { view, text } = createView(docWithOverflow);
    const table = tableOf(view.state);
    expect(
      commitTableCell(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
        "three",
      ),
    ).toBe(true);
    expect(
      commitTableCell(view, { recordId: table.id, rowKind: "body", rowIndex: 1, colIndex: 1 }, ""),
    ).toBe(true);
    expect(text()).toBe(docWithOverflow);
  });

  it("矩形粘贴只写可见列，额外格原字节不动；越界粘贴返回 too-wide 不改文档", () => {
    const { view, text } = createView(docWithOverflow);
    const table = tableOf(view.state);
    expect(
      commitTableCellRange(
        view,
        { recordId: table.id, rowKind: "body", rowIndex: 0, colIndex: 0 },
        [
          ["A", "B"],
          ["C", "D"],
        ],
      ),
    ).toBe("applied");
    expect(text()).toBe(
      "| A | B |\n| --- | --- |\n| A | B | overflow \\| x  |  \n| C | D |\n\n尾巴\n",
    );
    const fresh = createView(docWithOverflow);
    const freshTable = tableOf(fresh.view.state);
    expect(
      commitTableCellRange(
        fresh.view,
        { recordId: freshTable.id, rowKind: "body", rowIndex: 0, colIndex: 1 },
        [["X", "Y"]],
      ),
    ).toBe("too-wide");
    expect(fresh.text()).toBe(docWithOverflow);
  });

  it("切换列对齐只重写分隔行，正文额外格逐字不变", () => {
    const doc = "| A | B |\n| --- | --- |\n| two | three | overflow \\| x  |  \n";
    const { view, text } = createView(doc);
    const table = tableOf(view.state);
    expect(setTableColumnAlignment(view, table.id, 1, "center")).toBe(true);
    expect(text()).toBe("| A | B |\n| --- | :---: |\n| two | three | overflow \\| x  |  \n");
  });
});

describe("结构列操作只改可见列并逐字保留额外格尾部", () => {
  const baseDoc = "| A | B |\n| --- | --- |\n| two | three | overflow \\| x  |  \n| only |\n";
  const hiddenTail = " overflow \\| x  |  ";

  it("插列左/中/右：额外格仍隐藏在可见列之外，原尾部逐字保留", () => {
    for (const [at, expectedHeader, expectedOverflow, expectedShort] of [
      [0, "|  | A | B |", `|  | two | three |${hiddenTail}`, "|  | only |  |"],
      [1, "| A |  | B |", `| two |  | three |${hiddenTail}`, "| only |  |  |"],
      [2, "| A | B |  |", `| two | three |  |${hiddenTail}`, "| only |  |  |"],
    ] as const) {
      const { view, text } = createView(baseDoc);
      expect(insertTableColumn(view, tableOf(view.state).id, at)).toBe(true);
      expect(text()).toBe(
        `${expectedHeader}\n| --- | --- | --- |\n${expectedOverflow}\n${expectedShort}\n`,
      );
      const table = tableOf(view.state);
      expect(table.tableBlock?.columnCount).toBe(3);
      expect(text()).toContain(hiddenTail);
    }
  });

  it("删列：额外格随行左移后仍在新的可见列数之外，原尾部逐字保留", () => {
    const { view, text } = createView(baseDoc);
    expect(deleteTableColumn(view, tableOf(view.state).id, 0)).toBe(true);
    expect(text()).toBe("| B |\n| --- |\n| three | overflow \\| x  |  \n|  |\n");
    expect(tableOf(view.state).tableBlock?.columnCount).toBe(1);

    const second = createView(baseDoc);
    expect(deleteTableColumn(second.view, tableOf(second.view.state).id, 1)).toBe(true);
    expect(second.text()).toBe("| A |\n| --- |\n| two | overflow \\| x  |  \n| only |\n");
    expect(tableOf(second.view.state).tableBlock?.columnCount).toBe(1);
  });

  it("只保留最后一个可见列的删除保护：1 列表格拒绝删列，额外格与文档原样", () => {
    const doc = "| A |\n| --- |\n| x | h1 \\| y | h2 |  \n";
    const { view, text } = createView(doc);
    expect(deleteTableColumn(view, tableOf(view.state).id, 0)).toBe(false);
    expect(text()).toBe(doc);
  });

  it("多个额外格、无尾管道、无首管道、空额外格与不同宽度行都保持边界", () => {
    const cases: readonly {
      readonly label: string;
      readonly doc: string;
      readonly insertAt: number;
      readonly inserted: string;
      readonly deleteAt: number;
      readonly deleted: string;
    }[] = [
      {
        label: "多额外格且尾管道后带空白",
        doc: "| a | b |\n| --- | --- |\n| 1 | 2 | h1 \\| x | h2  |  \n| only |\n",
        insertAt: 2,
        inserted:
          "| a | b |  |\n| --- | --- | --- |\n| 1 | 2 |  | h1 \\| x | h2  |  \n| only |  |  |\n",
        deleteAt: 0,
        deleted: "| b |\n| --- |\n| 2 | h1 \\| x | h2  |  \n|  |\n",
      },
      {
        label: "多额外格且无尾管道",
        doc: "| a | b |\n| --- | --- |\n| 1 | 2 | h1 | h2\n",
        insertAt: 0,
        inserted: "|  | a | b |\n| --- | --- | --- |\n|  | 1 | 2 | h1 | h2\n",
        deleteAt: 1,
        deleted: "| a |\n| --- |\n| 1 | h1 | h2\n",
      },
      {
        label: "无首管道但有尾管道与尾部空白",
        doc: "a | b\n--- | ---\n1 | 2 | h1 \\| x | h2 |  \n",
        insertAt: 1,
        inserted: "a |  | b\n--- | --- | ---\n1 |  | 2 | h1 \\| x | h2 |  \n",
        deleteAt: 0,
        deleted: "b\n---\n2 | h1 \\| x | h2 |  \n",
      },
      {
        label: "无首无尾管道",
        doc: "a | b\n--- | ---\n1 | 2 | h1 \\| x | h2\n",
        insertAt: 2,
        inserted: "a | b | \n--- | --- | ---\n1 | 2 |  | h1 \\| x | h2\n",
        deleteAt: 1,
        deleted: "a\n---\n1 | h1 \\| x | h2\n",
      },
      {
        label: "额外格首格为空且连续管道",
        doc: "| a | b |\n| --- | --- |\n| 1 | 2 || h |\n",
        insertAt: 0,
        inserted: "|  | a | b |\n| --- | --- | --- |\n|  | 1 | 2 || h |\n",
        deleteAt: 0,
        deleted: "| b |\n| --- |\n| 2 || h |\n",
      },
    ];
    for (const testCase of cases) {
      const inserted = createView(testCase.doc);
      expect(
        insertTableColumn(inserted.view, tableOf(inserted.view.state).id, testCase.insertAt),
      ).toBe(true);
      expect(inserted.text()).toBe(testCase.inserted);

      const deleted = createView(testCase.doc);
      expect(
        deleteTableColumn(deleted.view, tableOf(deleted.view.state).id, testCase.deleteAt),
      ).toBe(true);
      expect(deleted.text()).toBe(testCase.deleted);
    }
  });

  it("插行/删行/撤销重做：插行保留既有额外格行原字节；删行整行删除且一次撤销逐字恢复", () => {
    const { view, text } = createView(baseDoc, true);
    const id = tableOf(view.state).id;
    expect(insertTableBodyRow(view, id, 0)).toBe(true);
    expect(text()).toBe(
      "| A | B |\n| --- | --- |\n| two | three | overflow \\| x  |  \n|  |  |\n| only |\n",
    );
    expect(undo(view)).toBe(true);
    expect(text()).toBe(baseDoc);

    const nextId = tableOf(view.state).id;
    expect(deleteTableBodyRow(view, nextId, 0)).toBe(true);
    expect(text()).toBe("| A | B |\n| --- | --- |\n| only |\n");
    expect(undo(view)).toBe(true);
    expect(text()).toBe(baseDoc);
    expect(redo(view)).toBe(true);
    expect(text()).toBe("| A | B |\n| --- | --- |\n| only |\n");
  });

  it("插列/删列/可见格编辑各为单步历史，撤销逐字恢复原额外格尾部", () => {
    const mutations: readonly ((view: EditorView, id: string) => boolean)[] = [
      (view, id) => insertTableColumn(view, id, 1),
      (view, id) => deleteTableColumn(view, id, 0),
      (view, id) =>
        commitTableCell(view, { recordId: id, rowKind: "body", rowIndex: 0, colIndex: 1 }, "改"),
    ];
    for (const mutate of mutations) {
      const { view, text } = createView(baseDoc, true);
      const id = tableOf(view.state).id;
      expect(mutate(view, id)).toBe(true);
      const changed = text();
      expect(changed).not.toBe(baseDoc);
      expect(changed).toContain(hiddenTail);
      expect(undo(view)).toBe(true);
      expect(text()).toBe(baseDoc);
      expect(redo(view)).toBe(true);
      expect(text()).toBe(changed);
    }
  });
});
