/**
 * @file cell-clipboard.ts
 * @description 表格矩形选区的复制 / 粘贴处理（从 `table-widget.ts` 抽出以守住 800 行上限）。
 *
 * ## 职责边界
 *
 * - 复制：读矩形选区的**视觉文本**（换行 = 真实换行），按标准 TSV 引号约定序列化，
 *   同时写入内部类型 `CELL_RANGE_MIME` 标明“这是表格矩形选区”（一列多行时 text/plain
 *   里没有制表符，只能靠它识别）。
 * - 粘贴：只有**确实构成矩形**的剪贴板（内部类型或外部文本有真正的多列）才接管；
 *   普通单格文本一律交回浏览器默认粘贴，避免把引用文字误判成矩形并覆盖本格。
 *   列数不足时不截断数据，整体退为本格普通文本粘贴。
 * - 写入经 `commitTableCellRange` 单事务完成，随后立刻刷新活动格 DOM，
 *   避免失焦提交把老值写回（实测缺陷：首格被还原）。
 */
import type { EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../../markdown/range-index.ts";
import {
  commitTableCellRange,
  readTableCellSourceAt,
  type TableCellAddress,
} from "../../editing/table-editing.ts";
import {
  readCellEditorContent,
  readCellVisualSelection,
  setCellEditorContent,
  writeCellVisualSelection,
} from "./cell-dom.ts";
import { decodeTableCellSource } from "./cell-text.ts";
import { CELL_RANGE_MIME, parseCellRangeTsv, serializeCellRangeTsv } from "./cell-range-tsv.ts";
import { normalizeCellLineBreaks, splitCellVisualLines } from "./line-break-tags.ts";
import { resetCellHistory } from "./cell-history.ts";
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

/** 粘贴：矩形粘贴（非矩形 / 列数不足时返回 false，由调用方放行浏览器默认行为）。 */
export function handleCellPaste(
  event: Event,
  view: EditorView,
  wrapper: HTMLElement,
  recordId: string,
): boolean {
  const clipboard = (event as ClipboardEvent).clipboardData;
  const plain = clipboard?.getData("text/plain") ?? "";
  if (!plain) return false;
  const anchor = cellElementFromEvent(event);
  if (anchor && handleSameContentCellPaste(event, anchor, plain)) {
    return true;
  }
  // 只有**确实构成矩形**的剪贴板才走矩形粘贴：
  // - 应用内矩形选区（带 `CELL_RANGE_MIME`，一列多行也能识别），或
  // - 外部表格文本里有列分隔符（制表符）。
  // 普通单格文本（单行引号如 `甲 "乙"`、多行引号文本、多行纯文本）一律交回浏览器
  // 默认粘贴，避免被误判成矩形并覆盖本格。
  const internal = clipboard?.getData(CELL_RANGE_MIME) ?? "";
  const range = parseCellRangeTsv(internal || plain);
  // 外部文本必须有真正的多列（解析出的字段 > 1）才算矩形；
  // 单格引号内的制表符仍是单格（被引号包住），不会误判。
  const hasMultipleColumns = range.some((row) => row.length > 1);
  if (!internal && !hasMultipleColumns) return false;
  if (!anchor) return false;
  const address: TableCellAddress | null = addressFromCell(anchor, recordId);
  if (!address) return false;

  // 粘贴会重建 range-index 记录（id 含源码指纹），旧 id 提交后立即失效。
  // 表格起点在“改格内容 / 追加行”这类粘贴中稳定，先记下来供提交后回读源码。
  const tableStart = view.state.field(markdownRangeIndexField).get(address.recordId)?.tableBlock
    ?.sourceBlockRange.from;
  const outcome = commitTableCellRange(view, address, range);
  if (outcome === "too-wide") {
    // 列数不足：不截断数据，整体退为本格普通文本粘贴（不拦截，交回浏览器默认行为）。
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  if (outcome === "applied") {
    // 粘贴会重写本格源码：活动格在 updateDOM 里被跳过文本同步（防打断输入），
    // 因此必须立刻刷新它的 DOM，否则失焦提交会把老值写回（实测首格被还原成 1）。
    //
    // 刷新用的必须是**本次实际提交结果**，不能是剪贴板视觉文本。活动格若因“逻辑内容
    // 与原格相同”被跳过（`A<BR />B` 贴到 `A<Br title="keep" />B`），源码仍是它自己的
    // 原写法；此时若照剪贴板写成 `A<br>B`，DOM 就与源码不一致，失焦提交会再发一个事务
    // 把首格单独改写（实测缺陷：contentRevision 1→2、一次撤销只回写法、另格变更撤不掉）。
    // 回读源码并按同一条同内容判定：未改 ⇒ 保留它自己的准确 DOM/源码；
    // 已改 ⇒ 按实际写入结果同步。`decodeTableCellSource` 只还原管道转义，
    // 保留标签原写法与配对反斜杠，正好是 DOM 需要的展示文本。
    const anchorEditor =
      anchor.querySelector<HTMLElement>(".cm-md-table-widget__cell-editor") ?? anchor;
    const committedSource =
      tableStart === undefined ? null : readTableCellSourceAt(view.state, tableStart, address);
    const pastedFirst = range[0]?.[0];
    if (committedSource !== null) {
      setCellEditorContent(anchorEditor, decodeTableCellSource(committedSource));
    } else if (pastedFirst !== undefined) {
      setCellEditorContent(anchorEditor, normalizeCellLineBreaks(pastedFirst));
    }
    resetCellHistory(anchorEditor);
    editingCellByDom.delete(wrapper);
  }
  return true;
}
