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
  rowHasTrailingPipe,
  splitTableRowCellSpans,
  splitTableRowCells,
  type TableCellSourceSpan,
} from "../widgets/table/cell-text.ts";
import { normalizeCellLineBreaks, splitCellVisualLines } from "../widgets/table/line-break-tags.ts";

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
  // Tab can move focus after the document locks, triggering a second commit on blur.
  if (view.state.readOnly) return false;
  const changes = view.state.changes(change);
  const expected = changes.apply(view.state.doc);
  view.dispatch({
    changes: changes,
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return view.state.doc.eq(expected);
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
  if (view.state.readOnly) return false;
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
  if (view.state.readOnly) return false;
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
  const rowRequests: readonly (readonly [TableRowRange, string])[] = [
    [table.headerRowRange, ""],
    [table.delimiterRowRange, "---"],
    ...table.bodyRowRanges.map((range) => [range, ""] as const),
  ];
  const changes: RowColumnChange[] = [];
  for (const [range, cellText] of rowRequests) {
    const rowChanges = rowInsertColumnChange(view.state, range, table, col, cellText);
    // 额外格边界不可信时停止整个操作，绝不 dispatch 半截修改。
    if (rowChanges === null) {
      return false;
    }
    changes.push(...rowChanges);
  }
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
  const rowRanges: readonly TableRowRange[] = [
    table.headerRowRange,
    table.delimiterRowRange,
    ...table.bodyRowRanges,
  ];
  const changes: RowColumnChange[] = [];
  for (const range of rowRanges) {
    const rowChanges = rowDeleteColumnChange(view.state, range, table, colIndex);
    // 任一行无法定位额外格可信边界 ⇒ 停在该操作，文档逐字不变。
    if (rowChanges === null) {
      return false;
    }
    changes.push(...rowChanges);
  }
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

/**
 * 源码单元文本 → 矩形粘贴使用的**视觉文本**（真实换行、不含标签写法）。
 *
 * 矩形剪贴板里带的是视觉文本（`甲\n乙`），而源码里是 `甲<BR />乙`：直接比较两者
 * 永远不相等，会让“同内容回贴”把整片表格重写成标准 `<br>`（实测缺陷）。
 * 配对反斜杠（换行标签左侧偶数个反斜杠中的末尾 1 个）属于换行源码跨度，
 * 拆行后自然不出现，因此这里也不需要额外处理。
 */
function cellSourceToVisualText(raw: string): string {
  return splitCellVisualLines(decodeTableCellSource(raw)).join("\n");
}

/**
 * 读回某格的**源码单元文本**（矩形粘贴后同步活动格 DOM 用）。
 *
 * 为什么按表格起点定位而不是 `recordId`：粘贴 dispatch 后表格源码变了，记录按
 * `kind:from:to:fingerprint` 重建，旧 id 立即失效；而表格起点在“改格内容 / 追加行”
 * 这类粘贴中保持不变，因此按起点定位是稳定的。
 *
 * 返回的是源码原文（保留标签写法、转义与空白），供调用方判断“该格到底被写了没有”，
 * 无需再复制一份同内容判定。
 *
 * @returns 源码单元原文；表格或该格不存在时 null
 */
export function readTableCellSourceAt(
  state: EditorState,
  tableStart: number,
  address: Omit<TableCellAddress, "recordId">,
): string | null {
  const record = state
    .field(markdownRangeIndexField)
    .byKind("table")
    .find((candidate) => candidate.tableBlock?.sourceBlockRange.from === tableStart);
  const table = record?.tableBlock;
  if (!table) {
    return null;
  }
  const range =
    address.rowKind === "header"
      ? table.headerRowRange
      : (table.bodyRowRanges[address.rowIndex] ?? null);
  if (!range) {
    return null;
  }
  const span = splitTableRowCellSpans(state.sliceDoc(range.from, range.to))[address.colIndex];
  return span?.raw ?? null;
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
  const missingCells = new Map<number, string>();
  cells.forEach((cellText, colOffset) => {
    const colIndex = startCol + colOffset;
    const encoded = encodeTableCellDisplay(normalizeCellLineBreaks(cellText));
    const span = spans[colIndex];
    if (!span) {
      // 本行缺尾格：可见值就是空串。粘贴内容也是空 ⇒ 逻辑内容没变，不补列。
      if (cellText === "") {
        return;
      }
      // 按真实目标列记录，稍后补齐中间所有空列并一次追加。
      missingCells.set(colIndex, encoded);
      return;
    }
    // 逻辑内容（真实换行、字面量、竖线、配对反斜杠正确区分）与原格完全相同时跳过：
    // 同内容回贴不应把 `<BR />`、`<Br title="x>y" />` 改写成标准 `<br>`，
    // 也不应改动原有空白。空格的可见差异由下面两个分支各自处理。
    if (cellSourceToVisualText(span.raw) === cellText) {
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

  if (missingCells.size > 0) {
    let lastCol = 0;
    for (const col of missingCells.keys()) {
      if (col > lastCol) {
        lastCol = col;
      }
    }
    const values: string[] = [];
    for (let col = spans.length; col <= lastCol; col += 1) {
      values.push(missingCells.get(col) ?? "");
    }
    changes.push({
      from: rowRange.to,
      to: rowRange.to,
      insert: serializeAppendedCells(rowHasTrailingPipe(lineText), values),
    });
  }
  return changes;
}

/**
 * 为缺尾格的短行追加新单元格（按原行是否有真实尾管道选择分隔风格）。
 *
 * `values` 必须覆盖从已有单元格数到最后一个写入列的连续列（缺口用空串占位）。
 * - 有尾管道：`| 1 |` + ` 2 |`；空列也占位 `  |`，保持行尾管道风格；
 * - 无尾管道：`| 1` + ` | 2`；空列 ` | `，不新增尾管道。
 */
function serializeAppendedCells(hasTrailingPipe: boolean, values: readonly string[]): string {
  if (values.length === 0) {
    return "";
  }
  return hasTrailingPipe
    ? values.map((value) => ` ${value} |`).join("")
    : values.map((value) => ` | ${value}`).join("");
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
    // 粘贴内容带的是视觉文本：真实换行必须先写成 `<br>`（并与 `planRowChanges`
    // 共用同一套配对反斜杠/原写法规则），否则 `escapeTableCellText` 会把换行压成空格，
    // 新行丢失换行（历史缺陷）。管道编码与 `planRowChanges` 一致且幂等。
    const filled = Array.from({ length: columnCount }, (_, colIndex) => {
      const offset = colIndex - startCol;
      const cell = offset >= 0 && offset < cells.length ? cells[offset]! : "";
      return encodeTableCellDisplay(normalizeCellLineBreaks(cell));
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
export function buildCellReplacement(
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
    // 该行比目标列短（GFM 允许省略尾随单元格）：按真实列跨度补齐中间全部空边界，
    // 在原行字节之后追加（行尾空白/转义/管道风格全部保留），一次跨度替换写入。
    if (spans.length === 0) {
      return null;
    }
    const values = Array.from({ length: address.colIndex - spans.length + 1 }, () => "");
    values[values.length - 1] = encoded;
    return {
      from: rowRange.to,
      to: rowRange.to,
      insert: serializeAppendedCells(rowHasTrailingPipe(lineText), values),
    };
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

interface TableRowRange {
  readonly from: number;
  readonly to: number;
}

interface RowColumnChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

interface OverflowCellTail {
  readonly visibleCells: readonly string[];
  readonly rawTail: string;
}

/**
 * 读取正文行中超过表头可见列数的隐藏尾部。
 *
 * GFM §4.10 / 例 204 允许正文行比表头多格但渲染忽略；这些额外格不属于可视化网格，
 * 结构列操作不得丢弃、移动或规范化它们。从第一个额外格的源码区域起点（其前方分隔
 * 管道之后）到行尾的原始字节逐字保留（含两侧空白、转义竖线与有无收尾竖线）。
 *
 * 返回 null 表示行跨度与表格列数无法给出可信边界：调用方必须停止操作、保留原字节。
 */
function readOverflowCellTail(
  lineText: string,
  spans: readonly TableCellSourceSpan[],
  visibleColumnCount: number,
): OverflowCellTail | null {
  if (spans.length <= visibleColumnCount) {
    return null;
  }
  const firstOverflow = spans[visibleColumnCount];
  const lastVisible = spans[visibleColumnCount - 1];
  if (!firstOverflow || !lastVisible) {
    return null;
  }
  const tailStart = firstOverflow.regionFrom;
  const separatorIndex = tailStart - 1;
  if (
    separatorIndex < 0 ||
    separatorIndex >= lineText.length ||
    separatorIndex !== lastVisible.regionTo ||
    lineText[separatorIndex] !== "|"
  ) {
    return null;
  }
  return {
    visibleCells: spans.slice(0, visibleColumnCount).map((span) => span.raw),
    rawTail: lineText.slice(tailStart),
  };
}

/**
 * 可见列重序列化后接回额外格原始尾部。
 *
 * `serializeTableRow` 仅在带前导管道时输出收尾管道；无前导管道时需补回额外格前的
 * 分隔管道，才能把原始尾部（从分隔管道之后开始）接回同一行。
 */
function joinVisibleRowWithOverflowTail(
  lineText: string,
  visibleCells: readonly string[],
  rawTail: string,
): string {
  const hasLeadingPipe = rowHasLeadingPipe(lineText);
  const visibleText = serializeTableRow(visibleCells, hasLeadingPipe);
  return hasLeadingPipe ? `${visibleText}${rawTail}` : `${visibleText} |${rawTail}`;
}

function rowInsertColumnChange(
  state: EditorState,
  rowRange: TableRowRange,
  table: MarkdownTableBlockMetadata,
  colIndex: number,
  cellText: string,
): readonly RowColumnChange[] | null {
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const spans = splitTableRowCellSpans(lineText);
  if (spans.length > table.columnCount) {
    const overflow = readOverflowCellTail(lineText, spans, table.columnCount);
    if (!overflow) {
      return null;
    }
    const cells = [...overflow.visibleCells];
    cells.splice(colIndex, 0, cellText);
    return [
      {
        from: rowRange.from,
        to: rowRange.to,
        insert: joinVisibleRowWithOverflowTail(lineText, cells, overflow.rawTail),
      },
    ];
  }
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
  rowRange: TableRowRange,
  table: MarkdownTableBlockMetadata,
  colIndex: number,
): readonly RowColumnChange[] | null {
  const lineText = state.sliceDoc(rowRange.from, rowRange.to);
  const spans = splitTableRowCellSpans(lineText);
  if (spans.length > table.columnCount) {
    const overflow = readOverflowCellTail(lineText, spans, table.columnCount);
    if (!overflow) {
      return null;
    }
    if (colIndex >= overflow.visibleCells.length) {
      return [];
    }
    const cells = [...overflow.visibleCells];
    cells.splice(colIndex, 1);
    return [
      {
        from: rowRange.from,
        to: rowRange.to,
        insert: joinVisibleRowWithOverflowTail(lineText, cells, overflow.rawTail),
      },
    ];
  }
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
