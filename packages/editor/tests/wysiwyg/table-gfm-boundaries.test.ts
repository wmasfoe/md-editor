/**
 * @file table-gfm-boundaries.test.ts
 * @description GFM 表格扩展（0.29-gfm）适用边界的回归锁定：规范样例 #198–#205 中
 * 与列结构/表格边界相关的部分。
 *
 * 关注点：这些边界决定“表格记录是否存在 / 有多少列 / 哪一段属于表格”，
 * 本次行内格式显示与固定列渲染不得改变解析与索引边界，也不得改写任何源码字节。
 */
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import {
  splitTableRowCells,
  splitTableRowCellsWithOffsets,
} from "../../src/wysiwyg/projections/table-projection.ts";

function createState(doc: string): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: [
      markdown({ extensions: M1_MARKDOWN_EXTENSIONS, addKeymap: false }),
      markdownRangeIndexField,
    ],
  });
}

describe("GFM 表格适用边界（#198–#205）", () => {
  it("#198/#200：正文行少列/多列时表格被识别，列数由表头分隔行决定", () => {
    const doc = ["| abc | def |", "| --- | --- |", "| bar |", "| bar | baz | boo |", ""].join("\n");
    const state = createState(doc);
    const table = state.field(markdownRangeIndexField).byKind("table")[0]!;
    expect(table).toBeDefined();
    expect(table.tableBlock?.columnCount).toBe(2);
    expect(table.tableBlock?.bodyRowCount).toBe(2);
    expect(state.doc.toString()).toBe(doc);
  });

  it("#199：表头与分隔行列数不一致不构成表格（保持源码，不产生表格记录）", () => {
    const doc = ["| abc | def |", "| --- |", "| bar |", ""].join("\n");
    const state = createState(doc);
    expect(state.field(markdownRangeIndexField).byKind("table")).toEqual([]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("#202：单元格内转义管道不拆分列，源码反斜杠字节保留", () => {
    const doc = ["| f\\|oo | b **\\|** im |", "| --- | --- |", "| `x\\|y` | a |", ""].join("\n");
    const state = createState(doc);
    const table = state.field(markdownRangeIndexField).byKind("table")[0]!;
    expect(table).toBeDefined();
    expect(table.tableBlock?.columnCount).toBe(2);
    const headerLine = state.sliceDoc(
      table.tableBlock!.headerRowRange!.from,
      table.tableBlock!.headerRowRange!.to,
    );
    expect(splitTableRowCells(headerLine, table.tableBlock!.hasLeadingPipes)).toEqual([
      "f\\|oo",
      "b **\\|** im",
    ]);
    const bodyLine = state.sliceDoc(
      table.tableBlock!.bodyRowRanges[0]!.from,
      table.tableBlock!.bodyRowRanges[0]!.to,
    );
    expect(splitTableRowCells(bodyLine, table.tableBlock!.hasLeadingPipes)).toEqual([
      "`x\\|y`",
      "a",
    ]);
    // 带偏移切分与不带偏移切分单元格文本一致。
    expect(
      splitTableRowCellsWithOffsets(headerLine, table.tableBlock!.hasLeadingPipes).map(
        (cell) => cell.text,
      ),
    ).toEqual(["f\\|oo", "b **\\|** im"]);
    expect(state.doc.toString()).toBe(doc);
  });

  it("#203：表格在空行或其它块级结构（引用块）处中断，引用块不并入表格", () => {
    const doc = ["| abc | def |", "| --- | --- |", "| bar | baz |", "> bar", ""].join("\n");
    const state = createState(doc);
    const index = state.field(markdownRangeIndexField);
    const table = index.byKind("table")[0]!;
    const quote = index.byKind("quote")[0]!;
    expect(table).toBeDefined();
    expect(quote).toBeDefined();
    expect(table.tableBlock?.bodyRowCount).toBe(1);
    expect(table.fullRange.to).toBeLessThan(quote.fullRange.from);
    expect(state.doc.toString()).toBe(doc);
  });
});
