/**
 * @file hard-break-protection.ts
 * @description 既有硬换行在编辑中失效时的同事务保护。
 *
 * 只处理编辑前真实存在、且本次事务直接改到的 HardBreak（反斜杠 / 两个以上空格）：
 * - 普通 Enter 把硬换行改为段落时，移除遗留标记，不留字面反斜杠/空格；
 * - 删除/替换下行内容、下行输入块语法等导致 HardBreak 失效时，同事务改为受控 `<br>`，
 *   并按所在引用/列表容器清理续行前缀；
 * - 不触碰源码模式、整篇加载/替换、撤销重做、字面反斜杠、代码与其它无关段落。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  ChangeSet,
  type Annotation,
  EditorState,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
import { continuationPrefixForText } from "../../markdown/line-break-prefix.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import type { MarkdownRangeRecord } from "@md-editor/plugin-sdk/syntax";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { setProseSplitStateEffect } from "./prose-split.ts";

const CONTROLLED_LINE_BREAK_TAG = "<br>";

const hardBreakProtectionParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);

interface ChangedRange {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
}

interface TextChange {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

type AnnotatedTransaction = Transaction & {
  readonly annotations?: readonly Annotation<unknown>[];
};

function replacesWholeDocument(transaction: Transaction): boolean {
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

function isWysiwygState(state: EditorState): boolean {
  return (state.field(editorModeField, false) ?? "wysiwyg") === "wysiwyg";
}

function changedRangesOf(transaction: Transaction): readonly ChangedRange[] {
  const ranges: ChangedRange[] = [];
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push({ fromA, toA, fromB, toB });
  });
  return ranges;
}

/** 该事务是否直接改到候选硬换行（上行尾/标记或其后正文）。 */
function changeAffectsHardBreak(
  markerStart: number,
  newlineEnd: number,
  change: ChangedRange,
): boolean {
  if (change.fromA === change.toA) {
    // 插入：只有落在标记内部/换行之后才可能让原硬换行失效（标记前的输入不改变它）。
    return change.fromA > markerStart && change.fromA >= newlineEnd - 1;
  }
  if (change.fromA >= newlineEnd) {
    return true;
  }
  return change.toA >= markerStart;
}

function collectCandidateBreaks(
  state: EditorState,
  index: MarkdownRangeIndex,
  changed: readonly ChangedRange[],
): readonly MarkdownRangeRecord[] {
  const doc = state.doc;
  const candidates = new Map<string, MarkdownRangeRecord>();
  for (const change of changed) {
    const from = Math.max(0, Math.min(change.fromA, doc.length));
    const to = Math.max(from, Math.min(change.toA, doc.length));
    const startLine = doc.lineAt(from);
    const endLine = doc.lineAt(to);
    for (const record of index.touching(startLine.from, endLine.to)) {
      if (
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        !candidates.has(record.id)
      ) {
        candidates.set(record.id, record);
      }
    }
  }
  return [...candidates.values()].toSorted(
    (left, right) => left.fullRange.from - right.fullRange.from,
  );
}

function findHardBreakNode(node: SyntaxNode, relativeFrom: number, relativeTo: number): boolean {
  if (node.name === "HardBreak" && node.from === relativeFrom && node.to === relativeTo) {
    return true;
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (findHardBreakNode(child, relativeFrom, relativeTo)) {
      return true;
    }
  }
  return false;
}

function hasSafeHardBreakInSource(
  source: string,
  relativeFrom: number,
  relativeTo: number,
): boolean {
  const tree = hardBreakProtectionParser.parse(source);
  return findHardBreakNode(tree.topNode, relativeFrom, relativeTo);
}

function clampPosition(position: number, length: number): number {
  return Math.max(0, Math.min(position, length));
}

/** 新文档中换行后下一行的必续前缀长度（引用 `>` / 列表缩进等），用于清理暴露的多余前缀。 */
function continuationPrefixEnd(newDoc: EditorState["doc"], newFrom: number, newTo: number): number {
  if (newTo === newDoc.length) {
    return newTo;
  }
  const nextLine = newDoc.lineAt(newTo);
  if (nextLine.from !== newTo) {
    return newTo;
  }
  const required = continuationPrefixForText(newDoc.lineAt(newFrom).text);
  if (required.length === 0) {
    return newTo;
  }
  const text = newDoc.sliceString(nextLine.from, nextLine.to);
  let matched = 0;
  while (
    matched < required.length &&
    matched < text.length &&
    text[matched] === required[matched]
  ) {
    matched += 1;
  }
  return newTo + matched;
}

function paragraphReplacedLowerLine(
  record: MarkdownRangeRecord,
  changed: readonly ChangedRange[],
): boolean {
  const boundary = record.fullRange.to;
  return changed.some((change) => change.fromA === boundary && change.toA > boundary);
}

