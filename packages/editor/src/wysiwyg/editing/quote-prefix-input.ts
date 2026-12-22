/**
 * @file quote-prefix-input.ts
 * @description 区分「用户本次直接键入的新引用前缀」与旧文档/导入/粘贴/切模式得到的引用标记。
 *
 * 旧文档里的无空格引用（`>123`、`>中文`、`>>nested`）由投影层按已解析的有效 marker 直接显示，
 * 但用户正在从普通正文键入新的引用前缀时，仍需保留「单独 > 的待输入手感」：本次直接键入且
 * 尚未按 Enter 提交的无空格引用行保持不投影，直到 Enter 在同一事务内补空格并执行既有引用 Enter。
 *
 * 记录只在以下事务中建立：
 * - 所见即所得模式下 userEvent 为 `input.type`（不含 IME composition）的直接键入；
 * - 插入内容以 `>` 开头，且插入点前只有当前行缩进空白、该行不是容器/标题/代码/表格等块；
 * - 记录位置是第一个引用 marker 起点，后续字符输入与 IME 组合只映射位置并保留记录。
 *
 * 任意来源的旧 marker 不会进入状态：初始文档、replaceDocument/外部载入、粘贴、源码模式、
 * 撤销重做与切模式都会清空或从不建立记录。
 */

import { StateField, type EditorState, type Transaction } from "@codemirror/state";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";

const EMPTY_PENDING: readonly number[] = Object.freeze([]);

/** 阻止普通正文新写引用前缀的块级记录（内联格式/链接/换行等允许）。 */
const BLOCKING_QUOTE_INPUT_KINDS: ReadonlySet<string> = new Set([
  "quote",
  "list-item-unordered",
  "list-item-ordered",
  "task",
  "heading-atx",
  "heading-setext",
  "table",
  "deferred-code",
  "frontmatter",
  "html",
  "mdx-jsx",
  "thematic-break",
  "footnote",
  "reference-definition",
]);

function isBlockingQuoteInputRecord(
  record: MarkdownRangeRecord,
  options: { readonly allowQuote: boolean },
): boolean {
  if (record.kind === "quote") {
    return !options.allowQuote;
  }
  if (BLOCKING_QUOTE_INPUT_KINDS.has(record.kind)) {
    return true;
  }
  return record.interactionPolicy === "structured-block";
}

function replacingWholeDocument(transaction: Transaction): boolean {
  const length = transaction.startState.doc.length;
  if (length === 0) {
    return false;
  }
  let whole = false;
  transaction.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === length) {
      whole = true;
    }
  });
  return whole;
}

/** 该位置是否仍是当前文档里某个有效 quote marker 的起点（且行首无其它块前缀）。 */
function isValidPendingMarker(state: EditorState, position: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const doc = state.doc;
  const clamped = Math.max(0, Math.min(position, doc.length));
  if (clamped >= doc.length) {
    return false;
  }
  const line = doc.lineAt(clamped);
  if (line.text.slice(0, clamped - line.from).trim().length > 0) {
    return false;
  }
  const records = index.overlapping(line.from, line.to);
  if (records.some((record) => isBlockingQuoteInputRecord(record, { allowQuote: true }))) {
    return false;
  }
  const markers = records
    .filter((record) => record.kind === "quote" && record.parserCoverage === "complete")
    .flatMap((record) => record.markerRanges)
    .filter((marker) => doc.lineAt(marker.from).from === line.from);
  if (!markers.some((marker) => marker.from === clamped)) {
    return false;
  }
  // 一旦某个新建 marker 已被空格/Tab 确认（快捷引用），记录即可释放，不再参与无空格规范化。
  return markers.some((marker) => {
    const next = doc.sliceString(marker.to, marker.to + 1);
    return next !== " " && next !== "\t";
  });
}

/** 事务前该行是否属于可直接键入引用前缀的普通可编辑文本。 */
function isPlainEditableLineBeforeTyping(
  state: EditorState,
  lineFrom: number,
  lineTo: number,
): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return true;
  }
  return !index
    .overlapping(lineFrom, lineTo)
    .some((record) => isBlockingQuoteInputRecord(record, { allowQuote: false }));
}

/**
 * 本次会话中由用户直接键入、尚未提交的无空格引用行（保存首个 quote marker 起点）。
 * 位置随文档事务映射；提交、删除、粘贴/替换、切模式、撤销重做或失效时自动清空。
 */
export const pendingQuotePrefixField = StateField.define<readonly number[]>({
  create() {
    return EMPTY_PENDING;
  },
  update(previous, transaction) {
    const startMode = transaction.startState.field(editorModeField, false) ?? "wysiwyg";
    const nextMode = transaction.state.field(editorModeField, false) ?? "wysiwyg";
    if (nextMode !== "wysiwyg" || startMode !== nextMode) {
      return EMPTY_PENDING;
    }
    if (transaction.isUserEvent("undo") || transaction.isUserEvent("redo")) {
      return EMPTY_PENDING;
    }
    if (transaction.isUserEvent("input.paste") || transaction.isUserEvent("input.drop")) {
      return EMPTY_PENDING;
    }
    let entries = replacingWholeDocument(transaction)
      ? []
      : previous.map((position) => transaction.changes.mapPos(position, 1));
    const compositionInput = transaction.isUserEvent("input.type.compose");
    const directTyping = transaction.isUserEvent("input.type") && !compositionInput;
    if (directTyping) {
      const startDoc = transaction.startState.doc;
      transaction.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
        if (fromA !== toA) {
          return;
        }
        const text = inserted.toString();
        if (!text.startsWith(">") || text.includes("\n")) {
          return;
        }
        const line = startDoc.lineAt(Math.min(fromA, startDoc.length));
        const beforeCaret = startDoc.sliceString(line.from, fromA);
        if (!/^[ \t]*$/u.test(beforeCaret)) {
          return;
        }
        if (!isPlainEditableLineBeforeTyping(transaction.startState, line.from, line.to)) {
          return;
        }
        entries.push(fromB);
      });
    }
    entries = [...new Set(entries)];
    if (!compositionInput) {
      entries = entries.filter((position) => isValidPendingMarker(transaction.state, position));
    }
    return entries.length === 0 ? EMPTY_PENDING : Object.freeze(entries);
  },
});

/** 该物理行是否属于本次直接键入、尚未提交的新引用行。 */
export function isPendingQuoteLine(state: EditorState, lineFrom: number): boolean {
  const entries = state.field(pendingQuotePrefixField, false);
  if (!entries || entries.length === 0) {
    return false;
  }
  const doc = state.doc;
  return entries.some((position) => {
    const clamped = Math.max(0, Math.min(position, doc.length));
    return doc.lineAt(clamped).from === lineFrom;
  });
}
