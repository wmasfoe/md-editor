import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { M1_MARKDOWN_EXTENSIONS } from "../../src/markdown/extensions.ts";
import { markdownRangeIndexField } from "../../src/markdown/range-index.ts";
import { editorModeField } from "../../src/mode.ts";
import {
  commitTableCell,
  deleteTableColumn,
  insertTableColumn,
} from "../../src/wysiwyg/editing/table-editing.ts";
import {
  resolveTableRowBounds,
  splitTableRowCells,
  splitTableRowCellsWithOffsets,
} from "../../src/wysiwyg/projections/table-projection.ts";
import {
  configureWysiwygProjectionFeatures,
  wysiwygProjectionField,
} from "../../src/wysiwyg/state/projection-field.ts";
import { wysiwygChangeProtection } from "../../src/wysiwyg/state/change-protection.ts";

/**
 * GFM 表格单元格竖线转义保真回归。
 *
 * 修复前的缺陷：`splitTableRowCells` 返回的已是源码片段（保留既有 `\|`），
 * 但 `buildCellReplacement` 会把它交给 `serializeTableRow` 对整行再次按 `|` 转义，
 * 导致 `甲a\|b` 变成 `甲a\\|b`（奇偶反斜杠改变，竖线退化成列分隔符）。
 * 本套件锁定：只替换目标格时保留其他格原始字节、外侧管道、边界空白、超列字段，
 * 既有正确转义不重复，新增竖线按连续反斜杠上下文合法转义一次，重复提交幂等。
 */
function createTableView(doc: string) {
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
  let dispatchCount = 0;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: Parameters<EditorState["update"]>[0] | ReturnType<EditorState["update"]>) {
      dispatchCount += 1;
      state = ("state" in spec && spec.state ? spec : state.update(spec as never)).state;
    },
    focus() {},
  } as unknown as EditorView;
  const tableId = () => state.field(markdownRangeIndexField).byKind("table")[0]!.id;
  return {
    view,
    get doc() {
      return state.doc.toString();
    },
    get dispatchCount() {
      return dispatchCount;
    },
    tableId,
  };
}

function commitBodyCell(
  table: ReturnType<typeof createTableView>,
  rowIndex: number,
  colIndex: number,
  text: string,
): void {
  expect(
    commitTableCell(
      table.view,
      { recordId: table.tableId(), rowKind: "body", rowIndex, colIndex },
      text,
    ),
  ).toBe(true);
}

function commitHeaderCell(
  table: ReturnType<typeof createTableView>,
  colIndex: number,
  text: string,
): void {
  expect(
    commitTableCell(
      table.view,
      { recordId: table.tableId(), rowKind: "header", rowIndex: 0, colIndex },
      text,
    ),
  ).toBe(true);
}

const TWO_COLUMN_DOC = "| A | B |\n| --- | --- |\n| 甲 | 乙 |";

/** 生成 n 个连续反斜杠后接 `|` 的字面串，避免测试源码里难以核对反斜杠数量。 */
function slashesBeforePipe(count: number, suffix: string): string {
  return `${"\\".repeat(count)}|${suffix}`;
}

