/**
 * @file blockquote-enter.ts
 * @description 引用块内的结构化 Enter / 退格语义：空行分段、嵌套退出与空引用分隔行合并。
 *
 * 口径（CommonMark 0.31.2 / Typora 对齐）：
 * - 非空引用行按 Enter 产生「空引用分隔行 + 新引用段」：
 *   顶层 `> 引用` → `> 引用\n>\n> `；嵌套按当前完整 `quote.prefix` 生成隔层空引用行
 *   `quote.prefix.replace(/[ \\t]+$/u, "")`（如 `> > 引用` → `> > 引用\n> >\n> > `）。
 *   直接续写单行 `> ` 只会得到同段软换行，导出时会被合并回一段。
 * - 刚生成的空引用行再按 Enter 退出：顶层吸收紧邻上方的空引用分隔行得到干净的
 *   `> 引用\n\n`；嵌套引用同样吸收刚生成的空内层分隔行后只退一层。
 * - 刚生成的引用新段空行上按 Backspace：若上方紧邻同层纯空引用分隔行，一次合并回
 *   上一段末尾（删掉分隔行与本行前缀），不把光标卡在中间的空 `>` 行上。
 * - 单行裸 `>` 仍走原正文门控；本次直接键入、尚未提交的无空格引用行由
 *   `handlePendingQuoteEnter` 在同一事务补空格并执行这里的非空引用 Enter。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  ChangeSet,
  EditorSelection,
  type Line,
  type StateCommand,
  type EditorState,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import {
  parseQuoteLinePrefix,
  resolveQuoteLine,
  type ResolvedQuoteLine,
} from "../projections/list-projection.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import {
  containerContinuationMarkerField,
  dispatchContainerExit,
  innermostListContinuationOwner,
  isWysiwygStructuredEnterContext,
  NON_CONTINUATION_BLOCK_RECORD_KINDS,
  recordsOnLine,
  setContainerContinuationMarkerEffect,
} from "./container-exit.ts";
import { quoteContinuationGuard } from "./hard-break-typed-marker.ts";
import { isPendingQuoteLine } from "./quote-prefix-input.ts";

/** 当前物理行是否属于可参与引用分段规划的已解析引用行（含省略 marker 的 lazy continuation）。 */
function resolveActiveQuoteLine(
  state: EditorState,
  line: Line,
  records: readonly MarkdownRangeRecord[],
): ResolvedQuoteLine | null {
  const resolved = resolveQuoteLine(state, line);
  if (!resolved) {
    return null;
  }
  // 显式 marker 行必须已通过投影门控；pending / 裸 `>` 保持既有路径。
  if (resolved.hasMarkerOnLine && !resolved.hasProjectedMarkerOnLine) {
    return null;
  }
  // 无 marker 的合法 lazy continuation 必须有可见正文，避免把空白/空行当引用。
  if (!resolved.hasMarkerOnLine && resolved.content.trim().length === 0) {
    return null;
  }
  // 引用内嵌列表以更内层结构为准：列表项 marker 位于 quote 内部时让回列表续项/退出。
  const owner = innermostListContinuationOwner(state, line, records);
  if (
    owner &&
    resolved.records.some((quote) => quote.fullRange.from <= owner.record.fullRange.from)
  ) {
    return null;
  }
  return resolved;
}

/** 仅由引用标记与空白组成的空引用行（`>`、`> `、`> >` 等）。 */
function isEmptyQuoteMarkerText(text: string): boolean {
  const quote = parseQuoteLinePrefix(text);
  return quote !== null && quote.content.trim().length === 0;
}

/** 向上吸收紧邻的纯空引用分隔行，返回最上方被吸收行的行首位置。 */
function absorbEmptyQuoteMarkersStart(state: EditorState, line: Line): number {
  let start = line.from;
  let candidateNumber = line.number - 1;
  while (candidateNumber >= 1) {
    const candidate = state.doc.line(candidateNumber);
    if (!isEmptyQuoteMarkerText(candidate.text)) {
      break;
    }
    start = candidate.from;
    candidateNumber -= 1;
  }
  return start;
}

/**
 * 判断光标是否处于引用行末 Enter 场景（含省略 marker 的 lazy continuation）。
 */
export function isBlockquoteCandidate(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state } = view;
  const { head, empty } = state.selection.main;
  if (!empty) {
    return false;
  }
  const line = state.doc.lineAt(head);
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  const resolved = resolveActiveQuoteLine(state, line, records);
  if (!resolved) {
    return false;
  }
  const minContentStart = line.from + (resolved.parsed?.prefix.length ?? 0);
  if (head < minContentStart) {
    return false;
  }
  // 空引用行仅在行尾（之后只剩空白）时由退出/续层路径接管；非空引用行行中拆行同样适用。
  if (resolved.content.trim().length === 0 && !/^\s*$/u.test(state.sliceDoc(head, line.to))) {
    return false;
  }
  return true;
}

