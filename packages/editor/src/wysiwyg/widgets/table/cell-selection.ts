/**
 * @file cell-selection.ts
 * @description 表格多格选区的 DOM 读取、提交后的整表刷新/焦点选区恢复，以及粘贴拒绝提示。
 *
 * ## 为什么粘贴后要在 dispatch 之后再同步一次 DOM
 *
 * 单元格正在编辑时 `TableGridWidget.updateDOM` 会跳过活动编辑器的文本同步（防打断
 * 输入），而多格粘贴是单事务一次性改多格源码：只刷新活动格会让其它被改格继续显示旧值，
 * 直到切换模式或重载。这里在提交事务后用已经落盘的源码回填**所有**单元格，并恢复
 * 提交前的焦点单元格与多格选区高亮；失焦时编辑器内容已与源码一致，不会重复写事务。
 *
 * ## 为什么拒绝提示放在 wrapper 上
 *
 * 提示只是交互反馈，绝不改文档、不写源码、不进入 CM6 事务；`role="status"` 供读屏
 * 播报，短暂显示后自动隐藏。样式在 styles/table-css.ts 中消费主题令牌。
 */
import { redo, undo } from "@codemirror/commands";
import { runScopeHandlers, type EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../../markdown/range-index.ts";
import { wysiwygProjectionField } from "../../state/projection-field.ts";
import { readTableCellSourceAt, type TableCellAddress } from "../../editing/table-editing.ts";
import { readCellEditorContent, setCellEditorContent } from "./cell-dom.ts";
import { handleCellHistoryKeydown, resetCellHistory } from "./cell-history.ts";
import { decodeTableCellSource } from "./cell-text.ts";

/**
 * 把表格 DOM 里未消费的按键交给编辑器 keymap 的两个作用域。
 *
 * 表格 widget 的 `ignoreEvent` 把单元格/菜单事件排除在 CM6 之外；宿主
 * （`command-bindings.ts`）已按 `owner: "editor"` 把 `.cm-content` 内的
 * `editor.find` / `editor.replace` / `view.toggleSource` 让渡给编辑器。若这里不补派发，
 * 单元格聚焦时这些键在两侧都没有主人（实测 ⌘F 不开面板；Windows/Linux 桌面在单元格或
 * 表格菜单聚焦时按 ⌘/ 完全无响应）。
 *
 * 依次尝试 `search-panel` 与 `table-widget`：
 * - `search-panel` 只含查找/替换等搜索命令；
 * - `table-widget` 只含 `view.toggleSource`（由 `default-keymap-policy.ts` 显式双作用域
 *   登记），不含格式化与默认键位。
 *
 * **故意不派发 `format.*`**：单元格是 contenteditable，正文格式化会按 CM6 文档坐标插入
 * 标记，在表格起始 `|` 前错位插入 `**` 直接破坏表格语法。该边界由
 * `tests/wysiwyg/widgets/table-widget-search-keymap.test.ts` 锁定。
 * 不新增全局监听；默认、改绑、解绑都跟随当前 keymap。
 */
export function handleTableCellSearchKeymap(view: EditorView, event: KeyboardEvent): boolean {
  if (event.isComposing || view.composing) {
    return false;
  }
  const projection = view.state.field(wysiwygProjectionField, false);
  if ((projection?.compositionGuardRanges.length ?? 0) > 0) {
    return false;
  }
  if (
    !runScopeHandlers(view, event, "search-panel") &&
    !runScopeHandlers(view, event, "table-widget")
  ) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  return true;
}

export type TableCellRef = Omit<TableCellAddress, "recordId">;

/** 多格矩形选区的绝对坐标（表头 = 行 0，正文第 i 行 = absRow i+1）。 */
export interface TableSelectionBounds {
  readonly minAbsRow: number;
  readonly maxAbsRow: number;
  readonly minCol: number;
  readonly maxCol: number;
  readonly rowCount: number;
  readonly colCount: number;
}

export interface SelectedTableCellRange {
  readonly bounds: TableSelectionBounds;
  readonly topLeft: TableCellRef;
}

export interface TableDomSnapshot {
  readonly focusedCell: TableCellRef | null;
  readonly selection: TableSelectionBounds | null;
}

export const TABLE_PASTE_NOTICE = {
  merged: "无法粘贴：剪贴板包含无法映射的合并单元格",
  tooWide: "无法粘贴：粘贴内容超出表格列数",
  sizeMismatch: "无法粘贴：粘贴内容与所选单元格尺寸不一致",
} as const;

export type TablePasteRejectReason = keyof typeof TABLE_PASTE_NOTICE;

interface CellCoords {
  readonly absRow: number;
  readonly col: number;
  readonly ref: TableCellRef;
}

function coordsFromCell(cell: HTMLElement): CellCoords | null {
  const rowKind = cell.dataset.rowKind;
  const rowIndex = Number(cell.dataset.rowIndex);
  const col = Number(cell.dataset.colIndex);
  if (
    (rowKind !== "header" && rowKind !== "body") ||
    !Number.isFinite(rowIndex) ||
    !Number.isFinite(col)
  ) {
    return null;
  }
  const absRow = rowKind === "header" ? 0 : rowIndex + 1;
  return {
    absRow,
    col,
    ref: { rowKind, rowIndex, colIndex: col },
  };
}

function refFromAbsRow(absRow: number, col: number): TableCellRef {
  return absRow === 0
    ? { rowKind: "header", rowIndex: 0, colIndex: col }
    : { rowKind: "body", rowIndex: absRow - 1, colIndex: col };
}

function boundsFromCells(cells: readonly HTMLElement[]): TableSelectionBounds | null {
  let minAbsRow = Number.POSITIVE_INFINITY;
  let maxAbsRow = Number.NEGATIVE_INFINITY;
  let minCol = Number.POSITIVE_INFINITY;
  let maxCol = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const cell of cells) {
    const coords = coordsFromCell(cell);
    if (!coords) {
      continue;
    }
    count += 1;
    minAbsRow = Math.min(minAbsRow, coords.absRow);
    maxAbsRow = Math.max(maxAbsRow, coords.absRow);
    minCol = Math.min(minCol, coords.col);
    maxCol = Math.max(maxCol, coords.col);
  }
  if (count < 2) {
    return null;
  }
  return {
    minAbsRow,
    maxAbsRow,
    minCol,
    maxCol,
    rowCount: maxAbsRow - minAbsRow + 1,
    colCount: maxCol - minCol + 1,
  };
}