describe("表格单元格竖线转义保真（table-cell-pipe-preservation）", () => {
  it("已有转义源片段：仅改次格时不重复转义首格（复现一）", () => {
    const table = createTableView("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");
    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙变 |");
  });

  it("首格新键入竖线 → 次格再编辑：保留首格单层转义（复现二）", () => {
    const table = createTableView(TWO_COLUMN_DOC);
    commitBodyCell(table, 0, 0, "甲a|b");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");

    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙变 |");
  });

  it("无外侧竖线时同样保持单层转义与原始管道风格", () => {
    const table = createTableView("A | B\n--- | ---\n甲 | 乙");
    commitBodyCell(table, 0, 0, "甲a|b");
    expect(table.doc).toBe("A | B\n--- | ---\n甲a\\|b | 乙");

    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("A | B\n--- | ---\n甲a\\|b | 乙变");
  });

  it("保留表头、对齐、边界空白与非目标格原始字节", () => {
    const doc = "| A | B |\n| :--- | ---: |\n|  甲  |  乙  |";
    const table = createTableView(doc);
    commitBodyCell(table, 0, 0, "甲a|b");
    expect(table.doc).toBe("| A | B |\n| :--- | ---: |\n|  甲a\\|b  |  乙  |");

    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("| A | B |\n| :--- | ---: |\n|  甲a\\|b  |  乙变  |");
  });

  it("保留表头外多余字段（含其原始空白与既有转义）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |  extra  |  more\\|bits |";
    const table = createTableView(doc);
    commitBodyCell(table, 0, 0, "甲a\\|b改");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b改 | 乙 |  extra  |  more\\|bits |");

    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe(
      "| A | B |\n| --- | --- |\n| 甲a\\|b改 | 乙变 |  extra  |  more\\|bits |",
    );
  });

  it("短行缺失列补齐时保留既有格原始转义（含尾管道与无尾管道）", () => {
    const withTrailingPipe = createTableView("| A | B |\n| --- | --- |\n| 甲a\\|b |");
    commitBodyCell(withTrailingPipe, 0, 1, "乙");
    expect(withTrailingPipe.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");

    const withoutTrailingPipe = createTableView("A | B\n--- | ---\n甲a\\|b");
    commitBodyCell(withoutTrailingPipe, 0, 1, "乙");
    expect(withoutTrailingPipe.doc).toBe("A | B\n--- | ---\n甲a\\|b | 乙");
  });

  it("表头单元格编辑同样不重复转义同行其他格", () => {
    const table = createTableView("| A\\|x | B |\n| --- | --- |\n| 甲 | 乙 |");
    commitHeaderCell(table, 1, "B改");
    expect(table.doc).toBe("| A\\|x | B改 |\n| --- | --- |\n| 甲 | 乙 |");
  });

  it("连续反斜杠：新增竖线按奇偶上下文合法转义一次", () => {
    const table = createTableView(TWO_COLUMN_DOC);
    commitBodyCell(table, 0, 0, slashesBeforePipe(2, "b"));
    expect(table.doc).toBe(`| A | B |\n| --- | --- |\n| ${slashesBeforePipe(3, "b")} | 乙 |`);

    // 已有奇数个反斜杠的合法转义在相邻编辑时不得再翻倍。
    const alreadyEscaped = createTableView(
      `| A | B |\n| --- | --- |\n| ${slashesBeforePipe(3, "b")} | 乙 |`,
    );
    commitBodyCell(alreadyEscaped, 0, 1, "乙变");
    expect(alreadyEscaped.doc).toBe(
      `| A | B |\n| --- | --- |\n| ${slashesBeforePipe(3, "b")} | 乙变 |`,
    );
  });

  it("同格再改：既有 \\| 保持一层，新增竖线只补一层", () => {
    const table = createTableView("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");
    commitBodyCell(table, 0, 0, "甲a\\|b|c");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| 甲a\\|b\\|c | 乙 |");
  });

  it("行内代码与 <br> 原拼写逐字节保留", () => {
    const table = createTableView("| A | B |\n| --- | --- |\n| `x\\|y`<br />z | 乙 |");
    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| `x\\|y`<br />z | 乙变 |");

    commitBodyCell(table, 0, 0, "`x\\|y`<br />z!");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| `x\\|y`<br />z! | 乙变 |");
  });

  it("粘贴多行/竖线内容时压成单行且只转义一次", () => {
    const table = createTableView(TWO_COLUMN_DOC);
    commitBodyCell(table, 0, 0, "a|b\nc|d");
    expect(table.doc).toBe("| A | B |\n| --- | --- |\n| a\\|b c\\|d | 乙 |");
  });

  it("重复提交相同内容不产生二次改写 / 文档事务", () => {
    const table = createTableView("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");
    commitBodyCell(table, 0, 1, "乙变");
    const afterFirst = table.doc;
    const dispatchesAfterFirst = table.dispatchCount;

    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe(afterFirst);
    expect(table.dispatchCount).toBe(dispatchesAfterFirst);
  });

  it("结构操作（插入/删除列）复用序列化时不重复转义既有格", () => {
    const inserted = createTableView("| A | B |\n| --- | --- |\n| 甲a\\|b | 乙 |");
    expect(insertTableColumn(inserted.view, inserted.tableId(), 1)).toBe(true);
    expect(inserted.doc).toBe("| A |  | B |\n| --- | --- | --- |\n| 甲a\\|b |  | 乙 |");

    const deleted = createTableView("| A | B | C |\n| --- | --- | --- |\n| 甲a\\|b | 乙 | 丙 |");
    expect(deleteTableColumn(deleted.view, deleted.tableId(), 1)).toBe(true);
    expect(deleted.doc).toBe("| A | C |\n| --- | --- |\n| 甲a\\|b | 丙 |");
  });
});

