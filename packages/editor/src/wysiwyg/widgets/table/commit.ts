/** Commit cell input while preserving the active editing session. */
import type { EditorView } from "@codemirror/view";
import { commitTableCell, type TableCellAddress } from "../../editing/table-editing.ts";
import type { TableGridValue } from "./table-widget.ts";
import { lastEditingCellByRecordId } from "./focus.ts";
import {
  CELL_CARET_ANCHOR_CLASS,
  CELL_CARET_PLACEHOLDER_ATTRIBUTE,
  getCellEditorDisplayMode,
  getCellEditorSource,
  setCellEditorFormattedText,
} from "./dom.ts";
import {
  CELL_LINE_BREAK_ATTRIBUTE,
  CELL_LINE_BREAK_SOURCE_ATTRIBUTE,
  splitCellSource,
} from "./inline-content.ts";

/** 正在编辑的单元格地址；blur 时提交，避免 updateDOM 打断输入。 */
export const editingCellByDom = new WeakMap<HTMLElement, TableCellAddress>();

/** 真实换行在抽取结果里的写法：`source` 保留源码原拼写（回写源码），`space` 输出空格（TSV 复制）。 */
export type CellLineBreakMode = "source" | "space";

export interface CellExtractOptions {
  /** 真实换行的输出；默认 `source`（回写源码用）。 */
  readonly lineBreak?: CellLineBreakMode;
}

/**
 * 从 cell 编辑器抽取待提交文本（flushCellCommit 与 M4 pending 判定**共用**，防提取逻辑漂移）。
 *
 * 单元格内的换行只允许以 `<br>` 表示（GFM 表格不支持 `\n`）：本模块插入的
 * `<br data-md-cell-line-break>` 回收成源码原拼写；浏览器补的 filler `<br>` 与富文本
 * 粘贴带入的裸 `<br>` 按基线语义压成空格；块级元素之间只保留一个分隔空格。
 * 其它换行（粘贴 / 输入法带入）压成空格，保证提交后表格仍是「一行一条物理行」。
 */
export function extractCellEditorText(cell: HTMLElement, options: CellExtractOptions = {}): string {
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
  const clone = editor.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".cm-md-table-widget__handle").forEach((handle) => handle.remove());
  return serializeCellEditorText(clone, options.lineBreak ?? "source")
    .replace(/\u00a0/g, " ")
    .replace(/\r?\n/g, " ")
    .trim();
}

/**
 * 跨格复制（TSV）用的单元格文本。
 *
 * 非激活单元格处于格式显示态（标记已隐藏），剪贴板仍沿用既有语义：
 * 复制单元格的**源码文本**，只把单元格内换行（`<br>`）压成空格，不把显示文本当成源码。
 */
export function extractCellCopyText(cell: HTMLElement): string {
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
  if (getCellEditorDisplayMode(editor) === "formatted") {
    const source = getCellEditorSource(editor) ?? "";
    return splitCellSource(source)
      .map((segment) => (segment.kind === "break" ? " " : segment.value))
      .join("")
      .replace(/\u00a0/g, " ")
      .replace(/\r?\n/g, " ")
      .trim();
  }
  return extractCellEditorText(cell, { lineBreak: "space" });
}

/**
 * 失焦/结束编辑后回到非激活格式显示态（幂等；DOM 已重建或被移除时跳过）。
 * 仅从源码态读取当前待提交文本，格式化态下绝不反向抽取显示文本。
 */
export function formatCellAfterEdit(cell: HTMLElement): void {
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor");
  if (!editor || !cell.isConnected) {
    return;
  }
  if (getCellEditorDisplayMode(editor) === "formatted") {
    return;
  }
  setCellEditorFormattedText(editor, extractCellEditorText(cell));
}

/** 块级元素序列化时补一个分隔空格，避免富文本粘贴把多个块直接拼成一段。 */
const CELL_BLOCK_TAGS: ReadonlySet<string> = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DIV",
  "DL",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

