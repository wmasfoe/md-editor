import { EditorSelection, Transaction, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type {
  MarkdownRangeRecord,
  MarkdownTableCellAlignment,
  MarkdownTableBlockMetadata,
} from "@md-editor/plugin-sdk/syntax";
import {
  decodeTableCellSource,
  encodeTableCellDisplay,
  escapeTableCellText,
  rowHasLeadingPipe,
  splitTableRowCellSpans,
  splitTableRowCells,
} from "../widgets/table/cell-text.ts";
import { normalizeCellLineBreaks } from "../widgets/table/line-break-tags.ts";

export type TableRowKind = "header" | "body";

export interface TableCellAddress {
  readonly recordId: string;
  readonly rowKind: TableRowKind;
  /** body 行下标；header 固定为 0 */
  readonly rowIndex: number;
  readonly colIndex: number;
}

/**
 * 将单元格文本序列化为 GFM 管道行。
 * 输入是**源码单元文本**（未解码的转义写法）：未转义管道补反斜杠，已转义的保持不变。
 */
export function serializeTableRow(cells: readonly string[], hasLeadingPipes: boolean): string {
  const escaped = cells.map((cell) => escapeTableCellText(cell));
  const body = escaped.join(" | ");
  return hasLeadingPipes ? `| ${body} |` : body;
}

export function commitTableCell(
  view: EditorView,
  address: TableCellAddress,
  nextText: string,
): boolean {
  const record = view.state.field(markdownRangeIndexField).get(address.recordId);
  if (!record?.tableBlock) {
    return false;
  }
  const change = buildCellReplacement(view.state, record, address, nextText);
  if (!change) {
    return false;
  }
  if (change.from === change.to && change.insert === "") {
    return true;
  }
  const current = view.state.sliceDoc(change.from, change.to);
  if (current === change.insert) {
    return true;
  }
  view.dispatch({
    changes: { from: change.from, to: change.to, insert: change.insert },
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

/**
 * 表格末尾 Enter：退出表格并在下方续写新段落。
 * 表格必须以空行终止（GFM 会把紧随表格的非空行并入表格），
 * 因此续写段落要落在终止空行之后的“新空行”上，而不是终止空行本身
 * （否则打字会吞掉终止空行，表格范围随之吞掉后续正文）。
 * record.fullRange.to 是最后一行单元格文本的结尾（行尾换行在记录之外），
 * 故 insertAt 处的 rest 由“行尾换行 + 终止空行/正文”组成。
 */
export function exitTableWithParagraph(view: EditorView, recordId: string): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  if (!record) {
    return false;
  }
  const insertAt = record.fullRange.to;
  const rest = view.state.doc.sliceString(insertAt, insertAt + 2);
  let changes: { from: number; to: number; insert: string };
  if (rest.startsWith("\n\n")) {
    // 已有终止空行：在其后补“新空行 + 分隔空行”，光标落到新空行。
    changes = { from: insertAt + 1, to: insertAt + 1, insert: "\n\n" };
  } else if (rest.startsWith("\n")) {
    // 只有行尾换行（其后是正文或文档末尾）：补终止空行 + 新空行 + 分隔空行。
    changes = { from: insertAt + 1, to: insertAt + 1, insert: "\n\n\n" };
  } else {
    // 表格后无换行（文档末尾）：补行尾换行 + 终止空行 + 新空行。
    changes = { from: insertAt, to: insertAt, insert: "\n\n" };
  }
  view.dispatch({
    changes,
    // 光标统一落在“新空行”上（insertAt+1 与 insertAt+2 之间的那条空行）：
    // 在此打字后文档为“行、空行、新段落、空行、后续正文”。
    selection: EditorSelection.cursor(insertAt + 2),
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

export function insertTableBodyRow(
  view: EditorView,
  recordId: string,
  afterBodyIndex: number,
): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table) {
    return false;
  }
  const columnCount = Math.max(table.columnCount, 1);
  // 使用单个空格占位：纯空单元格在部分 GFM 解析路径上可能不稳定。
  const emptyCells = Array.from({ length: columnCount }, () => " ");
  const rowText = serializeTableRow(emptyCells, table.hasLeadingPipes);
  const anchor =
    afterBodyIndex < 0
      ? table.delimiterRowRange
      : (table.bodyRowRanges[afterBodyIndex] ??
        table.bodyRowRanges.at(-1) ??
        table.delimiterRowRange);
  if (!anchor) {
    return false;
  }
  // 锚点行末若没有换行（文档末尾），先补 `\n` 再写入新行，避免粘成一行。
  const anchorLine = view.state.doc.lineAt(Math.min(anchor.to, view.state.doc.length));
  const needsBreak =
    anchorLine.to >= view.state.doc.length ||
    view.state.sliceDoc(anchorLine.to, anchorLine.to + 1) !== "\n";
  const insertAt = needsBreak ? anchorLine.to : anchorLine.to + 1;
  const insert = needsBreak ? `\n${rowText}\n` : `${rowText}\n`;
  view.dispatch({
    changes: { from: insertAt, to: insertAt, insert },
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

export function deleteTableBodyRow(view: EditorView, recordId: string, bodyIndex: number): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table || bodyIndex < 0 || bodyIndex >= table.bodyRowRanges.length) {
    return false;
  }
  // 至少保留表头 + delimiter；允许删除到 0 个 body 行。
  const range = table.bodyRowRanges[bodyIndex];
  const line = view.state.doc.lineAt(range.from);
  const from = line.from;
  // 优先吃掉本行尾换行；若是文档最后一行则只删到行尾。
  const to = line.to < view.state.doc.length ? line.to + 1 : line.to;
  view.dispatch({
    changes: { from, to, insert: "" },
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "delete.forward",
  });
  return true;
}

export function insertTableColumn(view: EditorView, recordId: string, atColIndex: number): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table?.headerRowRange || !table.delimiterRowRange) {
    return false;
  }
  const col = Math.max(0, Math.min(atColIndex, table.columnCount));
  const changes = [
    ...rowInsertColumnChange(view.state, table.headerRowRange, table, col, ""),
    ...rowInsertColumnChange(view.state, table.delimiterRowRange, table, col, "---"),
    ...table.bodyRowRanges.flatMap((range) =>
      rowInsertColumnChange(view.state, range, table, col, ""),
    ),
  ];
  if (changes.length === 0) {
    return false;
  }
  view.dispatch({
    changes,
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

export function deleteTableColumn(view: EditorView, recordId: string, colIndex: number): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table?.headerRowRange || !table.delimiterRowRange) {
    return false;
  }
  if (table.columnCount <= 1 || colIndex < 0 || colIndex >= table.columnCount) {
    return false;
  }
  const changes = [
    ...rowDeleteColumnChange(view.state, table.headerRowRange, table, colIndex),
    ...rowDeleteColumnChange(view.state, table.delimiterRowRange, table, colIndex),
    ...table.bodyRowRanges.flatMap((range) =>
      rowDeleteColumnChange(view.state, range, table, colIndex),
    ),
  ];
  view.dispatch({
    changes,
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "delete.forward",
  });
  return true;
}

/** GFM delimiter 对齐标记：`---`（none）/ `:---`（left）/ `:---:`（center）/ `---:`（right）。 */
export const TABLE_DELIMITER_ALIGNMENT: Record<MarkdownTableCellAlignment, string> = {
  none: "---",
  left: ":---",
  center: ":---:",
  right: "---:",
};

/**
 * 切换某列对齐：只重写 delimiter 行对应列的分隔标记。
 * 对齐效果由 projection 解析 delimiter 后经内联样式呈现。
 */
export function setTableColumnAlignment(
  view: EditorView,
  recordId: string,
  colIndex: number,
  alignment: MarkdownTableCellAlignment,
): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table?.delimiterRowRange || colIndex < 0 || colIndex >= table.columnCount) {
    return false;
  }
  const lineText = view.state.sliceDoc(table.delimiterRowRange.from, table.delimiterRowRange.to);
  const cells = [...splitTableRowCells(lineText)];
  while (cells.length <= colIndex) {
    cells.push("");
  }
  cells[colIndex] = TABLE_DELIMITER_ALIGNMENT[alignment];
  view.dispatch({
    changes: {
      from: table.delimiterRowRange.from,
      to: table.delimiterRowRange.to,
      insert: serializeTableRow(cells, rowHasLeadingPipe(lineText)),
    },
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

/**
 * 把矩形数据写回表格：**一次规划、一次 dispatch**。
 *
 * 为什么必须单事务：补行 + 改格若分成多次 dispatch，中间那次会让 range-index 记录
 * 重建，后续变更按旧坐标写入，结果只剩“旧值 + 空行”（实测缺陷）。这里用原始行跨度
 * 一次性规划全部变更，缺尾格的补齐按行聚合（同一行只插一次），撤销一步恢复。
 *
 * 列数固定：粘贴宽度超出剩余列时**不截掉数据**，返回 `"too-wide"` 让调用方整体退为
 * 本格普通文本粘贴；绝静默覆盖邻格或丢内容。
 *
 * @returns `"applied"` 已写入；`"unchanged"` 无需改动；`"too-wide"` 列数不足
 */
export function commitTableCellRange(
  view: EditorView,
  start: TableCellAddress,
  rows: readonly (readonly string[])[],
): "applied" | "unchanged" | "too-wide" {
  const record = view.state.field(markdownRangeIndexField).get(start.recordId);
  const table = record?.tableBlock;
  if (!record || !table || rows.length === 0) {
    return "unchanged";
  }
  const widest = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (start.colIndex + widest > table.columnCount) {
    return "too-wide";
  }
  const state = view.state;
  const startRowIndex = start.rowKind === "header" ? 0 : start.rowIndex + 1;
  const existingRows = table.bodyRowRanges.length + 1; // 含表头
  const columnCount = Math.max(table.columnCount, 1);

  const changes: { readonly from: number; readonly to: number; readonly insert: string }[] = [];

  rows.forEach((cells, rowOffset) => {
    const absoluteRow = startRowIndex + rowOffset;
    const rowRange =
      absoluteRow === 0 ? table.headerRowRange : (table.bodyRowRanges[absoluteRow - 1] ?? null);
    if (!rowRange) {
      return;
    }
    changes.push(...planRowChanges(state, rowRange, start.colIndex, cells));
  });

  if (startRowIndex + rows.length > existingRows) {
    const appended = planAppendedRows(
      state,
      table,
      startRowIndex,
      start.colIndex,
      rows,
      existingRows,
      columnCount,
    );
    if (appended) {
      changes.push(appended);
    }
  }

  if (changes.length === 0) {
    return "unchanged";
  }
  view.dispatch({
    changes,
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.paste",
  });
  return "applied";
}

/** 在一行内按原始跨度规划目标列的写入（同一行多个变更合并成一次替换）。 */
function planRowChanges(
  state: EditorState,
  rowRange: { readonly from: number; readonly to: number },
  startCol: number,
  cells: readonly string[],
): readonly { readonly from: number; readonly to: number; readonly insert: string }[] {
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const spans = splitTableRowCellSpans(lineText);
  const changes: { readonly from: number; readonly to: number; readonly insert: string }[] = [];
  const missingCells: string[] = [];
  cells.forEach((cellText, colOffset) => {
    const colIndex = startCol + colOffset;
    const encoded = encodeTableCellDisplay(normalizeCellLineBreaks(cellText));
    const span = spans[colIndex];
    if (!span) {
      // 本行缺尾格：收集起来按行聚合补齐（只追加、不动既有写法）。
      missingCells.push(encoded);
      return;
    }
    if (span.raw !== "" && decodeTableCellSource(span.raw) === cellText) {
      return;
    }
    if (span.raw === "") {
      changes.push({
        from: rowRange.from + span.regionFrom,
        to: rowRange.from + span.regionTo,
        insert: ` ${encoded} `,
      });
      return;
    }
    changes.push({ from: rowRange.from + span.from, to: rowRange.from + span.to, insert: encoded });
  });

  if (missingCells.length > 0) {
    const trimmed = lineText.replace(/\s+$/u, "");
    const hasTrailingPipe = trimmed.endsWith("|");
    const insertAt = rowRange.from + trimmed.length;
    // 已有尾管道：`| 甲 |` + ` B | C |`；无尾管道：`| 甲` + ` | B | C`。
    const insert = hasTrailingPipe
      ? missingCells.map((cell) => ` ${cell} |`).join("")
      : missingCells.map((cell) => ` | ${cell}`).join("");
    changes.push({ from: insertAt, to: insertAt, insert });
  }
  return changes;
}

/** 规划需要新追加的正文行（一次插入，避免多事务重建记录）。 */
function planAppendedRows(
  state: EditorState,
  table: MarkdownTableBlockMetadata,
  startRowIndex: number,
  startCol: number,
  rows: readonly (readonly string[])[],
  existingRows: number,
  columnCount: number,
): { readonly from: number; readonly to: number; readonly insert: string } | null {
  const newRows: string[] = [];
  rows.forEach((cells, rowOffset) => {
    // 只把落到既有行号之外的那些行追加进来；已有行由 planRowChanges 原地改写。
    if (startRowIndex + rowOffset < existingRows) {
      return;
    }
    const filled = Array.from({ length: columnCount }, (_, colIndex) => {
      const offset = colIndex - startCol;
      return offset >= 0 && offset < cells.length ? cells[offset]! : "";
    });
    newRows.push(serializeTableRow(filled, table.hasLeadingPipes));
  });
  if (newRows.length === 0) {
    return null;
  }
  const lastRange = table.bodyRowRanges.at(-1) ?? table.delimiterRowRange;
  if (!lastRange) {
    return null;
  }
  const line = state.doc.lineAt(Math.min(lastRange.to, state.doc.length));
  const needsBreak = line.to >= state.doc.length || state.sliceDoc(line.to, line.to + 1) !== "\n";
  const insertAt = needsBreak ? line.to : line.to + 1;
  const body = newRows.join("\n");
  return {
    from: insertAt,
    to: insertAt,
    insert: needsBreak ? `\n${body}\n` : `${body}\n`,
  };
}

/**
 * 只重写目标单元格的源码跨度。
 *
 * 未改动的单元格、对齐、行内空白与转义写法逐字保留：绝不整行重序列化
 * （历史缺陷：整行重建会规范化 padded 空白，并把已有的 `\|` 再转义一次）。
 * 目标列超出本行已有单元格数时，在行尾补空单元格到该列再写入。
 */
function buildCellReplacement(
  state: EditorState,
  record: MarkdownRangeRecord,
  address: TableCellAddress,
  nextText: string,
): { readonly from: number; readonly to: number; readonly insert: string } | null {
  const table = record.tableBlock;
  if (!table) {
    return null;
  }
  const rowRange =
    address.rowKind === "header"
      ? table.headerRowRange
      : (table.bodyRowRanges[address.rowIndex] ?? null);
  if (!rowRange) {
    return null;
  }
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const spans = splitTableRowCellSpans(lineText);
  // 展示文本里的真实换行（Shift+Enter / 粘贴多行）在表格源码里必须是 `<br>`，
  // 尾巴保持一条物理行；已有的 `<BR />` 等写法由 normalizeCellLineBreaks 原样保留。
  const encoded = encodeTableCellDisplay(normalizeCellLineBreaks(nextText));
  const span = spans[address.colIndex];
  // 可见内容未变 ⇒ 不发写入事务。
  //
  // 目标格可能是“不存在”（GFM 允许省略尾随单元格）或“空白”（`|  |`）。这两种情况下
  // 它的可见值都是空串：只点一下、不改字就保存时若照常补列，会把 `| a\|b |`
  // 改写成 `| a\|b |  |`、把 `| a\|b |   |` 的三个空格改成两个——都是对原文的
  // 无意义改写。只有当用户真的写了内容时才补列。
  const currentVisible = span ? decodeTableCellSource(span.raw) : "";
  if (nextText.trim() === currentVisible) {
    return { from: rowRange.from, to: rowRange.from, insert: "" };
  }
  if (!span) {
    // 该行比目标列短（GFM 允许省略尾随单元格）：在行尾补齐缺失列后写入。
    // 只追加新文本，已存在的单元格源码（含转义、空白、两端管道）一律不动。
    if (spans.length === 0) {
      return null;
    }
    const missing = address.colIndex - spans.length;
    const trimmed = lineText.replace(/\s+$/u, "");
    const hasTrailingPipe = trimmed.endsWith("|");
    const insertAt = rowRange.from + trimmed.length;
    const insert = `${missing > 0 ? " |".repeat(missing) : ""} ${encoded}${
      hasTrailingPipe ? " |" : ""
    }`;
    return { from: insertAt, to: insertAt, insert };
  }
  if (span.raw === "") {
    // 空单元格：替换整个原始区域（含两侧填充空白），保持与相邻单元格相同的留白风格。
    return {
      from: rowRange.from + span.regionFrom,
      to: rowRange.from + span.regionTo,
      insert: ` ${encoded} `,
    };
  }
  return {
    from: rowRange.from + span.from,
    to: rowRange.from + span.to,
    insert: encoded,
  };
}

function rowInsertColumnChange(
  state: EditorState,
  rowRange: { readonly from: number; readonly to: number },
  table: MarkdownTableBlockMetadata,
  colIndex: number,
  cellText: string,
): readonly { readonly from: number; readonly to: number; readonly insert: string }[] {
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const cells = [...splitTableRowCells(lineText)];
  while (cells.length < table.columnCount) {
    cells.push("");
  }
  cells.splice(colIndex, 0, cellText);
  return [
    {
      from: rowRange.from,
      to: rowRange.to,
      insert: serializeTableRow(cells, rowHasLeadingPipe(lineText)),
    },
  ];
}

function rowDeleteColumnChange(
  state: EditorState,
  rowRange: { readonly from: number; readonly to: number },
  table: MarkdownTableBlockMetadata,
  colIndex: number,
): readonly { readonly from: number; readonly to: number; readonly insert: string }[] {
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const cells = [...splitTableRowCells(lineText)];
  if (colIndex >= cells.length) {
    return [];
  }
  cells.splice(colIndex, 1);
  return [
    {
      from: rowRange.from,
      to: rowRange.to,
      insert: serializeTableRow(cells, rowHasLeadingPipe(lineText)),
    },
  ];
}
