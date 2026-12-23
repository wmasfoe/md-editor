// @vitest-environment jsdom
/**
 * @file table-selection-paste.test.ts
 * @description 表格选区粘贴回归：同尺寸覆盖 / 单值填满 / 反向选择 / 拒绝与提示 /
 * 纯 HTML 提取 / 追加行 / 单格编辑保留 / 提交后全表 DOM 刷新、焦点选区保留、失焦不重复写与一步撤销重做。
 */
import { markdown } from "@codemirror/lang-markdown";
import { history } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import { aiSuggestionField } from "../../src/wysiwyg/view/suggestion.ts";
import { readCellEditorContent } from "../../src/wysiwyg/widgets/table/cell-dom.ts";
import { handleCellPaste } from "../../src/wysiwyg/widgets/table/cell-clipboard.ts";
import { applyCellHistoryEdit } from "../../src/wysiwyg/widgets/table/cell-history.ts";
import { TABLE_PASTE_NOTICE } from "../../src/wysiwyg/widgets/table/cell-selection.ts";

const DOC = [
  "| H1 | H2 | H3 | H4 |",
  "| --- | --- | --- | --- |",
  "| R1C1 | R1C2 | R1C3 | R1C4 |",
  "| R2C1 | R2C2 | R2C3 | R2C4 |",
  "| R3C1 | R3C2 | R3C3 | R3C4 |",
  "| R4C1 | R4C2 | R4C3 | R4C4 |",
  "",
  "后文 OUTSIDE-POST",
].join("\n");

const views: EditorView[] = [];

afterEach(() => {
  for (const view of views) {
    view.destroy();
  }
  views.length = 0;
  document.body.replaceChildren();
  delete (window as unknown as { __pwned?: unknown }).__pwned;
});

interface MountedView {
  readonly view: EditorView;
  readonly docChanges: string[];
}

function mountView(doc = DOC): MountedView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const docChanges: string[] = [];
  const state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      history(),
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["tables"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
      aiSuggestionField,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          docChanges.push(update.state.doc.toString());
        }
      }),
    ],
  });
  const view = new EditorView({ parent, state });
  views.push(view);
  return { view, docChanges };
}

function wrapperOf(view: EditorView): HTMLElement {
  const wrapper = view.dom.querySelector<HTMLElement>(".cm-md-table-widget");
  if (!wrapper) {
    throw new Error("table widget not mounted");
  }
  return wrapper;
}

function cellAt(
  view: EditorView,
  rowKind: "header" | "body",
  rowIndex: number,
  colIndex: number,
): HTMLElement {
  const cell = wrapperOf(view).querySelector<HTMLElement>(
    `.cm-md-table-widget__cell[data-row-kind="${rowKind}"][data-row-index="${rowIndex}"][data-col-index="${colIndex}"]`,
  );
  if (!cell) {
    throw new Error(`missing cell ${rowKind}:${rowIndex}:${colIndex}`);
  }
  return cell;
}

function editorAt(
  view: EditorView,
  rowKind: "header" | "body",
  rowIndex: number,
  colIndex: number,
): HTMLElement {
  const cell = cellAt(view, rowKind, rowIndex, colIndex);
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
  if (!editor) {
    throw new Error("missing cell editor");
  }
  return editor;
}

interface GridPoint {
  readonly kind: "header" | "body";
  readonly row: number;
  readonly col: number;
}

function absRowOfGridPoint(point: GridPoint): number {
  return point.kind === "header" ? 0 : point.row + 1;
}