function isCellLineBreak(element: Element): boolean {
  return element.tagName === "BR" && element.hasAttribute(CELL_LINE_BREAK_ATTRIBUTE);
}

/** 把编辑区 DOM 序列化成单元格源码文本；真实换行在主节点处分流。 */
function serializeCellEditorText(node: Node, mode: CellLineBreakMode): string {
  const children = node.childNodes;
  // 非浏览器 DOM（测试替身）没有 childNodes：退回既有的 innerText/textContent 取值路径。
  if (!children) {
    const fallback = node as unknown as { innerText?: string; textContent?: string | null };
    return fallback.innerText || fallback.textContent || "";
  }
  let text = "";
  let pendingSpace = false;
  const append = (chunk: string) => {
    if (chunk.length === 0) {
      return;
    }
    if (pendingSpace && !/\s$/u.test(text) && !/^\s/u.test(chunk)) {
      text += " ";
    }
    pendingSpace = false;
    text += chunk;
  };
  children.forEach((child) => {
    if (child.nodeType === 3) {
      append(child.nodeValue ?? "");
      return;
    }
    if (child.nodeType !== 1) {
      return;
    }
    const element = child as Element;
    if (element.tagName === "BR") {
      // 只有本模块写入的换行才算「真实换行」；filler / 富文本粘贴的裸 `<br>` 按基线压成空格。
      append(
        isCellLineBreak(element)
          ? mode === "space"
            ? " "
            : (element.getAttribute(CELL_LINE_BREAK_SOURCE_ATTRIBUTE) ?? "<br>")
          : " ",
      );
      return;
    }
    const inner = serializeCellEditorText(element, mode);
    if (element.classList.contains(CELL_CARET_ANCHOR_CLASS)) {
      // 光标锚点：只忽略锚点自己的占位元素，用户在锚点里输入的全部字符（含零宽空格）保留。
      append(inner);
      return;
    }
    if (element.hasAttribute(CELL_CARET_PLACEHOLDER_ATTRIBUTE)) {
      // 本模块插入的占位：整体剔除（它不是用户字符）。
      return;
    }
    if (CELL_BLOCK_TAGS.has(element.tagName)) {
      // 块级元素之间只保留一个分隔空格，避免富文本粘贴把多块拼成一段或留下空串间隙。
      append(inner.trim());
      pendingSpace = true;
      return;
    }
    append(inner);
  });
  return text;
}

/**
 * MEDIUM-4：cell 是否有**未提交输入**（编辑器抽取文本 ≠ 记录中的已提交文本）。
 * 无此判定时，带建议按 Tab → accept 腿先跑 → doc 变更触发 widget 重渲染 →
 * 未提交的 cell DOM 输入静默丢失；E18 无输入故套件不绿不了（评审批次新边）。
 */
export function hasUncommittedCellInput(cell: HTMLElement, value: TableGridValue): boolean {
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
  // 格式显示态没有用户输入：不得把显示文本当成未提交输入回写源码。
  if (getCellEditorDisplayMode(editor) === "formatted") {
    return false;
  }
  const address = addressFromCell(cell, value.recordId);
  if (!address) {
    return false;
  }
  const sourceRow = value.bodyRows[address.rowIndex];
  const committed =
    address.rowKind === "header"
      ? value.headerCells[address.colIndex]
      : sourceRow === undefined
        ? undefined
        : (sourceRow[address.colIndex] ?? "");
  if (committed === undefined) {
    return false;
  }
  // 真实换行在抽取时保留源码原拼写（`<br />` / `<BR>`），所以这里可以逐字节比较：
  // 用户只改相邻文字时不会把合法标记改写成另一种拼写，也不会漏记真正的修改。
  // 短行补空列的单元格 `committed` 按空串计：在补空格里输入必须能提交。
  return extractCellEditorText(cell) !== committed;
}

