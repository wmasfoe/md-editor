// @vitest-environment jsdom
/**
 * @file table-cell-lines.test.ts
 * @description 表格单元格内换行的统一映射回归：
 *
 * - 有效 `<br>` 各种写法都识别为换行，写回保留原始写法（`<BR />`、带属性等）；
 * - 行内代码、转义尖括号、实体文本保持字面（不换行）；
 * - DOM 读写契约（文本 + `<br>`，末尾空行填充 `<br>` 只撑行盒、不算换行）；
 * - TSV 引号约定（格内换行/制表符/双引号不破坏矩形结构）。
 */
import { describe, expect, it } from "vitest";
import { isLineBreakHtmlTag, matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";
import {
  LINE_BREAK_SOURCE,
  normalizeCellLineBreaks,
  splitCellVisualLines,
} from "../../src/wysiwyg/widgets/table/line-break-tags.ts";
import {
  createLineBoxFiller,
  isLineBoxFiller,
  readCellEditorContent,
  setCellEditorContent,
} from "../../src/wysiwyg/widgets/table/cell-dom.ts";
import {
  parseCellRangeTsv,
  serializeCellRangeTsv,
} from "../../src/wysiwyg/widgets/table/cell-range-tsv.ts";
import { encodeTableCellDisplay } from "../../src/wysiwyg/widgets/table/cell-text.ts";

describe("行内换行标签识别", () => {
  it("接受全部合法的 br 写法（含大小写与属性）", () => {
    for (const tag of [
      "<br>",
      "<br/>",
      "<br />",
      "<BR>",
      "<Br>",
      "<br >",
      '<br title="a>b">',
      "<br class='x'>",
    ]) {
      expect(isLineBreakHtmlTag(tag)).toBe(true);
      expect(matchLineBreakHtmlTagPrefix(`${tag}乙`)).toBe(tag);
    }
  });

  it("拒绝近似但不合法的写法", () => {
    for (const raw of ["<brx>", "<br-x>", "<br 3>", "<br / >", "<b>", "<br", "</br>"]) {
      expect(matchLineBreakHtmlTagPrefix(raw)).toBeNull();
    }
  });

  it("识别换行并跳过行内代码、转义与实体", () => {
    expect(splitCellVisualLines("甲<br />乙")).toEqual(["甲", "乙"]);
    expect(splitCellVisualLines("甲<br><br>乙")).toEqual(["甲", "", "乙"]);
    expect(splitCellVisualLines("`甲<br>乙`")).toEqual(["`甲<br>乙`"]);
    expect(splitCellVisualLines("``a ` <br> b``")).toEqual(["``a ` <br> b``"]);
    expect(splitCellVisualLines("甲\\<br>乙")).toEqual(["甲\\<br>乙"]);
    expect(splitCellVisualLines("甲&lt;br&gt;乙")).toEqual(["甲&lt;br&gt;乙"]);
  });

  it("要求代码段结束串与开头等长（CommonMark）", () => {
    // 单反引号开头，中间的 `` 长度不等不算结束，只能由末尾单个反引号闭合。
    expect(splitCellVisualLines("`a<br>``b`")).toEqual(["`a<br>``b`"]);
    // 双反引号开头可由 `` 闭合，里面的 <br> 仍是代码字面量。
    expect(splitCellVisualLines("``a`<br>``")).toEqual(["``a`<br>``"]);
  });
});

describe("展示文本 → 源码单元文本（保留原写法）", () => {
  it("既有标签原样保留，不改成统一写法", () => {
    expect(normalizeCellLineBreaks("甲<BR />乙")).toBe("甲<BR />乙");
    expect(normalizeCellLineBreaks('甲<br title="旧>值">乙')).toBe('甲<br title="旧>值">乙');
    expect(normalizeCellLineBreaks("甲<Br/>乙<BR />丙")).toBe("甲<Br/>乙<BR />丙");
  });

  it("真实换行（文本/粘贴）写成 <br>，用于新增的 Shift+Enter", () => {
    expect(normalizeCellLineBreaks("甲\n乙")).toBe(`甲${LINE_BREAK_SOURCE}乙`);
    expect(encodeTableCellDisplay(normalizeCellLineBreaks("甲\n乙"))).toBe("甲<br>乙");
    expect(encodeTableCellDisplay(normalizeCellLineBreaks("甲\n乙|丙"))).toBe("甲<br>乙\\|丙");
  });

  it("行内代码与转义不产生换行", () => {
    expect(normalizeCellLineBreaks("`甲<br>乙`")).toBe("`甲<br>乙`");
    expect(normalizeCellLineBreaks("甲\\<br>乙")).toBe("甲\\<br>乙");
  });
});

function makeEditor(): HTMLElement {
  const editor = document.createElement("div");
  editor.contentEditable = "plaintext-only";
  document.body.append(editor);
  return editor;
}

describe("单元格 DOM 读写契约", () => {
  it("写入把换行标签转成 <br> 元素、文本不含标签；读回还原原始写法", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<BR />乙<br>丙");
    expect(editor.textContent).not.toContain("<br");
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(readCellEditorContent(editor)).toBe("甲<BR />乙<br>丙");
    editor.remove();
  });

  it("末尾换行补填充 <br> 撑行盒，读取时跳过（不算多一行）", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<br>");
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(isLineBoxFiller(editor.lastChild as Node)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });

  it("用户内容里的真实 U+200B 原样保留（不会被当成占位清掉）", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲\u200b乙");
    expect(readCellEditorContent(editor)).toBe("甲\u200b乙");
    editor.remove();
  });

  it("填充 <br> 与语义 <br> 区分：删除语义 <br> 后读回不含换行", () => {
    const editor = makeEditor();
    setCellEditorContent(editor, "甲<br>");
    const [semantic] = [...editor.querySelectorAll("br")];
    semantic?.remove();
    expect(readCellEditorContent(editor)).toBe("甲");
    editor.remove();
  });

  it("createLineBoxFiller 创建的节点被识别为填充", () => {
    const filler = createLineBoxFiller(document);
    expect(isLineBoxFiller(filler)).toBe(true);
    expect(readCellEditorContent(filler as unknown as HTMLElement)).toBe("");
  });
});