function selectedCellElements(wrapper: HTMLElement): HTMLElement[] {
  return [...wrapper.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell--range-selected")];
}

/** 读取当前多格矩形选区（少于 2 格视为单格编辑路径）。 */
export function readSelectedTableCellRange(wrapper: HTMLElement): SelectedTableCellRange | null {
  const bounds = boundsFromCells(selectedCellElements(wrapper));
  if (!bounds) {
    return null;
  }
  return { bounds, topLeft: refFromAbsRow(bounds.minAbsRow, bounds.minCol) };
}

function focusedCellFromElement(
  element: Element | null,
  wrapper: HTMLElement,
): TableCellRef | null {
  if (!element || !wrapper.contains(element)) {
    return null;
  }
  const cell =
    element.closest<HTMLElement>(".cm-md-table-widget__cell") ??
    (element.classList.contains("cm-md-table-widget__cell") ? (element as HTMLElement) : null);
  if (!cell) {
    return null;
  }
  const coords = coordsFromCell(cell);
  return coords?.ref ?? null;
}

/** 提交前记录焦点单元格与多格选区，供 DOM 重建/复用后原样恢复。 */
export function captureTableDomSnapshot(wrapper: HTMLElement): TableDomSnapshot {
  const active = wrapper.ownerDocument.activeElement;
  return {
    focusedCell: focusedCellFromElement(active, wrapper),
    selection: boundsFromCells(selectedCellElements(wrapper)),
  };
}

function tableStartFromWrapper(view: EditorView, wrapper: HTMLElement): number | undefined {
  const recordId = wrapper.dataset.recordId;
  if (!recordId) {
    return undefined;
  }
  return view.state.field(markdownRangeIndexField, false)?.get(recordId)?.tableBlock
    ?.sourceBlockRange.from;
}

function queryTableRecord(view: EditorView, tableStart: number | undefined) {
  if (tableStart === undefined) {
    return undefined;
  }
  return view.state
    .field(markdownRangeIndexField, false)
    ?.byKind("table")
    .find((record) => record.tableBlock?.sourceBlockRange.from === tableStart);
}

function findCurrentWrapper(
  view: EditorView,
  original: HTMLElement,
  tableStart: number | undefined,
): HTMLElement {
  const record = queryTableRecord(view, tableStart);
  const viewDom = (view as unknown as { readonly dom?: HTMLElement }).dom;
  if (!record || !viewDom?.querySelectorAll) {
    return original;
  }
  const candidates = [...viewDom.querySelectorAll<HTMLElement>(".cm-md-table-widget")];
  const matched = candidates.find((candidate) => candidate.dataset.recordId === record.id);
  if (matched) {
    return matched;
  }
  return original;
}

export function cellElementByRef(wrapper: HTMLElement, ref: TableCellRef): HTMLElement | null {
  const cells = [...wrapper.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")];
  return (
    cells.find((cell) => {
      const coords = coordsFromCell(cell);
      return (
        coords?.ref.rowKind === ref.rowKind &&
        coords.ref.rowIndex === ref.rowIndex &&
        coords.ref.colIndex === ref.colIndex
      );
    }) ?? null
  );
}

function applySelectionClasses(wrapper: HTMLElement, bounds: TableSelectionBounds | null): void {
  const cells = [...wrapper.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")];
  for (const cell of cells) {
    const coords = coordsFromCell(cell);
    const selected = Boolean(
      bounds &&
      coords &&
      coords.absRow >= bounds.minAbsRow &&
      coords.absRow <= bounds.maxAbsRow &&
      coords.col >= bounds.minCol &&
      coords.col <= bounds.maxCol,
    );
    cell.classList.toggle("cm-md-table-widget__cell--range-selected", selected);
  }
}

function restoreFocus(wrapper: HTMLElement, focusedCell: TableCellRef | null): void {
  if (!focusedCell) {
    return;
  }
  const cell = cellElementByRef(wrapper, focusedCell);
  if (!cell) {
    return;
  }
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
  if (wrapper.ownerDocument.activeElement !== editor) {
    editor.focus();
  }
}

/**
 * 提交/撤销/重做后按最新源码刷新整张表，并恢复焦点单元格与多格选区。
 * 返回当前仍挂载的 wrapper（结构变更时 CM6 会重建 widget，旧 wrapper 已失效）。
 */
export function refreshTableDomAfterMutation(
  view: EditorView,
  originalWrapper: HTMLElement,
  tableStart: number | undefined,
  snapshot: TableDomSnapshot,
): HTMLElement {
  const wrapper = findCurrentWrapper(view, originalWrapper, tableStart);
  const record = queryTableRecord(view, tableStart);
  if (record?.tableBlock) {
    for (const cell of wrapper.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell")) {
      const coords = coordsFromCell(cell);
      if (!coords) {
        continue;
      }
      const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
      const raw = readTableCellSourceAt(view.state, tableStart!, coords.ref);
      const visual = raw === null ? "" : decodeTableCellSource(raw);
      if (readCellEditorContent(editor) !== visual) {
        setCellEditorContent(editor, visual);
      }
      resetCellHistory(editor);
    }
  }
  applySelectionClasses(wrapper, snapshot.selection);
  restoreFocus(wrapper, snapshot.focusedCell);
  return wrapper;
}

/** 失败粘贴提示：只改 wrapper 上的状态节点，不改文档/源码/历史。 */
const noticeTimers = new WeakMap<HTMLElement, number>();

function clearNoticeTimer(wrapper: HTMLElement): void {
  const timer = noticeTimers.get(wrapper);
  if (timer !== undefined) {
    wrapper.ownerDocument.defaultView?.clearTimeout(timer);
    noticeTimers.delete(wrapper);
  }
}

export function showTablePasteNotice(wrapper: HTMLElement, message: string): void {
  const document = wrapper.ownerDocument;
  let notice = wrapper.querySelector<HTMLElement>("[data-table-paste-notice]");
  if (!notice) {
    notice = document.createElement("div");
    notice.className = "cm-md-table-widget__paste-notice";
    notice.dataset.tablePasteNotice = "";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    wrapper.append(notice);
  }
  notice.textContent = message;
  notice.hidden = false;
  clearNoticeTimer(wrapper);
  const win = document.defaultView;
  if (win) {
    const timer = win.setTimeout(() => {
      noticeTimers.delete(wrapper);
      if (notice?.isConnected) {
        notice.hidden = true;
      }
    }, 4000);
    noticeTimers.set(wrapper, timer);
  }
}

export function clearTablePasteNotice(wrapper: HTMLElement): void {
  clearNoticeTimer(wrapper);
  const notice = wrapper.querySelector<HTMLElement>("[data-table-paste-notice]");
  if (notice) {
    notice.hidden = true;
    notice.textContent = "";
  }
}

export function rejectTableCellPaste(wrapper: HTMLElement, reason: TablePasteRejectReason): void {
  showTablePasteNotice(wrapper, TABLE_PASTE_NOTICE[reason]);
}

function isUndoRedoKey(event: KeyboardEvent): boolean {
  const modKey = event.metaKey || event.ctrlKey;
  const key = event.key;
  return Boolean(modKey && (key === "z" || key === "Z" || key === "y" || key === "Y"));
}

/**
 * 单元格内撤销/重做入口：
 * - 单元格本地历史可撤/可重做时走本地历史（换行/键入同一时间顺序）；
 * - 本地已无步可撤（例如刚完成文档级矩形粘贴后焦点仍留在单元格）时转交 CM6
 *   文档历史，并在事务后同步整表 DOM 与焦点选区，保证一次撤销/重做可见生效。
 */
export function handleTableCellHistoryKey(
  event: KeyboardEvent,
  view: EditorView,
  editor: HTMLElement,
  composing: boolean,
): boolean {
  if (!isUndoRedoKey(event)) {
    return handleCellHistoryKeydown(event, editor, composing);
  }
  if (handleCellHistoryKeydown(event, editor, composing)) {
    return true;
  }
  event.preventDefault();
  event.stopPropagation();
  const wrapper = editor.closest<HTMLElement>(".cm-md-table-widget");
  if (!wrapper) {
    return true;
  }
  const snapshot = captureTableDomSnapshot(wrapper);
  const tableStart = tableStartFromWrapper(view, wrapper);
  const redoIntent = event.key === "y" || event.key === "Y" || event.shiftKey;
  const applied = redoIntent ? redo(view) : undo(view);
  if (applied) {
    refreshTableDomAfterMutation(view, wrapper, tableStart, snapshot);
  }
  return true;
}