function buildReplacementChange(
  transaction: Transaction,
  record: MarkdownRangeRecord,
  newFrom: number,
  newMarkerEnd: number,
  newTo: number,
  changed: readonly ChangedRange[],
): TextChange | null {
  const paragraphEffect = transaction.effects.some((effect) => effect.is(setProseSplitStateEffect));
  if (paragraphEffect) {
    if (paragraphReplacedLowerLine(record, changed)) {
      // 选区分段替换了下行：连同原换行一起移除，避免留下多余空行或字面标记。
      return { from: newFrom, to: newTo, insert: "" };
    }
    // 光标处 Enter 拆段：只移除硬换行标记，保留原物理换行 + 新插入的分段换行。
    return { from: newFrom, to: newMarkerEnd, insert: "" };
  }
  const replaceEnd = continuationPrefixEnd(transaction.newDoc, newFrom, newTo);
  return { from: newFrom, to: replaceEnd, insert: CONTROLLED_LINE_BREAK_TAG };
}

function protectedTransactionSpecs(
  transaction: Transaction,
  replacements: readonly TextChange[],
): TransactionSpec[] {
  if (replacements.length === 0) {
    return [];
  }
  const extraChanges = ChangeSet.of(replacements, transaction.newDoc.length);
  const inheritedAnnotations = ((transaction as AnnotatedTransaction).annotations ?? []).filter(
    (annotation) => annotation.type !== authorizeWysiwygProtectedChange,
  );
  const baseSpec: TransactionSpec = {
    changes: transaction.changes,
    ...(transaction.selection ? { selection: transaction.selection } : {}),
    effects: transaction.effects,
    scrollIntoView: transaction.scrollIntoView,
    annotations: [
      ...inheritedAnnotations,
      authorizeWysiwygProtectedChange.of(true),
      isolateHistory.of("full"),
    ],
  };
  return [baseSpec, { changes: extraChanges, sequential: true }];
}

/**
 * 硬换行编辑保护事务过滤器：仅在 HardBreak 被本次编辑破坏后补充同事务修正。
 */
export const hardBreakProtectionFilter = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged || !isWysiwygState(transaction.startState)) {
    return transaction;
  }
  if (transaction.isUserEvent("undo") || transaction.isUserEvent("redo")) {
    return transaction;
  }
  if (replacesWholeDocument(transaction)) {
    return transaction;
  }
  const oldState = transaction.startState;
  const index = oldState.field(markdownRangeIndexField, false);
  if (!index) {
    return transaction;
  }
  const changed = changedRangesOf(transaction);
  if (changed.length === 0) {
    return transaction;
  }
  const candidates = collectCandidateBreaks(oldState, index, changed);
  if (candidates.length === 0) {
    return transaction;
  }
  const replacements: TextChange[] = [];
  for (const record of candidates) {
    const from = record.fullRange.from;
    const to = record.fullRange.to;
    const raw = oldState.doc.sliceString(from, to);
    const newline = raw.endsWith("\r\n") ? "\r\n" : raw.endsWith("\n") ? "\n" : "";
    if (newline.length === 0) {
      continue;
    }
    const markerLength = raw.length - newline.length;
    if (markerLength <= 0) {
      continue;
    }
    if (!changed.some((change) => changeAffectsHardBreak(from, to, change))) {
      continue;
    }
    const markerText = raw.slice(0, markerLength);
    const newFrom = transaction.changes.mapPos(from, -1);
    const newMarkerEnd = transaction.changes.mapPos(from + markerLength, -1);
    const newTo = transaction.changes.mapPos(to, -1);
    if (!(newFrom <= newMarkerEnd && newMarkerEnd <= newTo)) {
      continue;
    }
    if (
      transaction.newDoc.sliceString(newFrom, newMarkerEnd) !== markerText ||
      transaction.newDoc.sliceString(newMarkerEnd, newTo) !== newline
    ) {
      continue;
    }
    const newDocLength = transaction.newDoc.length;
    const blockFrom = clampPosition(
      transaction.changes.mapPos(record.blockRange.from, -1),
      newDocLength,
    );
    const blockTo = clampPosition(
      transaction.changes.mapPos(record.blockRange.to, 1),
      newDocLength,
    );
    if (newFrom < blockFrom || newTo > blockTo) {
      continue;
    }
    const blockSource = transaction.newDoc.sliceString(blockFrom, blockTo);
    if (hasSafeHardBreakInSource(blockSource, newFrom - blockFrom, newTo - blockFrom)) {
      continue;
    }
    const replacement = buildReplacementChange(
      transaction,
      record,
      newFrom,
      newMarkerEnd,
      newTo,
      changed,
    );
    if (replacement && replacement.to >= replacement.from) {
      replacements.push(replacement);
    }
  }
  if (replacements.length === 0) {
    return transaction;
  }
  replacements.sort((left, right) => left.from - right.from || left.to - right.to);
  const nonOverlapping: TextChange[] = [];
  let lastEnd = -1;
  for (const replacement of replacements) {
    if (replacement.from < lastEnd) {
      continue;
    }
    nonOverlapping.push(replacement);
    lastEnd = replacement.to;
  }
  const specs = protectedTransactionSpecs(transaction, nonOverlapping);
  return specs.length > 0 ? specs : transaction;
});

export const hardBreakProtectionExtension: Extension = hardBreakProtectionFilter;