describe("矩形 TSV 引号约定", () => {
  it("含换行/制表符/双引号的字段加引号，内部双引号成对转义", () => {
    expect(
      serializeCellRangeTsv([
        ["甲\n乙", "a|b"],
        ["丙", "丁"],
      ]),
    ).toBe('"甲\n乙"\ta|b\n丙\t丁');
    expect(serializeCellRangeTsv([['甲"乙']])).toBe('"甲""乙"');
    expect(serializeCellRangeTsv([["甲\t乙"]])).toBe('"甲\t乙"');
  });

  it("解析还原矩形（含引号内换行与成对引号）", () => {
    expect(parseCellRangeTsv('"甲\n乙"\ta|b\n丙\t丁')).toEqual([
      ["甲\n乙", "a|b"],
      ["丙", "丁"],
    ]);
    expect(parseCellRangeTsv('"甲""乙"\t丙\n丁\t戊')).toEqual([
      ['甲"乙', "丙"],
      ["丁", "戊"],
    ]);
    // 外部软件导出的 CRLF 行尾与末尾换行不产生多余空行。
    expect(parseCellRangeTsv('"甲\r\n乙"\t丙\r\n丁\t戊\r\n')).toEqual([
      ["甲\n乙", "丙"],
      ["丁", "戊"],
    ]);
  });

  it("不含制表符的单格文本不会被误判成多列矩形", () => {
    const rows = parseCellRangeTsv('He said "hi".');
    expect(rows).toEqual([['He said "hi".']]);
    expect(rows.some((row) => row.length > 1)).toBe(false);
  });
});

function makeFocusedEditor(content: string): HTMLElement {
  const editor = makeEditor();
  setCellEditorContent(editor, content);
  editor.focus();
  return editor;
}

function placeCaretAtEnd(editor: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe("单元格内 Shift+Enter 换行与撤销", () => {
  it("在末尾插入换行：语义 <br> + 行盒填充，读回为甲<br>", async () => {
    const { insertCellLineBreak } =
      await import("../../src/wysiwyg/widgets/table/cell-line-break.ts");
    const editor = makeFocusedEditor("甲");
    placeCaretAtEnd(editor);
    expect(insertCellLineBreak(editor)).toBe(true);
    expect(editor.querySelectorAll("br").length).toBe(2);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });

  it("撤销撤回换行、重做恢复换行", async () => {
    const { insertCellLineBreak } =
      await import("../../src/wysiwyg/widgets/table/cell-line-break.ts");
    const { applyCellHistoryEdit, undoCellHistory, redoCellHistory, prepareCellHistory } =
      await import("../../src/wysiwyg/widgets/table/cell-history.ts");
    const editor = makeFocusedEditor("甲");
    placeCaretAtEnd(editor);
    prepareCellHistory(editor);
    expect(applyCellHistoryEdit(editor, "break", () => insertCellLineBreak(editor))).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    expect(undoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲");
    expect(undoCellHistory(editor)).toBe(false);
    expect(redoCellHistory(editor)).toBe(true);
    expect(readCellEditorContent(editor)).toBe("甲<br>");
    editor.remove();
  });
});