export function flushCellCommit(
  view: EditorView,
  wrapper: HTMLElement,
  cell: HTMLElement,
  recordId: string,
): void {
  const address = addressFromCell(cell, recordId);
  if (!address) {
    return;
  }
  const editor = cell.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? cell;
  // 格式显示态绝不回写源码（激活编辑才是唯一写入口）。
  if (getCellEditorDisplayMode(editor) === "formatted") {
    lastEditingCellByRecordId.set(recordId, address);
    editingCellByDom.delete(wrapper);
    return;
  }
  const text = extractCellEditorText(cell);
  const original = getCellEditorSource(editor);
  // 语义无变化（含 `<br />` 只差拼写）时不回写源码：Escape / 空提交 / 保存 / 模式切换
  // 都不得改写旧字节，也不得让零变更的 Enter/Tab 触发文档事务（AI 建议闸门 D-1 PM-4）。
  if (original !== null && text === original) {
    lastEditingCellByRecordId.set(recordId, address);
    editingCellByDom.delete(wrapper);
    return;
  }
  commitTableCell(view, address, text);
  lastEditingCellByRecordId.set(recordId, address);
  editingCellByDom.delete(wrapper);
}

/**
 * 单元格失焦时的提交：仅当存在未提交输入才回写源码。
 * 无输入变化时只更新记忆、不产生文档变更（参见 focusout 注释）。
 */
export function commitCellOnFocusOut(
  view: EditorView,
  wrapper: HTMLElement,
  cell: HTMLElement,
  value: TableGridValue,
): void {
  const address = addressFromCell(cell, value.recordId);
  if (!address) {
    return;
  }
  if (hasUncommittedCellInput(cell, value)) {
    flushCellCommit(view, wrapper, cell, value.recordId);
    return;
  }
  lastEditingCellByRecordId.set(value.recordId, address);
  editingCellByDom.delete(wrapper);
}

/**
 * 立即刷写当前正在编辑的所有表格单元格（用于模式切换、文档保存或外部命令触发前）。
 */
export function flushActiveTableCell(view: EditorView): boolean {
  if (!view.dom) {
    return false;
  }
  const editingCells = [
    ...view.dom.querySelectorAll<HTMLElement>(".cm-md-table-widget__cell--editing"),
  ];

  const activeElement = view.dom.ownerDocument?.activeElement;
  if (
    activeElement &&
    (typeof HTMLElement === "undefined" || activeElement instanceof HTMLElement)
  ) {
    const activeCell = (activeElement as HTMLElement).closest<HTMLElement>(
      ".cm-md-table-widget__cell",
    );
    if (activeCell && !editingCells.includes(activeCell)) {
      editingCells.push(activeCell);
    }
  }

  let flushed = false;
  for (const cell of editingCells) {
    const wrapper = cell.closest<HTMLElement>(".cm-md-table-widget");
    if (wrapper) {
      const recordId = wrapper.dataset.recordId;
      if (recordId) {
        flushCellCommit(view, wrapper, cell, recordId);
        cell.classList.remove("cm-md-table-widget__cell--editing");
        flushed = true;
      }
    }
  }
  return flushed;
}

export function addressFromCell(cell: HTMLElement, recordId: string): TableCellAddress | null {
  const rowKind = cell.dataset.rowKind;
  const rowIndex = Number(cell.dataset.rowIndex);
  const colIndex = Number(cell.dataset.colIndex);
  if (
    (rowKind !== "header" && rowKind !== "body") ||
    Number.isNaN(rowIndex) ||
    Number.isNaN(colIndex)
  ) {
    return null;
  }
  return { recordId, rowKind, rowIndex, colIndex };
}

export function sourceCellText(value: TableGridValue, address: TableCellAddress): string {
  if (address.rowKind === "header") {
    return value.headerCells[address.colIndex] ?? "";
  }
  return value.bodyRows[address.rowIndex]?.[address.colIndex] ?? "";
}
