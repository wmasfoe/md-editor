// @vitest-environment jsdom
/**
 * @file table-drag-guard.test.ts
 * @description 表格网格内拖拽的跨平台契约：拦掉浏览器原生文本拖放 + 清掉起始单元格残留选区。
 *
 * 为什么需要这条测试：
 * 把 Browser E2E 迁到 ubuntu 后，`apps/desktop/e2e/codemirror-m3-table.spec.ts` 的
 * “拖拽选格”在 Linux Chromium 上稳定失败（两次 attempt 都是 0 个 `--range-selected`）。
 * trace 证据显示单元格文字被原生 drag-and-drop 搬走（表头 `Header A` → `er A`，
 * 目标格 `4` → `Head4`），也就是说浏览器把“从文字选区开始拖拽”理解成了移动文本，
 * 网格自己的 pointermove 选区一次都没命中。网格内拖拽的语义只能是“跨单元格选区”，
 * 因此 widget 必须在 wrapper 上拦掉 `dragstart`，并在跨格拖拽时清掉残留的原生选区。
 *
 * 行为回归见 `apps/desktop/e2e/codemirror-m3-table.spec.ts`。
 */
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { WysiwygDiagnostics } from "../../../src/diagnostics.ts";
import { TableGridWidget } from "../../../src/wysiwyg/widgets/table/index.ts";

const DOC = "| A | B |\n| --- | --- |\n| 1 | 2 |";

interface MountedTable {
  readonly view: EditorView;
  readonly widget: TableGridWidget;
  readonly dom: HTMLElement;
  readonly cells: readonly HTMLElement[];
  readonly unmount: () => void;
}

function mountTable(): MountedTable {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc: DOC }) });
  const widget = new TableGridWidget({
    recordId: "table-1",
    selected: false,
    headerCells: ["A", "B"],
    bodyRows: [["1", "2"]],
    alignments: ["none", "none"],
    diagnostics: new WysiwygDiagnostics(),
  });
  const dom = widget.toDOM(view);
  // 必须把 widget 挂进文档：jsdom 的 Selection.addRange 会忽略未连接节点里的 Range，
  // 而“清掉起始单元格残留选区”正是本测试要验证的行为。
  parent.append(dom);
  const cells = [...dom.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")];
  return {
    view,
    widget,
    dom,
    cells,
    unmount: () => {
      widget.destroy(dom);
      view.destroy();
      dom.remove();
    },
  };
}

describe("TableGridWidget native drag-and-drop guard", () => {
  it("prevents native text drag-and-drop inside the grid and unbinds on destroy", () => {
    const { view, widget, dom, unmount } = mountTable();
    try {
      // 原生文本拖放会把单元格文字搬进另一个格子；网格内拖拽必须只表达“跨格选区”。
      const dragstart = new Event("dragstart", { bubbles: true, cancelable: true });
      dom.dispatchEvent(dragstart);
      expect(dragstart.defaultPrevented).toBe(true);
      expect(view.state.doc.toString()).toBe(DOC);

      // destroy 后必须解绑：CM6 复用/销毁 widget 后残留监听器不能再吞掉拖放。
      widget.destroy(dom);
      const afterDestroy = new Event("dragstart", { bubbles: true, cancelable: true });
      dom.dispatchEvent(afterDestroy);
      expect(afterDestroy.defaultPrevented).toBe(false);
    } finally {
      unmount();
    }
  });

  it("clears the leftover native text selection once a cross-cell drag starts", () => {
    const { view, cells, unmount } = mountTable();
    const selection = document.getSelection();
    if (!selection) throw new Error("jsdom selection is unavailable");
    try {
      const editor = cells[0]?.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
      if (!editor) throw new Error("missing header cell editor");
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      expect(selection.rangeCount).toBe(1);

      // pointerdown 记录锚点；进入另一个单元格的 pointermove 才是“跨格”，此时才清选区
      // （同一格内拖拽仍要保留浏览器原生的文字拖选语义）。
      cells[0]?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      cells[3]?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
      expect(selection.rangeCount).toBe(0);
      expect(
        cells.filter((cell) => cell.classList.contains("cm-md-table-widget__cell--range-selected")),
      ).toHaveLength(4);
      expect(view.state.doc.toString()).toBe(DOC);
    } finally {
      document.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      unmount();
    }
  });
});
