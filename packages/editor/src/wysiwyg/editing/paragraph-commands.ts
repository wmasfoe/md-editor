/**
 * @file paragraph-commands.ts
 * @description 正文段落 Enter 分段、段首 Backspace / 段尾 Delete 合并（正文级结构化命令）。
 *
 * 仅处理顶层正文段落（不触碰引用 / 列表 / 表格 / 代码块 / 标题等特殊块、手打硬换行与源码模式）：
 * - Enter：非空行（或行中 / 行尾）插入两次换行形成 Markdown 空行分段；光标已在新段开头
 *   （行首）再次按 Enter 时只插入一次换行，每次只多留一行。空行上按 Enter 同样只加一行。
 * - 选区非空：整体替换为段落分隔（两次换行），光标落新段行首。
 * - Backspace：段首（或新段待输入空行行首）且上方紧邻结构分隔空行时，一次撤销一个分段；
 *   若空行段里还有刻意保留的额外空行，只删分隔空行自身这一行，不吞掉其他空行。
 * - Delete：段尾且下方紧邻结构分隔空行时，一次撤销一个分段；额外空行场景同样只删一行。
 *
 * 全部操作在单次事务内完成，附带 `authorizeWysiwygProtectedChange` 供变更保护放行，并可被
 * 历史栈整体撤销/重做。
 */

import { isolateHistory } from "@codemirror/commands";
import { type ChangeSpec, EditorSelection, type Line, type StateCommand } from "@codemirror/state";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import {
  endsWithPathTail,
  isRecentlyTypedMarker,
  trailingHardBreakMarker,
} from "./hard-break-typed-marker.ts";
import {
  hasTrailingHardBreakMarker,
  isBlankDocumentLine,
  isProseParagraphLine,
  lineInsideSpecialBlock,
  separatorLineAfterParagraphEnd,
  separatorLineBeforeParagraphStart,
} from "../projections/paragraph-separator-projection.ts";
import {
  proseSplitStateField,
  setProseSplitStateEffect,
  type ProseSplitRestoreHint,
} from "./prose-split.ts";

function isWysiwygMode(state: Parameters<StateCommand>[0]["state"]): boolean {
  return state.field(editorModeField, false) === "wysiwyg";
}

/** 删除整行内容及其行末换行符时的结束偏移（EOF 无换行符时只到 line.to）。 */
function lineRemovalEnd(state: Parameters<StateCommand>[0]["state"], line: Line): number {
  return Math.min(state.doc.length, line.to + 1);
}