describe("表格行边界按本行判定（外管道奇偶与混用）", () => {
  it("尾随转义竖线属于单元格内容而不是行尾外管道", () => {
    expect(splitTableRowCells("甲 | 乙\\|", false)).toEqual(["甲", "乙\\|"]);
    expect(splitTableRowCells("甲\\|", false)).toEqual(["甲\\|"]);
    expect(splitTableRowCells("甲\\\\|", false)).toEqual(["甲\\\\"]);
    expect(splitTableRowCellsWithOffsets("甲 | 乙\\|", false).map((cell) => cell.text)).toEqual([
      "甲",
      "乙\\|",
    ]);
    expect(resolveTableRowBounds("甲 | 乙\\|")).toMatchObject({ hasTrailingPipe: false });
    expect(resolveTableRowBounds("甲 | 乙\\| |")).toMatchObject({ hasTrailingPipe: true });
  });

  it("首尾外管道按本行识别，不依赖表头样式", () => {
    expect(splitTableRowCells("|甲|乙|", false)).toEqual(["甲", "乙"]);
    expect(splitTableRowCells("甲 | 乙", true)).toEqual(["甲", "乙"]);
    expect(splitTableRowCells("|甲|乙", true)).toEqual(["甲", "乙"]);
    expect(splitTableRowCells("甲|乙|", false)).toEqual(["甲", "乙"]);
    expect(splitTableRowCellsWithOffsets("|甲|乙|", false).map((cell) => cell.text)).toEqual([
      "甲",
      "乙",
    ]);
  });

  it("① 紧凑行末反斜杠紧贴列分隔时补安全空格；偶数反斜杠或已有空格不补", () => {
    const odd = createTableView("A | B\n--- | ---\n甲|乙");
    commitBodyCell(odd, 0, 0, "甲\\");
    expect(odd.doc).toBe("A | B\n--- | ---\n甲\\ |乙");

    const even = createTableView("A | B\n--- | ---\n甲|乙");
    commitBodyCell(even, 0, 0, "甲\\\\");
    expect(even.doc).toBe("A | B\n--- | ---\n甲\\\\|乙");

    const spaced = createTableView("A | B\n--- | ---\n甲 | 乙");
    commitBodyCell(spaced, 0, 0, "甲\\");
    expect(spaced.doc).toBe("A | B\n--- | ---\n甲\\ | 乙");
  });

  it("② 末格以已转义管道结尾时追加内容不把它当行尾，且重复提交幂等", () => {
    const table = createTableView("A | B\n--- | ---\n甲 | 乙\\|");
    commitBodyCell(table, 0, 1, "乙\\|变");
    expect(table.doc).toBe("A | B\n--- | ---\n甲 | 乙\\|变");
    const dispatches = table.dispatchCount;
    commitBodyCell(table, 0, 1, "乙\\|变");
    expect(table.doc).toBe("A | B\n--- | ---\n甲 | 乙\\|变");
    expect(table.dispatchCount).toBe(dispatches);
  });

  it("③ 短行以转义管道结尾时补真实分隔符，重复提交不重复追加或混入首格", () => {
    const table = createTableView("A | B\n--- | ---\n甲\\|");
    commitBodyCell(table, 0, 1, "乙");
    expect(table.doc).toBe("A | B\n--- | ---\n甲\\| | 乙");
    const dispatches = table.dispatchCount;
    commitBodyCell(table, 0, 1, "乙");
    expect(table.doc).toBe("A | B\n--- | ---\n甲\\| | 乙");
    expect(table.dispatchCount).toBe(dispatches);

    const withLeading = createTableView("A | B\n--- | ---\n|甲\\|");
    commitBodyCell(withLeading, 0, 1, "乙");
    expect(withLeading.doc).toBe("A | B\n--- | ---\n|甲\\| | 乙");
  });

  it("④ 清空首格/末格按需补外管道，已有格字节与中间空格保留", () => {
    const clearFirst = createTableView("A | B\n--- | ---\n甲 | 乙");
    commitBodyCell(clearFirst, 0, 0, "");
    expect(clearFirst.doc).toBe("A | B\n--- | ---\n| | 乙");

    const clearLast = createTableView("A | B\n--- | ---\n甲 | 乙");
    commitBodyCell(clearLast, 0, 1, "");
    expect(clearLast.doc).toBe("A | B\n--- | ---\n甲 | |");

    const compactFirst = createTableView("A | B\n--- | ---\n甲|乙");
    commitBodyCell(compactFirst, 0, 0, "");
    expect(compactFirst.doc).toBe("A | B\n--- | ---\n||乙");

    const compactLast = createTableView("A | B\n--- | ---\n甲|乙");
    commitBodyCell(compactLast, 0, 1, "");
    expect(compactLast.doc).toBe("A | B\n--- | ---\n甲||");

    const escapedSecond = createTableView("A | B\n--- | ---\n甲 | 乙\\|");
    commitBodyCell(escapedSecond, 0, 0, "");
    expect(escapedSecond.doc).toBe("A | B\n--- | ---\n| | 乙\\|");

    const withPipes = createTableView("| A | B | C |\n| --- | --- | --- |\n| 甲 | 乙 | 丙 |");
    commitBodyCell(withPipes, 0, 0, "");
    expect(withPipes.doc).toBe("| A | B | C |\n| --- | --- | --- |\n|  | 乙 | 丙 |");
    commitBodyCell(withPipes, 0, 2, "");
    expect(withPipes.doc).toBe("| A | B | C |\n| --- | --- | --- |\n|  | 乙 |  |");

    const middle = createTableView("A | B | C\n--- | --- | ---\n甲 | 乙 | 丙");
    commitBodyCell(middle, 0, 1, "");
    expect(middle.doc).toBe("A | B | C\n--- | --- | ---\n甲 |  | 丙");
  });

  it("⑤ 表头无外管道但正文带外管道时不产生空首格，混用各行边界保留", () => {
    const table = createTableView("A | B\n--- | ---\n|甲|乙|");
    commitBodyCell(table, 0, 0, "甲x");
    expect(table.doc).toBe("A | B\n--- | ---\n|甲x|乙|");
    commitBodyCell(table, 0, 1, "乙变");
    expect(table.doc).toBe("A | B\n--- | ---\n|甲x|乙变|");

    const reverse = createTableView("| A | B |\n| --- | --- |\n甲 | 乙");
    commitBodyCell(reverse, 0, 0, "甲x");
    expect(reverse.doc).toBe("| A | B |\n| --- | --- |\n甲x | 乙");

    const mixed = createTableView("A | B\n--- | ---\n|甲|乙\n丙|丁|\n|戊|己|\n庚|辛");
    commitBodyCell(mixed, 0, 0, "甲1");
    commitBodyCell(mixed, 1, 1, "丁1");
    commitBodyCell(mixed, 2, 0, "戊1");
    commitBodyCell(mixed, 3, 1, "辛1");
    expect(mixed.doc).toBe("A | B\n--- | ---\n|甲1|乙\n丙|丁1|\n|戊1|己|\n庚|辛1");
  });
});
