import type { EditorState, Extension, Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { buildWholeLineBlockReplacement } from "../blocks/block-replacement.ts";
import { TableGridWidget, type TableGridValue } from "../widgets/table/index.ts";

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
    table.hasLeadingPipes,
  );
  const bodyRows = table.bodyRowRanges.map((range) =>
    splitTableRowCells(state.sliceDoc(range.from, range.to), table.hasLeadingPipes),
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

/**
 * 单行表格源码的边界解析结果（坐标相对传入的整行源码，`contentStart/End` 已 trim 行首尾空白）。
 * 每个管道是否外边界只看**本行**：行首（trim 后）的 `|` 是前置外管道；行尾 `|` 只有在
 * 前面连续反斜杠为偶数（未被转义）时才是可选尾外管道，奇数是单元格内容里的 `\|`。
 */
export interface TableRowBounds {
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly cellStart: number;
  readonly cellEnd: number;
  readonly hasLeadingPipe: boolean;
  readonly hasTrailingPipe: boolean;
}

/** 判断 `line[pipeIndex]` 的 `|` 是否被紧邻的奇数个反斜杠转义。 */
function isEscapedTablePipe(line: string, pipeIndex: number): boolean {
  let backslashes = 0;
  for (let index = pipeIndex - 1; index >= 0 && line[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** 按本行源码判定真正的外边界管道（不依赖表头样式）。 */
export function resolveTableRowBounds(line: string): TableRowBounds {
  let contentStart = 0;
  let contentEnd = line.length;
  while (contentStart < contentEnd && /\s/u.test(line[contentStart]!)) {
    contentStart += 1;
  }
  while (contentEnd > contentStart && /\s/u.test(line[contentEnd - 1]!)) {
    contentEnd -= 1;
  }
  if (contentStart >= contentEnd) {
    return {
      contentStart,
      contentEnd,
      cellStart: contentStart,
      cellEnd: contentEnd,
      hasLeadingPipe: false,
      hasTrailingPipe: false,
    };
  }

  let cellStart = contentStart;
  let hasLeadingPipe = false;
  if (line[cellStart] === "|") {
    hasLeadingPipe = true;
    cellStart += 1;
  }

  let cellEnd = contentEnd;
  let hasTrailingPipe = false;
  const trailingIndex = contentEnd - 1;
  if (
    trailingIndex >= cellStart &&
    line[trailingIndex] === "|" &&
    !isEscapedTablePipe(line, trailingIndex)
  ) {
    hasTrailingPipe = true;
    cellEnd = trailingIndex;
  }

  return {
    contentStart,
    contentEnd,
    cellStart,
    cellEnd,
    hasLeadingPipe,
    hasTrailingPipe,
  };
}

/**
 * 按 GFM 管道语义切分一行表格源码：按本行去掉可选首尾外管道，
 * 再按未转义的 `|` 切分，并 trim 每格空白。
 *
 * `_hasLeadingPipes` 仅保留调用签名兼容；行边界由 `resolveTableRowBounds` 按本行判定，
 * 避免表头样式与正文行混用时错切首格或误把行尾 `\|` 当外管道。
 */
export function splitTableRowCells(line: string, _hasLeadingPipes?: boolean): readonly string[] {
  return splitTableRowCellsWithOffsets(line, _hasLeadingPipes).map((cell) => cell.text);
}

/** 行内某个单元格的原始文本区间（trim 去空白后，坐标相对传入的整行源码）。 */
export interface TableRowCellOffset {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/**
 * 与 `splitTableRowCells` 完全同语义的**带偏移**切分（escaped `\|` 不拆列）。
 * 供编辑回写时只替换目标单元格，原样保留同行的其余单元格（尤其是超出表头列的源码字段）。
 */
export function splitTableRowCellsWithOffsets(
  line: string,
  _hasLeadingPipes?: boolean,
): readonly TableRowCellOffset[] {
  const bounds = resolveTableRowBounds(line);
  if (bounds.contentStart >= bounds.contentEnd) {
    return [];
  }

  const cells: TableRowCellOffset[] = [];
  let segmentStart = bounds.cellStart;
  let escaped = false;
  for (let index = bounds.cellStart; index < bounds.cellEnd; index += 1) {
    const char = line[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "|") {
      cells.push(trimCellOffset(line, segmentStart, index));
      segmentStart = index + 1;
    }
  }
  cells.push(trimCellOffset(line, segmentStart, bounds.cellEnd));
  return cells;
}

function trimCellOffset(line: string, from: number, to: number): TableRowCellOffset {
  let start = from;
  let end = to;
  while (start < end && /\s/u.test(line[start]!)) {
    start += 1;
  }
  while (end > start && /\s/u.test(line[end - 1]!)) {
    end -= 1;
  }
  return { from: start, to: end, text: line.slice(start, end) };
}