/** 选区经过的每一行都必须是正文段落行或空行，不能落在特殊块内，也不能碰到受保护结构。 */
function rangeEligibleForProseParagraphBreak(
  state: Parameters<StateCommand>[0]["state"],
  range: {
    readonly from: number;
    readonly to: number;
    readonly head: number;
    readonly empty: boolean;
  },
): boolean {
  const doc = state.doc;
  const startLine = doc.lineAt(range.from);
  const endLine = doc.lineAt(range.to);
  for (let lineNumber = startLine.number; lineNumber <= endLine.number; lineNumber += 1) {
    const line = doc.line(lineNumber);
    if (lineInsideSpecialBlock(state, line)) {
      return false;
    }
  }
  if (range.empty) {
    const line = doc.lineAt(range.head);
    // 只有**用户刚手打**的标记才让路给硬换行路径（由硬换行模块自己判定并插入）。
    // 旧文档里本来就有的字面反斜杠/空格必须走普通分段，否则原字符会被吞掉。
    const beforeCaret = line.text.slice(0, range.head - line.from);
    const marker = trailingHardBreakMarker(beforeCaret);
    if (
      marker &&
      isRecentlyTypedMarker(state, range.head - marker.text.length, marker.text) &&
      // 路径尾部的反斜杠不升级为硬换行，交回普通分段保留字面。
      !endsWithPathTail(state.doc.toString(), range.head)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * 正文 Enter：产生 Markdown 空行分段（两次换行）。返回 false 时交回既有结构化命令链。
 */
export const insertProseParagraphBreak: StateCommand = ({ state, dispatch }) => {
  if (!isWysiwygMode(state)) {
    return false;
  }
  const ranges = state.selection.ranges;
  if (ranges.length === 0) {
    return false;
  }
  for (const range of ranges) {
    if (!rangeEligibleForProseParagraphBreak(state, range)) {
      return false;
    }
  }

  const byRange = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from);
    if (range.empty) {
      const blankLine = isBlankDocumentLine(line);
      // 行首（含新段开头、行内换行后的行首、Enter 刚分段后的新段行首）或空行：只多留一行。
      let insert = blankLine || range.head === line.from ? "\n" : "\n\n";
      let cursorOffset = insert.length;
      // 软换行多行段落的上一行行尾按 Enter：下方同段续行仍会被 Markdown 视作同段，
      // 只插两次换行会让新段输入与下一行粘连；插入三次换行并停在中间新段空行，
      // 输入后得到 `line1\n\nmid\n\nline2`，上下两段完全隔离。
      if (
        !blankLine &&
        range.head === line.to &&
        !hasTrailingHardBreakMarker(line.text) &&
        line.number < state.doc.lines
      ) {
        const nextLine = state.doc.line(line.number + 1);
        if (isProseParagraphLine(state, nextLine)) {
          insert = "\n\n\n";
          cursorOffset = 2;
        }
      }
      return {
        changes: { from: range.head, insert },
        range: EditorSelection.cursor(range.head + cursorOffset),
      };
    }
    // 选区被段落分隔替换：删除选中内容并留下空行分段。
    return {
      changes: { from: range.from, to: range.to, insert: "\n\n" },
      range: EditorSelection.cursor(range.from + 2),
    };
  });

  if (byRange.changes.empty) {
    return false;
  }
  // 记录「刚刚分出的新段空行」及立即还原提示：投影按新段首行对待这些空行以稳定
  // 首字符输入前后的 1.5 倍基线位置；紧随其后的 Backspace 则一次性原位还原。
  const newDoc = byRange.changes.apply(state.doc);
  const freshParagraphStarts: number[] = [];
  for (const range of byRange.selection.ranges) {
    const line = newDoc.lineAt(Math.max(0, Math.min(range.head, newDoc.length)));
    if (isBlankDocumentLine(line)) {
      freshParagraphStarts.push(line.from);
    }
  }
  const inverseChanges: ChangeSpec[] = [];
  byRange.changes.iterChanges((fromA, toA, fromB, toB) => {
    inverseChanges.push({
      from: fromB,
      to: toB,
      insert: state.doc.sliceString(fromA, toA),
    });
  });
  const restore: ProseSplitRestoreHint = {
    inverseChanges,
    restoreSelection: state.selection,
    exitCursor: byRange.selection.main.head,
  };
  dispatch(
    state.update({
      changes: byRange.changes,
      selection: byRange.selection,
      scrollIntoView: true,
      userEvent: "input",
      effects: setProseSplitStateEffect.of({
        freshParagraphStarts: Object.freeze(freshParagraphStarts),
        restore,
      }),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
};

/**
 * 正文 Enter 分段后的立即 Backspace：一次事务原位还原到分段前的文档与选区。
 * 仅当用户尚未移动光标/未做任何改动（提示仍有效）时生效，因此不会误删已输入文字。
 */
export const restoreProseSplitBackward: StateCommand = ({ state, dispatch }) => {
  const hint = state.field(proseSplitStateField, false)?.restore ?? null;
  if (!hint) {
    return false;
  }
  const selection = state.selection;
  if (selection.ranges.length !== 1) {
    return false;
  }
  const range = selection.main;
  if (!range.empty || range.head !== hint.exitCursor) {
    return false;
  }
  dispatch(
    state.update({
      changes: hint.inverseChanges as ChangeSpec[],
      selection: hint.restoreSelection,
      scrollIntoView: true,
      userEvent: "delete.backward",
      effects: setProseSplitStateEffect.of(null),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
};

/**
 * 正文段首 Backspace：一次撤销一个段落分段。
 *
 * - 若分隔空行上方还有刻意保留的额外空行：只删除分隔空行自身这一行，保留其他空行。
 * - 否则删除整段分隔的两个换行，光标回到分段前（上一段末行行尾）的原位。
 */
export const deleteProseParagraphSeparatorBackward: StateCommand = ({ state, dispatch }) => {
  if (!isWysiwygMode(state)) {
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
  const head = range.head;
  const line = state.doc.lineAt(head);
  if (head !== line.from) {
    return false;
  }
  const separatorLineNumber = separatorLineBeforeParagraphStart(state, line.number);
  if (separatorLineNumber === null) {
    return false;
  }
  const separatorLine = state.doc.line(separatorLineNumber);
  const previousLineNumber = separatorLineNumber - 1;
  const hasExtraBlankLineBeforeSeparator =
    previousLineNumber >= 1 && isBlankDocumentLine(state.doc.line(previousLineNumber));
  const previousLine = state.doc.line(previousLineNumber);
  if (hasExtraBlankLineBeforeSeparator) {
    // 只吃掉分隔空行整行（含行内 ASCII 空白与一个 LF），保留上方刻意多留的空行。
    dispatch(
      state.update({
        changes: { from: separatorLine.from, to: lineRemovalEnd(state, separatorLine), insert: "" },
        selection: EditorSelection.cursor(separatorLine.from),
        scrollIntoView: true,
        userEvent: "delete.backward",
        annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      }),
    );
    return true;
  }
  // 标准单空行分段：删除两个换行与分隔行整行空白，光标回到上一段末行行尾。
  const previousLineEnd = previousLine.to;
  dispatch(
    state.update({
      changes: { from: previousLineEnd, to: head, insert: "" },
      selection: EditorSelection.cursor(previousLineEnd),
      scrollIntoView: true,
      userEvent: "delete.backward",
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
};

/**
 * 正文段尾 Delete：一次撤销一个段落分段（与段首 Backspace 对称）。
 */
export const deleteProseParagraphSeparatorForward: StateCommand = ({ state, dispatch }) => {
  if (!isWysiwygMode(state)) {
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
  const head = range.head;
  const line = state.doc.lineAt(head);
  if (head !== line.to || !isProseParagraphLine(state, line)) {
    return false;
  }
  const separatorLineNumber = separatorLineAfterParagraphEnd(state, line.number);
  if (separatorLineNumber === null) {
    return false;
  }
  const separatorLine = state.doc.line(separatorLineNumber);
  const hasExtraBlankLineBeforeSeparator = separatorLineNumber > line.number + 1;
  if (hasExtraBlankLineBeforeSeparator) {
    // 只删除段落后的第一整行空行（含行内 ASCII 空白与一个 LF），不吞掉靠后的空行。
    const firstBlankLine = state.doc.line(line.number + 1);
    dispatch(
      state.update({
        changes: {
          from: firstBlankLine.from,
          to: lineRemovalEnd(state, firstBlankLine),
          insert: "",
        },
        selection: EditorSelection.cursor(line.to),
        scrollIntoView: true,
        userEvent: "delete.forward",
        annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      }),
    );
    return true;
  }
  // 标准单空行分段：删除两个换行与分隔行整行空白，光标留在上一段末行行尾。
  dispatch(
    state.update({
      changes: { from: line.to, to: lineRemovalEnd(state, separatorLine), insert: "" },
      selection: EditorSelection.cursor(line.to),
      scrollIntoView: true,
      userEvent: "delete.forward",
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
};
