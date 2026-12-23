/**
 * @file cell-clipboard.ts
 * @description 表格矩形选区的复制 / 粘贴处理（从 `table-widget.ts` 抽出以守住 800 行上限）。
 *
 * ## 职责边界
 *
 * - 复制：读矩形选区的**视觉文本**（换行 = 真实换行），按标准 TSV 引号约定序列化，
 *   同时写入内部类型 `CELL_RANGE_MIME` 标明“这是表格矩形选区”（一列多行时 text/plain
 *   里没有制表符，只能靠它识别）。
 * - 粘贴：先安全提取剪贴板表格网格（纯 HTML 解析，拒绝合并格），再按选区语义分派：
 *   * 多格选区：左上角同尺寸覆盖（允许在末尾追加行），或单值填满整个选区；
 *     尺寸冲突、超宽、合并格一律阻止默认粘贴并提示；
 *   * 单格编辑：保留普通文本/TSV 写入、末行追加行与单格编辑行为，不自动扩列；
 *     超宽同样拒绝并提示，不退回把原始 TSV 当文本塞进单元格。
 * - 写入经 `commitTableCellRange` 单事务完成；提交后立即按新源码刷新整表 DOM，
 *   恢复焦点与多格选区，避免失焦把旧值写回以及其它格继续显示旧值。
 */
import type { EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../../markdown/range-index.ts";
import { commitTableCellRange, type TableCellAddress } from "../../editing/table-editing.ts";
import {
  readCellEditorContent,
  readCellVisualSelection,
  writeCellVisualSelection,
} from "./cell-dom.ts";
import { prepareCellHistory } from "./cell-history.ts";
import { CELL_RANGE_MIME, parseCellRangeTsv, serializeCellRangeTsv } from "./cell-range-tsv.ts";
import { extractHtmlTableGrid } from "./html-table-extract.ts";
import { splitCellVisualLines } from "./line-break-tags.ts";
import {
  captureTableDomSnapshot,
  clearTablePasteNotice,
  readSelectedTableCellRange,
  refreshTableDomAfterMutation,
  rejectTableCellPaste,
  type TablePasteRejectReason,
} from "./cell-selection.ts";
import { addressFromCell, editingCellByDom } from "./commit.ts";
import { cellElementFromEvent } from "./focus.ts";

interface SelectedRange {
  readonly rows: string[][];
}

/** 读取当前矩形选区：行 → 列 → 单元格视觉文本（保留格内换行）。 */
function readSelectedRange(wrapper: HTMLElement): SelectedRange | null {
  const selected = [
    ...wrapper.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell--range-selected"),
  ];
  if (selected.length < 2) {
    return null;
  }
  const cells = new Map<number, Map<number, string>>();
  for (const cell of selected) {
    const row = cell.dataset.rowKind === "header" ? 0 : Number(cell.dataset.rowIndex) + 1;
    const col = Number(cell.dataset.colIndex);
    const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
    const values = cells.get(row) ?? new Map<number, string>();
    // 复制给纸面的是**视觉文本**（换行 = 真实换行），标签不泄露给外部软件；
    // TSV 引号负责保护格内换行不被误当行分隔。
    const visual = editor ? splitCellVisualLines(readCellEditorContent(editor)).join("\n") : "";
    values.set(col, visual);
    cells.set(row, values);
  }
  const rowKeys = [...cells.keys()].toSorted((left, right) => left - right);
  const colKeys = [
    ...new Set([...cells.values()].flatMap((values) => [...values.keys()])),
  ].toSorted((left, right) => left - right);
  return {
    rows: rowKeys.map((row) => colKeys.map((col) => cells.get(row)?.get(col) ?? "")),
  };
}

/** 复制：读矩形选区写入剪贴板（标准 TSV + 内部矩形标记）。 */
export function handleCellCopy(event: Event, wrapper: HTMLElement): void {
  const range = readSelectedRange(wrapper);
  if (!range) return;
  // 标准 TSV 引号约定：含换行 / 制表符 / 双引号的字段加引号，内部双引号成对转义。
  // 这样格内换行不会被当成行分隔（历史缺陷：2×2 选区回贴后全塞进一格）。
  const tsv = serializeCellRangeTsv(range.rows);
  const clipboardData = (event as ClipboardEvent).clipboardData;
  clipboardData?.setData("text/plain", tsv);
  // 内部类型标明“这是表格矩形选区”：一列多行在 text/plain 里没有制表符，
  // 只有带这个类型时粘贴端才按矩形处理（普通多行文本不受影响）。
  clipboardData?.setData(CELL_RANGE_MIME, tsv);
  event.preventDefault();
  event.stopPropagation();
}

/**
 * 单格原位粘贴相同内容：按无正文变化处理，不放行浏览器默认粘贴。
 *
 * 浏览器默认粘贴会重建单元格 DOM，丢掉既有标签原写法（`<BR />`）与配对反斜杠，
 * 甚至多出末尾换行。若把剪贴板纯文本替换当前选区后，视觉文本与现状逐字相同，
 * 则不产生任何 DOM/源码/历史变化，仅把光标落到替换后的自然落点（选中内容末尾）。
 */
function handleSameContentCellPaste(event: Event, anchor: HTMLElement, plain: string): boolean {
  const editor = anchor.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? anchor;
  const selection = readCellVisualSelection(editor);
  if (!selection) {
    return false;
  }
  const visualText = splitCellVisualLines(readCellEditorContent(editor)).join("\n");
  const normalized = plain.replace(/\r\n?/gu, "\n");
  const start = Math.min(selection.anchor, selection.head);
  const end = Math.max(selection.anchor, selection.head);
  if (visualText.slice(0, start) + normalized + visualText.slice(end) !== visualText) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  writeCellVisualSelection(editor, start + normalized.length, start + normalized.length);
  return true;
}

function rejectPaste(event: Event, wrapper: HTMLElement, reason: TablePasteRejectReason): true {
  event.preventDefault();
  event.stopPropagation();
  rejectTableCellPaste(wrapper, reason);
  return true;
}

/** 把不等宽的行补成规整矩形（缺尾格按空串，与 TSV 空字段语义一致）。 */
function normalizeGrid(rows: readonly (readonly string[])[]): string[][] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) {
    return [];
  }
  return rows.map((row) => {
    const normalized = [...row];
    while (normalized.length < width) {
      normalized.push("");
    }
    return normalized;
  });
}