/**
 * 引用行 Enter 处理（含省略 marker 的 lazy continuation）：
 * - 空引用行（仅有引用前缀，无正文）：
 *   - 顶层：吸收紧邻上方空引用分隔行后退出为正文新段（`> 引用\n\n`）；
 *   - 嵌套：吸收刚生成的空内层分隔行后只退一层（`> > 引用\n>\n> `）；
 * - 非空引用行：按已解析 quote 容器链的当前深度前缀插入空引用分隔行 + 新引用段前缀
 *   （`\n${separator}\n${prefix}`），保留 `quoteContinuationGuard` 避免旧文档字面反斜杠
 *   被转成硬换行，并标记刚创建了空引用段；lazy continuation 行首拆行时复用原换行不再补空行。
 */
export function handleBlockquoteEnter(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state, dispatch } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  if (state.doc.lineAt(range.to).number !== line.number) {
    return false;
  }
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  const resolved = resolveActiveQuoteLine(state, line, records);
  if (!resolved) {
    return false;
  }
  const content = resolved.content;

  if (content.trim().length === 0) {
    if (!range.empty) {
      return false;
    }
    if (resolved.depth >= 2 && resolved.segments.length >= 2) {
      // 嵌套引用退出一层：仍留在外层引用内。先用空外层引用行（`>`）隔开内层内容与
      // 外层新段，避免 lazy continuation 把新段吸回；同时吸收刚生成的空内层分隔行，
      // 不堆叠多余空引用行。
      const outerSegments = resolved.segments.slice(0, -1);
      const outerRaw = outerSegments.join("");
      const nextLinePrefix = outerRaw.endsWith(" ") ? outerRaw : `${outerRaw} `;
      const separatorLine = outerRaw.replace(/[ \t]+$/u, "");
      const replacement = `${separatorLine}\n${nextLinePrefix}`;
      const removeStart = absorbEmptyQuoteMarkersStart(state, line);
      const preserveContinuationMarker =
        state.field(containerContinuationMarkerField, false) === true;
      dispatch(
        state.update({
          changes: { from: removeStart, to: line.to, insert: replacement },
          selection: EditorSelection.cursor(removeStart + replacement.length),
          ...(preserveContinuationMarker
            ? { effects: setContainerContinuationMarkerEffect.of(true) }
            : {}),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
          userEvent: "input.insertLine",
        }),
      );
      return true;
    }
    // 顶层空引用行：退出引用块到正文新段（保留后文 / 已有空行 / 文末换行），
    // 并吸收紧邻上方的空引用分隔行（新口径 Enter 刚生成的 `>` 行）。
    return dispatchContainerExit({ state, dispatch }, line, {
      absorbPrecedingEmptyQuoteLines: true,
    });
  }

  // 非空引用行：按已解析容器链的当前层级前缀插入「空引用分隔行 + 新引用段前缀」，
  // 并严格在真实光标/选区处拆开。
  //
  // 若光标前是**旧文档里本来就有的**奇数个反斜杠（字面内容，不是刚手打），
  // 直接插入 `\n<前缀>` 会让它在 cmark 里变成真正的硬换行、把原字符吞掉。
  // 这里按已验收的口径补一个 ASCII 保护空格：`反斜杠 + 空格 + LF + 前缀`，
  // cmark 实测为「字面反斜杠 + 软换行」，原文与撤销都精确还原。
  const quoteGuard = quoteContinuationGuard(state, range.from);
  const lazyLineStart = resolved.parsed === null && range.from === line.from;
  const insert = lazyLineStart
    ? `${resolved.separator}\n${resolved.prefix}`
    : `${quoteGuard}\n${resolved.separator}\n${resolved.prefix}`;
  dispatch(
    state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insert.length),
      scrollIntoView: true,
      effects: setContainerContinuationMarkerEffect.of(true),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      userEvent: "input.insertLine",
    }),
  );
  return true;
}

/**
 * 用户从普通正文直接键入、尚未提交的无空格引用行按 Enter：
 * - 在同一事务内给每个无空格新 marker 补一个 ASCII 空格（`>123` → `> 123`、
 *   `>>nested` → `> > nested`，已有空格/Tab/缩进逐字保留）；
 * - 随后按既有非空引用 Enter 行为插入空引用分隔行与新段前缀，光标落新段行首；
 * - 整个事务只有一个历史步，撤销精确恢复原标记与光标；裸 `>`、已加空格的快捷引用、
 *   旧文档已有引用（无 pending 记录）都不走这里。
 */
