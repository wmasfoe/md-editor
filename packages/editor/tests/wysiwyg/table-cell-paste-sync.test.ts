// @vitest-environment jsdom
/**
 * @file table-cell-paste-sync.test.ts
 * @description 矩形粘贴后的活动格 DOM 与已提交源码一致性回归。
 *
 * 活动格在 `updateDOM` 里被跳过文本同步（防打断输入），因此粘贴处理器必须用
 * **本次实际提交结果**刷新它的 DOM，而不是剪贴板视觉文本。若照剪贴板写，
 * DOM（`A<br>B`）与源码（`A<BR />B`）不一致，失焦提交会再发一个事务单独改写首格：
 * contentRevision 1→2，一次撤销只回写法、另格变更撤不掉（真实混合内容回贴缺陷）。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";
import {
  readCellEditorContent,
  setCellEditorContent,
} from "../../src/wysiwyg/widgets/table/cell-dom.ts";

function createView(doc: string): { view: EditorView; getState: () => EditorState } {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      editorModeField,
      markdownRangeIndexField,
      configureWysiwygProjectionFeatures(["tables"]),
      wysiwygProjectionField,
      wysiwygChangeProtection,
    ],
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    destroy() {},
  } as unknown as EditorView;
  return { view, getState: () => state };
}

describe("混合内容矩形粘贴后的活动格 DOM 与已提交源码一致（失焦不重复写）", () => {
  // 复现路径：2×2 拷贝贴到另一个 2×2，首格逻辑内容相同、另一格不同。
  // 活动格在 updateDOM 里被跳过文本同步，粘贴处理器必须用**实际提交结果**刷新它，
  // 否则 DOM（剪贴板视觉文本 `A<br>B`）与源码（`A<BR />B`）不一致，失焦会再发一个
  // 事务单独改写首格：contentRevision 1→2，一次撤销只回写法、另格变更撤不掉。
  function setup(doc: string) {
    const { view, getState } = createView(doc);
    const table = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-table-widget";
    wrapper.dataset.recordId = table.id;
    const makeCell = (rowKind: string, rowIndex: number, colIndex: number) => {
      const cell = document.createElement("td");
      cell.className = "cm-md-table-widget__cell";
      cell.dataset.rowKind = rowKind;
      cell.dataset.rowIndex = String(rowIndex);
      cell.dataset.colIndex = String(colIndex);
      const editor = document.createElement("div");
      editor.className = "cm-md-table-widget__cell-editor";
      editor.contentEditable = "plaintext-only";
      cell.append(editor);
      wrapper.append(cell);
      return { cell, editor };
    };
    const anchor = makeCell("body", 0, 0);
    document.body.append(wrapper);
    return { view, getState, table, wrapper, anchor };
  }

  it("首格逻辑内容相同 ⇒ 保留它自己的源码写法，失焦不再改写", async () => {
    const { handleCellPaste } = await import("../../src/wysiwyg/widgets/table/cell-clipboard.ts");
    const { commitCellOnFocusOut } = await import("../../src/wysiwyg/widgets/table/commit.ts");
    const dest = "| A | B |\n| --- | --- |\n| A<BR />B | a\\|b |\n| 甲<BR />乙 | 临时 |\n\n后文";
    const { view, getState, table, wrapper, anchor } = setup(dest);
    // 活动格 DOM 按源码写入：`A<BR />B`（与源码一致）。
    setCellEditorContent(anchor.editor, "A<BR />B");
    anchor.editor.focus();

    const range = document.createRange();
    range.selectNodeContents(anchor.editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const pasted = '"A\nB"\ta|b\n"甲\n乙"\t最后一格';
    const event = {
      target: anchor.editor,
      clipboardData: { getData: (type: string) => (type === "text/plain" ? pasted : "") },
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    expect(handleCellPaste(event as unknown as Event, view, wrapper, table.id)).toBe(true);

    const afterPaste = getState().doc.toString();
    // 首格源码写法保持不变，另一格被正确改写。
    expect(afterPaste).toBe(
      "| A | B |\n| --- | --- |\n| A<BR />B | a\\|b |\n| 甲<BR />乙 | 最后一格 |\n\n后文",
    );
    // 活动格 DOM 必须与源码一致（否则失焦会写回标准 <br>）。
    expect(readCellEditorContent(anchor.editor)).toBe("A<BR />B");

    // 失焦提交：无未提交输入 ⇒ 不发事务，源码逐字不变。
    const tableAfter = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    const value = {
      recordId: tableAfter.id,
      headerCells: ["A", "B"],
      bodyRows: [
        ["A<BR />B", "a|b"],
        ["甲<BR />乙", "最后一格"],
      ],
      alignments: ["none", "none"],
      selected: false,
    };
    commitCellOnFocusOut(view, wrapper, anchor.cell, value as never);
    expect(getState().doc.toString()).toBe(afterPaste);

    anchor.editor.blur();
    wrapper.remove();
  });

  it('带属性标签（A<Br title="keep" />B）同样不被改写成标准 <br>', async () => {
    const { handleCellPaste } = await import("../../src/wysiwyg/widgets/table/cell-clipboard.ts");
    const { commitCellOnFocusOut } = await import("../../src/wysiwyg/widgets/table/commit.ts");
    const dest =
      '| A | B |\n| --- | --- |\n| A<Br title="keep" />B | 临时 |\n| 甲<BR />乙 | 最后一格 |\n\n后文';
    const { view, getState, table, wrapper, anchor } = setup(dest);
    setCellEditorContent(anchor.editor, 'A<Br title="keep" />B');
    anchor.editor.focus();
    const range = document.createRange();
    range.selectNodeContents(anchor.editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const pasted = '"A\nB"\ta|b\n"甲\n乙"\t最后一格';
    const event = {
      target: anchor.editor,
      clipboardData: { getData: (type: string) => (type === "text/plain" ? pasted : "") },
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    expect(handleCellPaste(event as unknown as Event, view, wrapper, table.id)).toBe(true);
    const afterPaste = getState().doc.toString();
    expect(afterPaste).toBe(
      '| A | B |\n| --- | --- |\n| A<Br title="keep" />B | a\\|b |\n| 甲<BR />乙 | 最后一格 |\n\n后文',
    );
    expect(readCellEditorContent(anchor.editor)).toBe('A<Br title="keep" />B');

    const tableAfter = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    const value = {
      recordId: tableAfter.id,
      headerCells: ["A", "B"],
      bodyRows: [
        ['A<Br title="keep" />B', "a|b"],
        ["甲<BR />乙", "最后一格"],
      ],
      alignments: ["none", "none"],
      selected: false,
    };
    commitCellOnFocusOut(view, wrapper, anchor.cell, value as never);
    expect(getState().doc.toString()).toBe(afterPaste);
    anchor.editor.blur();
    wrapper.remove();
  });

  it("首格内容真的改变时，DOM 按实际写入结果同步（不丢新值、不改写其它格）", async () => {
    const { handleCellPaste } = await import("../../src/wysiwyg/widgets/table/cell-clipboard.ts");
    const dest = "| A | B |\n| --- | --- |\n| 旧<BR />值 | 临时 |\n\n后文";
    const { view, getState, table, wrapper, anchor } = setup(dest);
    setCellEditorContent(anchor.editor, "旧<BR />值");
    anchor.editor.focus();
    const range = document.createRange();
    range.selectNodeContents(anchor.editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const pasted = '"新\n值"\ta|b';
    const event = {
      target: anchor.editor,
      clipboardData: { getData: (type: string) => (type === "text/plain" ? pasted : "") },
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    expect(handleCellPaste(event as unknown as Event, view, wrapper, table.id)).toBe(true);
    // 内容真的变了 ⇒ 用受控 <br> 标准写法写入，DOM 与源码一致。
    expect(getState().doc.toString()).toBe(
      "| A | B |\n| --- | --- |\n| 新<br>值 | a\\|b |\n\n后文",
    );
    expect(readCellEditorContent(anchor.editor)).toBe("新<br>值");
    anchor.editor.blur();
    wrapper.remove();
  });

  it("粘贴后失焦同步不会压制下一次真实修改（未提交键入照常提交）", async () => {
    const { handleCellPaste } = await import("../../src/wysiwyg/widgets/table/cell-clipboard.ts");
    const { commitCellOnFocusOut } = await import("../../src/wysiwyg/widgets/table/commit.ts");
    const dest = "| A | B |\n| --- | --- |\n| A<BR />B | a\\|b |\n| 甲<BR />乙 | 临时 |\n\n后文";
    const { view, getState, table, wrapper, anchor } = setup(dest);
    setCellEditorContent(anchor.editor, "A<BR />B");
    anchor.editor.focus();
    const range = document.createRange();
    range.selectNodeContents(anchor.editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const pasted = '"A\nB"\ta|b\n"甲\n乙"\t最后一格';
    const event = {
      target: anchor.editor,
      clipboardData: { getData: (type: string) => (type === "text/plain" ? pasted : "") },
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    expect(handleCellPaste(event as unknown as Event, view, wrapper, table.id)).toBe(true);
    const afterPaste = getState().doc.toString();

    // 粘贴后再真实键入：DOM 变了、源码未变 ⇒ 失焦必须照常提交（未被压制）。
    setCellEditorContent(anchor.editor, "A<BR />B加");
    const tableAfter = getState().field(markdownRangeIndexField).byKind("table")[0]!;
    const value = {
      recordId: tableAfter.id,
      headerCells: ["A", "B"],
      bodyRows: [
        ["A<BR />B", "a|b"],
        ["甲<BR />乙", "最后一格"],
      ],
      alignments: ["none", "none"],
      selected: false,
    };
    commitCellOnFocusOut(view, wrapper, anchor.cell, value as never);
    // 原标签写法保留，新键入的文字落进源码（一次真实修改照常生效）。
    expect(getState().doc.toString()).toBe(
      "| A | B |\n| --- | --- |\n| A<BR />B加 | a\\|b |\n| 甲<BR />乙 | 最后一格 |\n\n后文",
    );
    expect(getState().doc.toString()).not.toBe(afterPaste);
    anchor.editor.blur();
    wrapper.remove();
  });
});