/** 在活动单元格光标/选区处插入纯文本（HTML-only 单格表提取后的单格编辑路径）。 */
function insertPlainTextIntoCell(editor: HTMLElement, text: string): boolean {
  const document = editor.ownerDocument;
  const normalized = text.replace(/\r\n?/gu, "\n");
  prepareCellHistory(editor);
  const selection = document.defaultView?.getSelection?.() ?? null;
  let range: Range | null = null;
  if (selection && selection.rangeCount > 0) {
    const candidate = selection.getRangeAt(0);
    if (editor.contains(candidate.commonAncestorContainer)) {
      range = candidate.cloneRange();
    }
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  range.deleteContents();
  const nodes: Node[] = [];
  const lines = normalized.split("\n");
  lines.forEach((line, index) => {
    if (index > 0) {
      nodes.push(document.createElement("br"));
    }
    if (line.length > 0) {
      nodes.push(document.createTextNode(line));
    }
  });
  if (nodes.length === 0) {
    nodes.push(document.createTextNode(""));
  }
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes);
  range.insertNode(fragment);
  const last = nodes[nodes.length - 1]!;
  const caret = document.createRange();
  if (last.nodeType === 3) {
    caret.setStart(last, (last.textContent ?? "").length);
  } else {
    caret.setStartAfter(last);
  }
  caret.collapse(true);
  selection?.removeAllRanges();
  selection?.addRange(caret);
  const InputEventCtor = document.defaultView?.InputEvent;
  const inputEvent = InputEventCtor
    ? new InputEventCtor("input", { bubbles: true, inputType: "insertFromPaste", data: normalized })
    : new Event("input", { bubbles: true });
  editor.dispatchEvent(inputEvent);
  return true;
}

function finishAppliedPaste(
  event: Event,
  view: EditorView,
  wrapper: HTMLElement,
  tableStart: number | undefined,
  snapshot: ReturnType<typeof captureTableDomSnapshot>,
): true {
  event.preventDefault();
  event.stopPropagation();
  clearTablePasteNotice(wrapper);
  editingCellByDom.delete(wrapper);
  refreshTableDomAfterMutation(view, wrapper, tableStart, snapshot);
  return true;
}