export function handlePendingQuoteEnter(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state, dispatch } = view;
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  if (!range.empty) {
    return false;
  }
  const head = range.head;
  const line = state.doc.lineAt(head);
  if (!isPendingQuoteLine(state, line.from)) {
    return false;
  }
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  const markerByFrom = new Map<number, SourceRange>();
  for (const record of records) {
    if (record.kind !== "quote" || record.parserCoverage !== "complete") {
      continue;
    }
    for (const marker of record.markerRanges) {
      if (state.doc.lineAt(marker.from).from === line.from) {
        markerByFrom.set(marker.from, marker);
      }
    }
  }
  const markers = [...markerByFrom.values()].toSorted((left, right) => left.from - right.from);
  if (markers.length === 0) {
    return false;
  }
  const parsed = parseQuoteLinePrefix(line.text);
  if (!parsed || parsed.content.trim().length === 0) {
    return false;
  }
  const insertAt = markers
    .filter((marker) => {
      if (marker.to > line.to) {
        return false;
      }
      const next = state.doc.sliceString(marker.to, marker.to + 1);
      return next !== " " && next !== "\t";
    })
    .map((marker) => marker.to);
  if (insertAt.length === 0) {
    return false;
  }
  const normalization = state.changes(insertAt.map((from) => ({ from, insert: " " })));
  const normalizedHead = normalization.mapPos(head, 1);
  const normalizedState = state.update({
    changes: normalization,
    selection: EditorSelection.cursor(normalizedHead),
  }).state;
  const normalizedLine = normalizedState.doc.lineAt(normalizedHead);
  const normalizedQuote = parseQuoteLinePrefix(normalizedLine.text);
  if (!normalizedQuote) {
    return false;
  }
  const quoteGuard = quoteContinuationGuard(normalizedState, normalizedHead);
  const separatorLine = normalizedQuote.prefix.replace(/[ \t]+$/u, "");
  const enterInsert = `${quoteGuard}\n${separatorLine}\n${normalizedQuote.prefix}`;
  const enterChanges = ChangeSet.of(
    [{ from: normalizedHead, insert: enterInsert }],
    normalizedState.doc.length,
  );
  const combined = normalization.compose(enterChanges);
  const cursor = normalizedHead + enterInsert.length;
  dispatch(
    state.update({
      changes: combined,
      selection: EditorSelection.cursor(cursor),
      scrollIntoView: true,
      effects: setContainerContinuationMarkerEffect.of(true),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      userEvent: "input.insertLine",
    }),
  );
  return true;
}

/**
 * 引用新段空行上按 Backspace：上方紧邻同层纯空引用分隔行时，一次合并回上一段末尾。
 *
 * 例：`> 引用\n>\n> |` → `> 引用|`；`> 引用\n>\n> |第二段` → `> 引用|第二段`。
 * 仅当光标位于引用前缀之后的正文起点（含纯空新段行末）时接管，不影响正文内退格。
 */
export const deleteQuoteParagraphSeparatorBackward: StateCommand = ({ state, dispatch }) => {
  if ((state.field(editorModeField, false) ?? "wysiwyg") !== "wysiwyg") {
    return false;
  }
  const selection = state.selection;
  if (selection.ranges.length !== 1) {
    return false;
  }
  const range = selection.main;
  if (!range.empty) {
    return false;
  }
  const doc = state.doc;
  const line = doc.lineAt(range.head);
  const quote = parseQuoteLinePrefix(line.text);
  if (!quote) {
    return false;
  }
  const contentStart = line.from + quote.prefix.length;
  if (range.head !== contentStart || line.number < 3) {
    return false;
  }
  const previousLine = doc.line(line.number - 1);
  const previousQuote = parseQuoteLinePrefix(previousLine.text);
  if (
    !previousQuote ||
    previousQuote.content.trim().length > 0 ||
    previousQuote.depth !== quote.depth
  ) {
    return false;
  }
  // 跨过连续空引用分隔行，找到上一层同深度的引用正文行。
  // 引用正文行可能是省略 marker 的 lazy continuation，按已解析 quote 容器深度与内容判定。
  let targetLineNumber = previousLine.number - 1;
  while (targetLineNumber >= 1) {
    const candidate = doc.line(targetLineNumber);
    const candidateQuote = parseQuoteLinePrefix(candidate.text);
    const candidateResolved = resolveQuoteLine(state, candidate);
    const candidateDepth = candidateResolved?.depth ?? candidateQuote?.depth;
    if (candidateDepth === undefined || candidateDepth !== quote.depth) {
      break;
    }
    const candidateContent =
      candidateResolved?.content ?? candidateQuote?.content ?? candidate.text;
    if (candidateContent.trim().length > 0) {
      dispatch(
        state.update({
          changes: { from: candidate.to, to: contentStart, insert: "" },
          selection: EditorSelection.cursor(candidate.to),
          scrollIntoView: true,
          userEvent: "delete.backward",
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
        }),
      );
      return true;
    }
    targetLineNumber -= 1;
  }
  return false;
};
