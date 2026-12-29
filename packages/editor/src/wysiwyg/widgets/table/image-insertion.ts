import { language } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { inlineImageMarkdown, type ImageInsertionInput } from "../../../image-insertion.ts";
import { markdownRangeIndexField } from "../../../markdown/range-index.ts";
import { cellVisualLength, readCellVisualSelection, writeCellVisualSelection } from "./cell-dom.ts";
import {
  cellElementByRef,
  readSelectedTableCellRange,
  refreshTableDomAfterMutation,
} from "./cell-selection.ts";
import {
  decodeTableCellSource,
  encodeTableCellDisplay,
  splitTableRowCellSpans,
} from "./cell-text.ts";
import { addressFromCell, readNormalizedCellEditorText } from "./commit.ts";
import { findLineBreakSegments } from "./line-break-tags.ts";
import { buildCellReplacement, type TableCellAddress } from "../../editing/table-editing.ts";

const TABLE = ".cm-md-table-widget";
const CELL = ".cm-md-table-widget__cell";
const EDITOR = ".cm-md-table-widget__cell-editor";

interface TableImageTarget {
  readonly wrapper: HTMLElement;
  readonly tableStart: number;
  readonly address: TableCellAddress;
  readonly columns: number;
  readonly bodyRows: number;
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

function elementAt(node: unknown): Element | null {
  return node instanceof Node ? (node instanceof Element ? node : node.parentElement) : null;
}

function sourceOffsetAtVisualOffset(text: string, offset: number): number | null {
  let visual = 0;
  let source = 0;
  for (const segment of findLineBreakSegments(text)) {
    if (segment.kind === "break") {
      if (visual === offset) return source;
      visual++;
      source += segment.raw.length;
    } else {
      if (offset <= visual + segment.text.length) return source + offset - visual;
      visual += segment.text.length;
      source += segment.text.length;
    }
  }
  return offset === visual ? source : null;
}

function splitsSurrogate(text: string, offset: number): boolean {
  return (
    /[\uD800-\uDBFF]/u.test(text.charAt(offset - 1)) && /[\uDC00-\uDFFF]/u.test(text.charAt(offset))
  );
}

export function captureTableImageTarget(
  view: EditorView,
  eventTarget: EventTarget | null,
):
  | { readonly status: "outside" | "unavailable" }
  | { readonly status: "captured"; readonly target: TableImageTarget } {
  const active = view.dom.ownerDocument.activeElement;
  const selection = view.dom.ownerDocument.defaultView?.getSelection();
  const eventElement = elementAt(eventTarget);
  const editor = active?.closest<HTMLElement>(EDITOR);
  const cell = editor?.closest<HTMLElement>(CELL);
  const wrapper = cell?.closest<HTMLElement>(TABLE);
  if (!editor || !cell || !wrapper || !view.dom.contains(wrapper)) {
    const touchesTable = [
      active,
      eventElement,
      elementAt(selection?.anchorNode),
      elementAt(selection?.focusNode),
    ].some((element) => view.dom.contains(element) && element?.closest(TABLE));
    return { status: touchesTable ? "unavailable" : "outside" };
  }
  const eventCell = eventElement?.closest(CELL);
  const recordId = wrapper.dataset.recordId;
  const address = recordId ? addressFromCell(cell, recordId) : null;
  const table = recordId
    ? view.state.field(markdownRangeIndexField, false)?.get(recordId)?.tableBlock
    : null;
  const visualSelection = readCellVisualSelection(editor);
  if (
    !address ||
    !table ||
    !visualSelection ||
    (eventCell && eventCell !== cell) ||
    readSelectedTableCellRange(wrapper)
  )
    return { status: "unavailable" };

  const domText = readNormalizedCellEditorText(editor);
  const anchor = sourceOffsetAtVisualOffset(domText, visualSelection.anchor);
  const head = sourceOffsetAtVisualOffset(domText, visualSelection.head);
  if (
    anchor === null ||
    head === null ||
    sourceOffsetAtVisualOffset(domText, cellVisualLength(editor)) !== domText.length
  ) {
    return { status: "unavailable" };
  }
  // Cell settlement trims DOM padding. Map the original range into that exact text.
  const text = domText.trim();
  const padding = domText.length - domText.trimStart().length;
  const withinText = (offset: number) => Math.max(0, Math.min(text.length, offset - padding));
  const from = withinText(Math.min(anchor, head));
  const to = withinText(Math.max(anchor, head));
  if (splitsSurrogate(text, from) || splitsSurrogate(text, to)) return { status: "unavailable" };

  return {
    status: "captured",
    target: {
      wrapper,
      tableStart: table.sourceBlockRange.from,
      address,
      text,
      from,
      to,
      columns: table.columnCount,
      bodyRows: table.bodyRowCount,
    },
  };
}

function readTableAtTarget(view: EditorView, target: TableImageTarget) {
  const record = view.state
    .field(markdownRangeIndexField, false)
    ?.byKind("table")
    .find((candidate) => candidate.tableBlock?.sourceBlockRange.from === target.tableStart);
  const table = record?.tableBlock;
  const row =
    target.address.rowKind === "header"
      ? table?.headerRowRange
      : table?.bodyRowRanges[target.address.rowIndex];
  if (
    !record ||
    !table ||
    !row ||
    table.columnCount !== target.columns ||
    table.bodyRowCount !== target.bodyRows
  )
    return null;

  const rowText = view.state.sliceDoc(row.from, row.to);
  const cells = splitTableRowCellSpans(rowText);
  const span = cells[target.address.colIndex];
  if (!span || decodeTableCellSource(span.raw) !== target.text) return null;
  return { record, table, row, rowText, cells, span };
}

function cellFocusMatches(view: EditorView, target: TableImageTarget, recordId: string): boolean {
  const document = view.dom.ownerDocument;
  const active = document.activeElement;
  const wrapper = [...view.dom.querySelectorAll<HTMLElement>(TABLE)].find(
    (element) => element.dataset.recordId === recordId,
  );
  const cell = wrapper && cellElementByRef(wrapper, target.address);
  const editor = cell?.querySelector<HTMLElement>(EDITOR);
  return Boolean(
    wrapper &&
    cell &&
    editor &&
    readNormalizedCellEditorText(editor).trim() === target.text &&
    !readSelectedTableCellRange(wrapper) &&
    (cell.contains(active) || active === document.body),
  );
}

export function isTableImageTargetCurrent(view: EditorView, target: TableImageTarget): boolean {
  const current = readTableAtTarget(view, target);
  return current !== null && cellFocusMatches(view, target, current.record.id);
}

export function planTableImageInsertion(
  view: EditorView,
  target: TableImageTarget,
  image: ImageInsertionInput,
) {
  const current = readTableAtTarget(view, target);
  if (!current || !cellFocusMatches(view, target, current.record.id) || view.state.readOnly)
    return null;
  const { record, table, row, rowText, cells, span } = current;
  const imageMarkdown = inlineImageMarkdown(image, true);
  const left = target.text.slice(0, target.from);
  const right = target.text.slice(target.to);
  const nextText = left + imageMarkdown + right;
  const change = buildCellReplacement(
    view.state,
    record,
    {
      ...target.address,
      recordId: record.id,
    },
    nextText,
  );
  if (!change || change.from < row.from + span.regionFrom || change.to > row.from + span.regionTo)
    return null;

  const nextRow =
    rowText.slice(0, change.from - row.from) + change.insert + rowText.slice(change.to - row.from);
  const nextCells = splitTableRowCellSpans(nextRow);
  const nextSpan = nextCells[target.address.colIndex];
  const imageSource = encodeTableCellDisplay(imageMarkdown);
  const leftSource = encodeTableCellDisplay(left);
  const rightStart = encodeTableCellDisplay(target.text.slice(0, target.to)).length;
  // Re-encoding must preserve the literal bytes on both sides of the selected text.
  if (
    !nextSpan ||
    !span.raw.startsWith(leftSource) ||
    nextSpan.raw !== leftSource + imageSource + span.raw.slice(rightStart) ||
    nextCells.length !== cells.length ||
    nextCells.some((next, index) => {
      if (index === target.address.colIndex) return false;
      const previous = cells[index]!;
      return (
        nextRow.slice(next.regionFrom, next.regionTo) !==
        rowText.slice(previous.regionFrom, previous.regionTo)
      );
    })
  )
    return null;

  const imageStart = row.from + nextSpan.from + leftSource.length;
  const imageEnd = imageStart + imageSource.length;
  const tableSource =
    view.state.sliceDoc(target.tableStart, change.from) +
    change.insert +
    view.state.sliceDoc(change.to, table.sourceBlockRange.to);
  const tree = view.state.facet(language)?.parser.parse(tableSource);
  const parsedTable = tree?.topNode.getChild("Table");
  const bodyRows = parsedTable?.getChildren("TableRow");
  const parsedRow =
    target.address.rowKind === "header"
      ? parsedTable?.getChild("TableHeader")
      : bodyRows?.[target.address.rowIndex];
  const cursor = parsedRow?.cursor();
  if (
    !parsedTable ||
    parsedTable.nextSibling ||
    parsedTable.prevSibling ||
    bodyRows?.length !== target.bodyRows ||
    !cursor
  )
    return null;

  // A lexical match alone could be escaped, inside code, or in another cell.
  let imageFound = false;
  cursor.iterate((node) => {
    if (
      node.name === "Image" &&
      node.from === imageStart - target.tableStart &&
      node.to === imageEnd - target.tableStart &&
      node.node.parent?.name === "TableCell"
    ) {
      imageFound = true;
    }
  });
  if (!imageFound) return null;

  const visualCaret = findLineBreakSegments(left + imageMarkdown).reduce(
    (length, segment) => length + (segment.kind === "break" ? 1 : segment.text.length),
    0,
  );
  return {
    change,
    caret: imageEnd,
    restoreFocus() {
      const wrapper = refreshTableDomAfterMutation(view, target.wrapper, target.tableStart, {
        focusedCell: target.address,
        selection: null,
      });
      const editor = cellElementByRef(wrapper, target.address)?.querySelector<HTMLElement>(EDITOR);
      if (editor) writeCellVisualSelection(editor, visualCaret, visualCaret);
    },
  };
}