function handleTableCellRangePaste(
  event: Event,
  view: EditorView,
  wrapper: HTMLElement,
  recordId: string,
  selection: NonNullable<ReturnType<typeof readSelectedTableCellRange>>,
  rows: readonly (readonly string[])[],
): boolean {
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table) {
    return false;
  }
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) {
    return false;
  }
  const singleValue = rows.length === 1 && width === 1;
  const columnCount = Math.max(table.columnCount, 1);
  if (!singleValue && selection.bounds.minCol + width > columnCount) {
    return rejectPaste(event, wrapper, "tooWide");
  }
  if (!singleValue) {
    if (width !== selection.bounds.colCount) {
      return rejectPaste(event, wrapper, "sizeMismatch");
    }
    if (rows.length < selection.bounds.rowCount) {
      return rejectPaste(event, wrapper, "sizeMismatch");
    }
    if (rows.length > selection.bounds.rowCount) {
      // 仅允许在表格末行之后追加新行（保留 TSV 追加行），不得覆盖选区外的既有格。
      const lastAbsRow = table.bodyRowRanges.length;
      if (selection.bounds.maxAbsRow !== lastAbsRow) {
        return rejectPaste(event, wrapper, "sizeMismatch");
      }
    }
  }
  const normalized = normalizeGrid(rows);
  const rowsToWrite = singleValue
    ? Array.from({ length: selection.bounds.rowCount }, () =>
        Array.from({ length: selection.bounds.colCount }, () => rows[0]?.[0] ?? ""),
      )
    : normalized;
  const address: TableCellAddress = { recordId, ...selection.topLeft };
  const tableStart = table.sourceBlockRange.from;
  const snapshot = captureTableDomSnapshot(wrapper);
  const outcome = commitTableCellRange(view, address, rowsToWrite);
  if (outcome === "too-wide") {
    return rejectPaste(event, wrapper, "tooWide");
  }
  return finishAppliedPaste(event, view, wrapper, tableStart, snapshot);
}

/** 网格能否按当前多格选区语义直接落下（单值填满 / 同尺寸覆盖 / 末行追加行）。 */
function isGridCompatibleWithSelection(
  rows: readonly (readonly string[])[],
  bounds: NonNullable<ReturnType<typeof readSelectedTableCellRange>>["bounds"],
  lastAbsRow: number,
): boolean {
  const normalized = normalizeGrid(rows);
  const width = normalized[0]?.length ?? 0;
  if (width === 0) {
    return false;
  }
  if (normalized.length === 1 && width === 1) {
    return true;
  }
  if (width !== bounds.colCount || normalized.length < bounds.rowCount) {
    return false;
  }
  if (normalized.length > bounds.rowCount) {
    return bounds.maxAbsRow === lastAbsRow;
  }
  return true;
}

/** 单格选区贴入多格网格（TSV / HTML 多格表）：按活动格左上角写入，保留追加行与超宽拒绝。 */
function applySingleCellGrid(
  event: Event,
  view: EditorView,
  wrapper: HTMLElement,
  recordId: string,
  address: TableCellAddress,
  rows: readonly (readonly string[])[],
): boolean {
  const normalized = normalizeGrid(rows);
  const width = normalized[0]?.length ?? 0;
  if (width === 0 || (normalized.length === 1 && width === 1)) {
    return false;
  }
  const record = view.state.field(markdownRangeIndexField).get(recordId);
  const table = record?.tableBlock;
  if (!record || !table) {
    return false;
  }
  if (address.colIndex + width > Math.max(table.columnCount, 1)) {
    return rejectPaste(event, wrapper, "tooWide");
  }
  const tableStart = table.sourceBlockRange.from;
  const snapshot = captureTableDomSnapshot(wrapper);
  const outcome = commitTableCellRange(view, address, normalized);
  if (outcome === "too-wide") {
    return rejectPaste(event, wrapper, "tooWide");
  }
  return finishAppliedPaste(event, view, wrapper, tableStart, snapshot);
}

/**
 * 粘贴入口：HTML/TSV 网格提取 → 多格选区严格语义 / 单格编辑兼容语义。
 *
 * 多格表格选区粘贴遇到合并格 HTML 一律拒绝；普通单格纯文本粘贴（剪贴板带合并格
 * HTML + 可用 plain prose）不消费 HTML 网格，绝不拦截，仍走浏览器原生单格纯文本编辑。
 * 外部 `text/plain` 若是被压成单行或多行 prose（无真实制表符），也不能压过已提取的
 * HTML 表格网格。
 *
 * @returns true 表示事件已被本表接管（含拒绝并提示）；false 交回默认粘贴。
 */