function selectRect(view: EditorView, from: GridPoint, to: GridPoint, focusAt = from): void {
  const minRow = Math.min(absRowOfGridPoint(from), absRowOfGridPoint(to));
  const maxRow = Math.max(absRowOfGridPoint(from), absRowOfGridPoint(to));
  const minCol = Math.min(from.col, to.col);
  const maxCol = Math.max(from.col, to.col);
  const focusEditor = editorAt(
    view,
    focusAt.kind,
    focusAt.kind === "header" ? 0 : focusAt.row,
    focusAt.col,
  );
  focusEditor.focus();
  const cells = [...wrapperOf(view).querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")];
  for (const cell of cells) {
    const kind = cell.dataset.rowKind as "header" | "body";
    const row = Number(cell.dataset.rowIndex);
    const col = Number(cell.dataset.colIndex);
    const absolute = kind === "header" ? 0 : row + 1;
    const selected = absolute >= minRow && absolute <= maxRow && col >= minCol && col <= maxCol;
    cell.classList.toggle("cm-md-table-widget__cell--range-selected", selected);
  }
}

function paste(
  view: EditorView,
  target: HTMLElement,
  payload: { readonly plain?: string; readonly html?: string; readonly internal?: string },
): { readonly handled: boolean; readonly prevented: boolean; readonly stopped: boolean } {
  let prevented = false;
  let stopped = false;
  const values: Record<string, string> = {
    "text/plain": payload.plain ?? "",
    "text/html": payload.html ?? "",
    "application/x-inkpoint-cell-range": payload.internal ?? "",
  };
  const event = {
    target,
    clipboardData: {
      getData: (type: string) => values[type] ?? "",
    },
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  } as unknown as Event;
  const handled = handleCellPaste(event, view, wrapperOf(view), wrapperOf(view).dataset.recordId!);
  return { handled, prevented, stopped };
}

function visibleCells(view: EditorView): Map<string, string> {
  const map = new Map<string, string>();
  for (const cell of wrapperOf(view).querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")) {
    const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
    map.set(
      `${cell.dataset.rowKind}:${cell.dataset.rowIndex}:${cell.dataset.colIndex}`,
      editor ? readCellEditorContent(editor) : "",
    );
  }
  return map;
}

function noticeOf(view: EditorView): HTMLElement | null {
  return wrapperOf(view).querySelector<HTMLElement>("[data-table-paste-notice]");
}

function selectedCount(view: EditorView): number {
  return wrapperOf(view).querySelectorAll(".cm-md-table-widget__cell--range-selected").length;
}

describe("表格选区粘贴", () => {
  it("同尺寸 3×2 覆盖：单事务同步源码与全部可见 DOM，保留焦点选区，失焦不重复写", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 2, col: 1 });
    docChanges.length = 0;

    const result = paste(view, editorAt(view, "body", 0, 0), {
      plain: "P11\tP12\nP21\tP22\nP31\tP32",
    });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(1);
    const expected = DOC.replace(
      "| R1C1 | R1C2 | R1C3 | R1C4 |\n| R2C1 | R2C2 | R2C3 | R2C4 |\n| R3C1 | R3C2 | R3C3 | R3C4 |",
      "| P11 | P12 | R1C3 | R1C4 |\n| P21 | P22 | R2C3 | R2C4 |\n| P31 | P32 | R3C3 | R3C4 |",
    );
    expect(view.state.doc.toString()).toBe(expected);

    const cells = visibleCells(view);
    expect(cells.get("body:0:0")).toBe("P11");
    expect(cells.get("body:0:1")).toBe("P12");
    expect(cells.get("body:1:0")).toBe("P21");
    expect(cells.get("body:1:1")).toBe("P22");
    expect(cells.get("body:2:0")).toBe("P31");
    expect(cells.get("body:2:1")).toBe("P32");
    expect(cells.get("body:0:2")).toBe("R1C3");
    expect(cells.get("body:3:0")).toBe("R4C1");
    expect(document.activeElement).toBe(editorAt(view, "body", 0, 0));
    expect(selectedCount(view)).toBe(6);
    expect(noticeOf(view)).toBeNull();

    // 真实失焦路径：可见 DOM 已与源码一致 ⇒ 不产生第二个事务。
    editorAt(view, "body", 0, 0).blur();
    expect(docChanges).toHaveLength(1);
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("多格选区单值填满：普通单值与 HTML 单格表都填满选区", () => {
    const first = mountView();
    selectRect(first.view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 2, col: 1 });
    first.docChanges.length = 0;
    expect(paste(first.view, editorAt(first.view, "body", 0, 0), { plain: "FILL" })).toEqual({
      handled: true,
      prevented: true,
      stopped: true,
    });
    expect(first.docChanges).toHaveLength(1);
    expect(
      first.view.state.doc
        .toString()
        .includes(
          "| FILL | FILL | R1C3 | R1C4 |\n| FILL | FILL | R2C3 | R2C4 |\n| FILL | FILL | R3C3 | R3C4 |",
        ),
    ).toBe(true);
    expect(visibleCells(first.view).get("body:2:1")).toBe("FILL");
    expect(first.view.state.selection.main.head).toBeGreaterThanOrEqual(0);
    expect(document.activeElement).toBe(editorAt(first.view, "body", 0, 0));
    expect(selectedCount(first.view)).toBe(6);

    const second = mountView();
    selectRect(second.view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
    second.docChanges.length = 0;
    expect(
      paste(second.view, editorAt(second.view, "body", 0, 0), {
        plain: "FILL2",
        html: "<table><tr><td>FILL2</td></tr></table>",
      }).handled,
    ).toBe(true);
    expect(second.docChanges).toHaveLength(1);
    const cells = visibleCells(second.view);
    expect(cells.get("body:0:0")).toBe("FILL2");
    expect(cells.get("body:0:1")).toBe("FILL2");
    expect(cells.get("body:1:0")).toBe("FILL2");
    expect(cells.get("body:1:1")).toBe("FILL2");
  });

  it("反向选择：按选区左上角写入，焦点留在原活动格，选区保持", () => {
    const { view, docChanges } = mountView();
    // 从右下拖到左上：焦点在 body 2:2，但选区左上角是 body 1:1。
    selectRect(
      view,
      { kind: "body", row: 2, col: 2 },
      { kind: "body", row: 1, col: 1 },
      { kind: "body", row: 2, col: 2 },
    );
    docChanges.length = 0;
    expect(paste(view, editorAt(view, "body", 2, 2), { plain: "A1\tA2\nB1\tB2" }).handled).toBe(
      true,
    );
    expect(docChanges).toHaveLength(1);
    expect(view.state.doc.toString()).toContain(
      "| R2C1 | A1 | A2 | R2C4 |\n| R3C1 | B1 | B2 | R3C4 |",
    );
    expect(visibleCells(view).get("body:1:1")).toBe("A1");
    expect(visibleCells(view).get("body:2:2")).toBe("B2");
    expect(document.activeElement).toBe(editorAt(view, "body", 2, 2));
    expect(selectedCount(view)).toBe(4);
  });

  it("尺寸冲突/underfill/超宽：阻止默认粘贴、提示且文档与选区不变", () => {
    const cases: readonly {
      readonly label: string;
      readonly from: GridPoint;
      readonly to: GridPoint;
      readonly plain: string;
      readonly notice: string;
    }[] = [
      {
        label: "选区 2×2，剪贴板 3×2",
        from: { kind: "body", row: 0, col: 0 },
        to: { kind: "body", row: 1, col: 1 },
        plain: "Q11\tQ12\nQ21\tQ22\nQ31\tQ32",
        notice: TABLE_PASTE_NOTICE.sizeMismatch,
      },
      {
        label: "选区 3×2，剪贴板 1×2",
        from: { kind: "body", row: 0, col: 0 },
        to: { kind: "body", row: 2, col: 1 },
        plain: "S11\tS12",
        notice: TABLE_PASTE_NOTICE.sizeMismatch,
      },
      {
        label: "超宽：锚点 col 2，剪贴板 3 列会越界",
        from: { kind: "body", row: 1, col: 2 },
        to: { kind: "body", row: 1, col: 3 },
        plain: "W11\tW12\tW13\nW21\tW22\tW23",
        notice: TABLE_PASTE_NOTICE.tooWide,
      },
    ];
    for (const testCase of cases) {
      const { view, docChanges } = mountView();
      selectRect(view, testCase.from, testCase.to);
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), { plain: testCase.plain });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      const notice = noticeOf(view);
      expect(notice?.hidden).toBe(false);
      expect(notice?.textContent).toBe(testCase.notice);
      expect(selectedCount(view)).toBe(
        (testCase.to.row - testCase.from.row + 1) * (testCase.to.col - testCase.from.col + 1),
      );
    }
  });

  it("无法映射合并格（HTML-only / HTML+plain）全部拒绝并提示", () => {
    const payloads: readonly { readonly plain?: string; readonly html: string }[] = [
      {
        html: '<table><tr><td colspan="2">M-TOP</td><td>R1C3</td></tr><tr><td>R2C1</td><td colspan="2">M-BOT</td></tr></table>',
      },
      {
        plain: "M-TOP\t\tR1C3\nR2C1\tM-BOT\t",
        html: '<table><tr><td colspan="2">M-TOP</td><td>R1C3</td></tr><tr><td>R2C1</td><td colspan="2">M-BOT</td></tr></table>',
      },
    ];
    for (const payload of payloads) {
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 2 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), payload);
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      // 非空目标格原文不变、可见 DOM 不变、无事务且提示可见。
      expect(visibleCells(view).get("body:0:0")).toBe("R1C1");
      expect(visibleCells(view).get("body:0:2")).toBe("R1C3");
      expect(visibleCells(view).get("body:1:0")).toBe("R2C1");
      expect(visibleCells(view).get("body:1:1")).toBe("R2C2");
      expect(noticeOf(view)?.textContent).toBe(TABLE_PASTE_NOTICE.merged);
      expect(noticeOf(view)?.hidden).toBe(false);
    }
  });

  it("纯 HTML 表格（无 text/plain）安全提取并写入，脚本不执行", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 1, col: 1 }, { kind: "body", row: 2, col: 2 });
    docChanges.length = 0;
    const html = `<table><tbody>
      <tr><td>WEB-A1<script>window.__pwned = true;</script></td><td>WEB-B1<img src="http://127.0.0.1:1/x.png"></td></tr>
      <tr><td>WEB-A2</td><td>WEB-B2</td></tr></tbody></table>`;
    const result = paste(view, editorAt(view, "body", 1, 1), { html });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(1);
    expect(view.state.doc.toString()).toContain(
      "| R2C1 | WEB-A1 | WEB-B1 | R2C4 |\n| R3C1 | WEB-A2 | WEB-B2 | R3C4 |",
    );
    expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();
    expect(visibleCells(view).get("body:1:1")).toBe("WEB-A1");
    expect(selectedCount(view)).toBe(4);
  });

  it("含表头的 HTML 3×2 表格贴入 2×2 选区：按尺寸冲突拒绝，不静默截断表头行", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 1, col: 1 }, { kind: "body", row: 2, col: 2 });
    docChanges.length = 0;
    const html = `<table><thead><tr><th>WEB-H1</th><th>WEB-H2</th></tr></thead>
      <tbody><tr><td>WEB-A1</td><td>WEB-B1</td></tr>
      <tr><td>WEB-A2</td><td>WEB-B2</td></tr></tbody></table>`;
    const result = paste(view, editorAt(view, "body", 1, 1), { html });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(DOC);
    expect(noticeOf(view)?.textContent).toBe(TABLE_PASTE_NOTICE.sizeMismatch);
  });

  it("TSV 追加行保留：末行单格与末行选区可追加，不自动扩列", () => {
    const payload = "APP11\tAPP12\nAPP21\tAPP22\nAPP31\tAPP32";
    const expected = DOC.replace(
      "| R4C1 | R4C2 | R4C3 | R4C4 |",
      "| APP11 | APP12 | R4C3 | R4C4 |\n| APP21 | APP22 |  |  |\n| APP31 | APP32 |  |  |",
    );
    {
      // 单格活动格（未拉多格选区）在末行：保留 TSV 追加行。
      const { view, docChanges } = mountView();
      editorAt(view, "body", 3, 0).focus();
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 3, 0), { plain: payload });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toBe(expected);
      expect(document.activeElement).toBe(editorAt(view, "body", 3, 0));
    }
    {
      // 原场景：1×2 选区在末行、剪贴板 3×2 ⇒ 仍允许追加行，焦点与选区保留。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 3, col: 0 }, { kind: "body", row: 3, col: 1 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 3, 0), { plain: payload });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toBe(expected);
      expect(document.activeElement).toBe(editorAt(view, "body", 3, 0));
      expect(selectedCount(view)).toBe(2);
    }
    {
      // 单格超宽：拒绝并提示，不再退回把原始 TSV 插入活动格。
      const { view, docChanges } = mountView();
      editorAt(view, "body", 0, 3).focus();
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 3), { plain: "X\tY" });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      expect(noticeOf(view)?.textContent).toBe(TABLE_PASTE_NOTICE.tooWide);
    }
  });

  it("纯 HTML 单格表（1×1）按单格编辑插入提取文本，脚本内容不进入单元格", () => {
    const { view, docChanges } = mountView();
    const editor = editorAt(view, "body", 0, 0);
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    docChanges.length = 0;
    const result = paste(view, editor, {
      html: "<table><tr><td>SAFE<script>window.__pwned = 1;</script></td></tr></table>",
    });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(0);
    expect(readCellEditorContent(editor)).toBe("SAFE");
    expect((window as unknown as { __pwned?: unknown }).__pwned).toBeUndefined();

    editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    expect(view.state.doc.toString()).toContain("| SAFE | R1C2 | R1C3 | R1C4 |");
  });

  it("单格文本编辑保留：普通单值交回默认粘贴，单格 2×2 TSV 仍按矩形写入", () => {
    {
      const { view, docChanges } = mountView();
      editorAt(view, "body", 0, 0).focus();
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), { plain: "普通单值" });
      expect(result).toEqual({ handled: false, prevented: false, stopped: false });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
    }
    {
      const { view, docChanges } = mountView();
      editorAt(view, "body", 0, 0).focus();
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), { plain: "甲\t乙\n丙\t丁" });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| 甲 | 乙 | R1C3 | R1C4 |\n| 丙 | 丁 | R2C3 | R2C4 |",
      );
    }
  });

  it("带合并格/单格 HTML + 可用 plain 的单格粘贴：显式按 plain 文本插入并正确提交", () => {
    for (const payload of [
      {
        plain: "普通文字",
        html: '<table><tr><td colspan="2">M</td><td>X</td></tr></table>',
      },
      {
        plain: "PLAIN-EXCEL",
        html: "<table><tr><td>HTML-TEXT</td></tr></table>",
      },
    ]) {
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      docChanges.length = 0;
      const result = paste(view, editor, payload);
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(readCellEditorContent(editor)).toBe(payload.plain);
      expect(noticeOf(view)).toBeNull();

      editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(`| ${payload.plain} | R1C2 | R1C3 | R1C4 |`);
    }
  });

  it("plain 不是 TSV（单行/多行 prose）时不压过已提取的 HTML 表格网格", () => {
    {
      // 多格选区：plain 单行 prose，HTML 是尺寸匹配的 2×2 表格。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), {
        plain: "not a tsv prose",
        html: "<table><tr><td>H-A1</td><td>H-B1</td></tr><tr><td>H-A2</td><td>H-B2</td></tr></table>",
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| H-A1 | H-B1 | R1C3 | R1C4 |\n| H-A2 | H-B2 | R2C3 | R2C4 |",
      );
    }
    {
      // 多格选区：plain 多行 prose，HTML 为 2×2 表格。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), {
        plain: "line one\nline two",
        html: "<table><tr><td>P-A1</td><td>P-B1</td></tr><tr><td>P-A2</td><td>P-B2</td></tr></table>",
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| P-A1 | P-B1 | R1C3 | R1C4 |\n| P-A2 | P-B2 | R2C3 | R2C4 |",
      );
    }
    {
      // 单格选单：plain prose + 恰好夹带表格的 HTML（P3 取舍）→ 仅插入 plain，
      // 绝不让原生 paste 把 HTML 表格 DOM 塞进单元格，也不覆盖邻格。
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      docChanges.length = 0;
      const result = paste(view, editor, {
        plain: "prose text",
        html: "<table><tr><td>S-A1</td><td>S-B1</td></tr><tr><td>S-A2</td><td>S-B2</td></tr></table>",
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(readCellEditorContent(editor)).toBe("prose text");
      editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| prose text | R1C2 | R1C3 | R1C4 |\n| R2C1 | R2C2 | R2C3 | R2C4 |",
      );
    }
  });

  it("多格选区 + 非 TSV plain 与合并格 HTML：可直接完成时忽略 HTML，不能完成才拒绝", () => {
    {
      // 单值 FILL 可直接填满 2×2：不因无关 merged HTML 被拒。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), {
        plain: "FILL",
        html: '<table><tr><td colspan="2">M</td><td>X</td></tr></table>',
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| FILL | FILL | R1C3 | R1C4 |\n| FILL | FILL | R2C3 | R2C4 |",
      );
      expect(noticeOf(view)).toBeNull();
    }
    {
      // 2×1 的 plain 多行文本可直接覆盖 2×1 选区：同样忽略无关 merged HTML。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 0 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), {
        plain: "第一行\n第二行",
        html: '<table><tr><td colspan="2">M</td></tr></table>',
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| 第一行 | R1C2 | R1C3 | R1C4 |\n| 第二行 | R2C2 | R2C3 | R2C4 |",
      );
    }
    {
      // 多行 prose（2×1）无法覆盖 2×2 选区且 HTML 合并格无法映射 ⇒ 拒绝并提示。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), {
        plain: "line one\nline two",
        html: '<table><tr><td colspan="2">M</td><td>X</td></tr></table>',
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      expect(noticeOf(view)?.textContent).toBe(TABLE_PASTE_NOTICE.merged);
    }
  });

  it("单格 plain 含 tab + merged HTML：忽略合并格按 TSV 写入；带引号单格 tab 不误判表格", () => {
    {
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      docChanges.length = 0;
      const result = paste(view, editor, {
        plain: "TAB-A\tTAB-B",
        html: '<table><tr><td colspan="2">M</td></tr></table>',
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain("| TAB-A | TAB-B | R1C3 | R1C4 |");
      expect(noticeOf(view)).toBeNull();
    }
    {
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      docChanges.length = 0;
      const result = paste(view, editor, {
        plain: '"A\tB"',
        html: "<table><tr><td>H1</td><td>H2</td></tr></table>",
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(readCellEditorContent(editor)).toBe('"A\tB"');
    }
  });

  it("多格选区单行 plain（非 TSV）与尺寸匹配的 HTML 2×2 网格同时可兼容时走 HTML 网格", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
    docChanges.length = 0;
    const result = paste(view, editorAt(view, "body", 0, 0), {
      plain: "single line prose",
      html: "<table><tr><td>G-A1</td><td>G-B1</td></tr><tr><td>G-A2</td><td>G-B2</td></tr></table>",
    });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(1);
    expect(view.state.doc.toString()).toContain(
      "| G-A1 | G-B1 | R1C3 | R1C4 |\n| G-A2 | G-B2 | R2C3 | R2C4 |",
    );
  });

  it("空白-only plain 不遮住 HTML 网格；trim 仅判空不裁 TSV 首部空列与尾换行", () => {
    {
      // plain 仅为换行：视为不可用 plain，单格贴 HTML 2×2 仍按网格写入。
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      docChanges.length = 0;
      const result = paste(view, editor, {
        plain: "\n",
        html: "<table><tr><td>B-A1</td><td>B-B1</td></tr><tr><td>B-A2</td><td>B-B2</td></tr></table>",
      });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      expect(view.state.doc.toString()).toContain(
        "| B-A1 | B-B1 | R1C3 | R1C4 |\n| B-A2 | B-B2 | R2C3 | R2C4 |",
      );
    }
    {
      // 首部空列 + 尾换行的 TSV：不能先 trim 再解析，否则会丢首列变成尺寸冲突。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 0, col: 2 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), { plain: "\tX\tY\n" });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      const cells = visibleCells(view);
      expect(cells.get("body:0:0")).toBe("");
      expect(cells.get("body:0:1")).toBe("X");
      expect(cells.get("body:0:2")).toBe("Y");
      expect(cells.get("body:0:3")).toBe("R1C4");
      expect(view.state.doc.toString()).toContain("| R2C1 | R2C2 | R2C3 | R2C4 |");
    }
  });

  it("全空 TSV（仅 tab/换行、无 HTML）仍是显式表格：单格与多格选区都能清格", () => {
    const emptyTsv = "\t\t\n\t\t";
    {
      // 多格选区 2×3：按同尺寸覆盖清空 6 格，选区外不变。
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 2 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), { plain: emptyTsv });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      const cells = visibleCells(view);
      for (let row = 0; row < 2; row += 1) {
        for (let col = 0; col < 3; col += 1) {
          expect(cells.get(`body:${row}:${col}`)).toBe("");
        }
      }
      expect(cells.get("body:0:3")).toBe("R1C4");
      expect(cells.get("body:2:0")).toBe("R3C1");
    }
    {
      // 单格活动格：按既有单格 TSV 语义从活动格清空 2×3 区域。
      const { view, docChanges } = mountView();
      const editor = editorAt(view, "body", 0, 0);
      editor.focus();
      docChanges.length = 0;
      const result = paste(view, editor, { plain: emptyTsv });
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(1);
      const cells = visibleCells(view);
      expect(cells.get("body:0:0")).toBe("");
      expect(cells.get("body:1:2")).toBe("");
      expect(cells.get("body:0:3")).toBe("R1C4");
    }
  });

  it("多格选区 + 显式 TSV（尺寸相符）+ 合并格 HTML：按原验收整次拒绝且非空目标原文不变", () => {
    for (const payload of [
      {
        plain: "A\tB\tC\nD\tE\tF",
        html: '<table><tr><td colspan="2">M</td><td>X</td></tr></table>',
      },
    ]) {
      const { view, docChanges } = mountView();
      selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 2 });
      docChanges.length = 0;
      const result = paste(view, editorAt(view, "body", 0, 0), payload);
      expect(result).toEqual({ handled: true, prevented: true, stopped: true });
      expect(docChanges).toHaveLength(0);
      expect(view.state.doc.toString()).toBe(DOC);
      expect(visibleCells(view).get("body:0:0")).toBe("R1C1");
      expect(visibleCells(view).get("body:1:2")).toBe("R2C3");
      expect(noticeOf(view)?.textContent).toBe(TABLE_PASTE_NOTICE.merged);
      expect(noticeOf(view)?.hidden).toBe(false);
    }
  });

  it("多格选区 rich prose + 尺寸不适配的 HTML 表：可单值填满时不被表格覆盖邻格", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 1, col: 1 });
    docChanges.length = 0;
    const result = paste(view, editorAt(view, "body", 0, 0), {
      plain: "FILL2",
      html: "<table><tr><td>X1</td><td>X2</td></tr><tr><td>X3</td><td>X4</td></tr><tr><td>X5</td><td>X6</td></tr></table>",
    });
    expect(result).toEqual({ handled: true, prevented: true, stopped: true });
    expect(docChanges).toHaveLength(1);
    expect(view.state.doc.toString()).toContain(
      "| FILL2 | FILL2 | R1C3 | R1C4 |\n| FILL2 | FILL2 | R2C3 | R2C4 |",
    );
  });

  it("本地单元格历史用尽后转交文档历史；Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z 生效", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 2, col: 1 });
    docChanges.length = 0;
    paste(view, editorAt(view, "body", 0, 0), { plain: "P11\tP12\nP21\tP22\nP31\tP32" });
    const pastedDoc = view.state.doc.toString();
    expect(pastedDoc).not.toBe(DOC);

    // 单元格内本地历史一步（DOM-only），先被本地撤销消费，此时文档源码未变。
    const before = editorAt(view, "body", 0, 0);
    applyCellHistoryEdit(before, "other", () => {
      before.append(before.ownerDocument.createTextNode("X"));
      return true;
    });
    expect(readCellEditorContent(before)).toBe("P11X");

    const press = (key: string, init: KeyboardEventInit = {}) => {
      editorAt(view, "body", 0, 0).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      );
    };
    press("z", { ctrlKey: true });
    expect(readCellEditorContent(editorAt(view, "body", 0, 0))).toBe("P11");
    expect(view.state.doc.toString()).toBe(pastedDoc);

    // 本地历史已到最初状态：再 Ctrl+Z 转交 CM6 文档历史，一步撤销整次粘贴。
    press("z", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe(DOC);
    expect(visibleCells(view).get("body:2:1")).toBe("R3C2");

    // Ctrl+Y 重做；再 Ctrl+Z 后 Ctrl+Shift+Z 重做。
    press("y", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe(pastedDoc);
    press("z", { ctrlKey: true });
    expect(view.state.doc.toString()).toBe(DOC);
    press("Z", { ctrlKey: true, shiftKey: true });
    expect(view.state.doc.toString()).toBe(pastedDoc);
    expect(visibleCells(view).get("body:2:1")).toBe("P32");
  });

  it("追加行后的单元格内撤销/重做可移除并恢复新行", () => {
    const { view } = mountView();
    const editor = editorAt(view, "body", 3, 0);
    editor.focus();
    const payload = "APP11\tAPP12\nAPP21\tAPP22\nAPP31\tAPP32";
    const appendedDoc = DOC.replace(
      "| R4C1 | R4C2 | R4C3 | R4C4 |",
      "| APP11 | APP12 | R4C3 | R4C4 |\n| APP21 | APP22 |  |  |\n| APP31 | APP32 |  |  |",
    );
    expect(paste(view, editor, { plain: payload }).handled).toBe(true);
    expect(view.state.doc.toString()).toBe(appendedDoc);
    expect(document.activeElement).toBe(editorAt(view, "body", 3, 0));

    editorAt(view, "body", 3, 0).dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }),
    );
    expect(view.state.doc.toString()).toBe(DOC);
    expect(wrapperOf(view).querySelectorAll("tbody tr")).toHaveLength(4);
    expect(document.activeElement).toBe(editorAt(view, "body", 3, 0));

    editorAt(view, "body", 3, 0).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(view.state.doc.toString()).toBe(appendedDoc);
    expect(wrapperOf(view).querySelectorAll("tbody tr")).toHaveLength(6);
    expect(visibleCells(view).get("body:5:1")).toBe("APP32");
  });

  it("焦点保留在表格内时 Cmd+Z 一步撤销、Cmd+Shift+Z 重做，并即时刷新全部 DOM", () => {
    const { view, docChanges } = mountView();
    selectRect(view, { kind: "body", row: 0, col: 0 }, { kind: "body", row: 2, col: 1 });
    docChanges.length = 0;
    paste(view, editorAt(view, "body", 0, 0), { plain: "P11\tP12\nP21\tP22\nP31\tP32" });
    const pastedDoc = view.state.doc.toString();
    expect(pastedDoc).not.toBe(DOC);
    expect(document.activeElement).toBe(editorAt(view, "body", 0, 0));

    editorAt(view, "body", 0, 0).dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }),
    );
    expect(view.state.doc.toString()).toBe(DOC);
    expect(visibleCells(view).get("body:2:1")).toBe("R3C2");
    expect(document.activeElement).toBe(editorAt(view, "body", 0, 0));

    editorAt(view, "body", 0, 0).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "z",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(view.state.doc.toString()).toBe(pastedDoc);
    expect(visibleCells(view).get("body:2:1")).toBe("P32");
  });
});
