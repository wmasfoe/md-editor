import type { EditorState, Extension, Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { buildWholeLineBlockReplacement } from "../blocks/block-replacement.ts";
import { TableGridWidget, type TableGridValue } from "../widgets/table/index.ts";
import { decodeTableCellSource, splitTableRowCells } from "../widgets/table/cell-text.ts";

export function isProjectableTable(record: MarkdownRangeRecord): boolean {
  return (
    record.kind === "table" &&
    record.parserCoverage === "complete" &&
    record.tableBlock !== undefined &&
    record.tableBlock.delimiterRowRange !== null
  );
}

/**
 * 始终显示可视化网格：单元格在 widget 内 contenteditable 编辑，
 * 不再因光标进入而回显 GFM 源码。
 */
export function buildTableLayoutDecorations(
  record: MarkdownRangeRecord,
  _active: boolean,
  selected: boolean,
  state: EditorState,
): readonly Range<Decoration>[] {
  if (!isProjectableTable(record) || !record.tableBlock) {
    return [];
  }
  const value = buildTableGridValue(record, state);
  if (!value) {
    return [];
  }
  // 整行块级替换必须走统一契约（不对称 Inclusivity），否则 CM6 会在表格上方合成幽灵空行，
  // 导致源码 1 个空行渲染成 2 个。契约与机理见 block-replacement.ts。
  return buildWholeLineBlockReplacement({
    record,
    state,
    widget: new TableGridWidget({ ...value, selected }),
    role: "table-widget",
  });
}

/** 整表始终 atomic，光标无法落入源码管道文本。 */
export function buildTableAtomicRanges(
  record: MarkdownRangeRecord,
  _active: boolean,
): readonly Range<Decoration>[] {
  if (!isProjectableTable(record)) {
    return [];
  }
  return [
    Decoration.mark({
      wysiwygRecordId: record.id,
      wysiwygRole: "table-widget-atomic",
    }).range(record.fullRange.from, record.fullRange.to),
  ];
}

/** 整表始终 protected；单元格编辑经 authorizeWysiwygProtectedChange 授权写入。 */
export function getTableProtectedRanges(
  record: MarkdownRangeRecord,
  _active: boolean,
): readonly SourceRange[] {
  if (!isProjectableTable(record)) {
    return [];
  }
  return [record.fullRange];
}

export const tableProjectionTheme: Extension = EditorView.baseTheme({
  ".cm-md-table-line": {
    color: "var(--theme-text, currentColor)",
  },
  ".cm-md-table-line--header": {
    fontWeight: "600",
  },
  ".cm-md-table-line--delimiter": {
    color: "var(--theme-muted, currentColor)",
  },
  ".cm-md-table-line--body": {},
});

function buildTableGridValue(
  record: MarkdownRangeRecord,
  state: EditorState,
): TableGridValue | null {
  const table = record.tableBlock;
  if (!table || !table.headerRowRange) {
    return null;
  }
  const headerCells = splitTableRowCells(
    state.sliceDoc(table.headerRowRange.from, table.headerRowRange.to),
  ).map(decodeTableCellSource);
  // GFM §4.10 / 例 204：正文行允许比表头少格（显示空位）或多格（渲染忽略）。
  // 网格只展示表头定义的可见列；额外格仅保留在源码中，绝不进入展示值或重建路径。
  const visibleColumnCount = headerCells.length;
  const bodyRows = table.bodyRowRanges.map((range) =>
    splitTableRowCells(state.sliceDoc(range.from, range.to))
      .slice(0, visibleColumnCount)
      .map(decodeTableCellSource),
  );
  return {
    recordId: record.id,
    headerCells,
    bodyRows,
    alignments: table.alignments,
    selected: false,
    diagnostics: getWysiwygDiagnostics(state),
  };
}