export function handleCellPaste(
  event: Event,
  view: EditorView,
  wrapper: HTMLElement,
  recordId: string,
): boolean {
  const clipboard = (event as ClipboardEvent).clipboardData;
  const plain = clipboard?.getData("text/plain") ?? "";
  const html = clipboard?.getData("text/html") ?? "";
  if (!plain && !html.trim()) {
    return false;
  }
  const htmlResult = html.trim() ? extractHtmlTableGrid(html) : { kind: "none" as const };
  const internal = clipboard?.getData(CELL_RANGE_MIME) ?? "";
  // 先按原始 plain 解析再判空：trim 仅用于识别空白 prose，不裁掉 TSV 首尾空格、
  // 空列或换行——全空 TSV（仅 tab/换行）仍是显式表格，不能当成无 plain。
  const plainRange =
    plain.length > 0 || internal.length > 0 ? parseCellRangeTsv(internal || plain) : [];
  const plainExplicitTable = internal.length > 0 || plainRange.some((row) => row.length > 1);
  const hasPlain = plain.trim().length > 0 || internal.length > 0 || plainExplicitTable;

  const selection = readSelectedTableCellRange(wrapper);
  if (selection) {
    const record = view.state.field(markdownRangeIndexField).get(recordId);
    const table = record?.tableBlock;
    const lastAbsRow = table?.bodyRowRanges.length ?? -1;
    let rows: readonly (readonly string[])[] | null = null;
    if (plainExplicitTable) {
      // 多格表格选区粘贴场景：合并格 HTML 一律拒绝（无法映射到矩形网格）。
      if (htmlResult.kind === "merged") {
        return rejectPaste(event, wrapper, "merged");
      }
      rows = plainRange;
    } else if (htmlResult.kind === "grid") {
      const htmlRows = normalizeGrid(htmlResult.rows);
      const htmlSingle = htmlRows.length === 1 && (htmlRows[0]?.length ?? 0) === 1;
      const htmlCompatible = isGridCompatibleWithSelection(htmlRows, selection.bounds, lastAbsRow);
      const plainRows = normalizeGrid(plainRange);
      const plainCompatible =
        hasPlain && isGridCompatibleWithSelection(plainRows, selection.bounds, lastAbsRow);
      if (htmlSingle && plainCompatible) {
        // 单格 HTML 与可用 plain 并存时以 plain 为准（避免布局表/不同文本覆盖 plain）。
        rows = plainRange;
      } else if (htmlCompatible) {
        // plain 被压成非 TSV prose 时，尺寸匹配的 HTML 网格仍可完成表格粘贴。
        rows = htmlResult.rows;
      } else if (plainCompatible) {
        // 含表格的 rich prose 且 HTML 尺寸不适配时退回可直接应用的 plain（单值填满等）。
        rows = plainRange;
      } else {
        rows = htmlResult.rows;
      }
    } else if (hasPlain) {
      if (htmlResult.kind === "merged") {
        const plainCompatible = isGridCompatibleWithSelection(
          normalizeGrid(plainRange),
          selection.bounds,
          lastAbsRow,
        );
        if (!plainCompatible) {
          return rejectPaste(event, wrapper, "merged");
        }
      }
      // 无 HTML 网格或 plain 可直接完成（如单值填满）时忽略无关 HTML 合并格。
      rows = plainRange;
    } else if (htmlResult.kind === "merged") {
      return rejectPaste(event, wrapper, "merged");
    }
    if (!rows || rows.length === 0) {
      return false;
    }
    return handleTableCellRangePaste(event, view, wrapper, recordId, selection, rows);
  }

  const anchor = cellElementFromEvent(event);
  if (!anchor) {
    return false;
  }
  if (hasPlain && plain && handleSameContentCellPaste(event, anchor, plain)) {
    return true;
  }
  const address = addressFromCell(anchor, recordId);
  if (!address) {
    return false;
  }

  if (plainExplicitTable) {
    // 单格显式 TSV 粘贴：plain 本身可完成，忽略无关 HTML 合并格。
    return applySingleCellGrid(event, view, wrapper, recordId, address, plainRange);
  }
  if (hasPlain) {
    if (htmlResult.kind === "none") {
      // 无 HTML 表格的普通单格文本：保持浏览器原生单格纯文本粘贴。
      return false;
    }
    // 剪贴板同时带 HTML 表格/合并格与可用 plain：显式按 plain 文本插入，绝不让
    // 原生 paste 把 HTML 表格 DOM 塞进 contenteditable（会写成错误内容）。
    const editor = anchor.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? anchor;
    event.preventDefault();
    event.stopPropagation();
    insertPlainTextIntoCell(editor, plain);
    return true;
  }
  if (htmlResult.kind === "grid") {
    const normalized = normalizeGrid(htmlResult.rows);
    const width = normalized[0]?.length ?? 0;
    if (width === 0) {
      return false;
    }
    if (normalized.length === 1 && width === 1) {
      const editor =
        anchor.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? anchor;
      event.preventDefault();
      event.stopPropagation();
      insertPlainTextIntoCell(editor, normalized[0]?.[0] ?? "");
      return true;
    }
    return applySingleCellGrid(event, view, wrapper, recordId, address, htmlResult.rows);
  }
  if (htmlResult.kind === "merged") {
    return rejectPaste(event, wrapper, "merged");
  }
  // 无 HTML 表格的普通单格文本（单行/多行 prose）交回默认编辑。
  return false;
}
