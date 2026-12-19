import { EditorState, StateEffect, Transaction, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import { getWysiwygDiagnostics } from "../../diagnostics.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import {
  authorizeWysiwygProtectedChange,
  isWysiwygStructuredCommandAuthorized,
} from "./change-authorization.ts";
import { wysiwygProjectionField } from "./projection-field.ts";
import { getCodeBlockProtectedRanges } from "../projections/code-block-projection.ts";

export const protectedWysiwygChangeRejectedEffect = StateEffect.define<null>();
export const WYSIWYG_SOURCE_MODE_REQUIRED_MESSAGE =
  "This Markdown syntax can only be edited in source mode.";

export const wysiwygChangeProtection: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (isWysiwygChangeAllowed(transaction)) {
      return transaction;
    }
    getWysiwygDiagnostics(transaction.startState)?.recordProtectedChangeRejection();
    // Replace the rejected transaction so its explicit selection cannot move
    // after the document change is removed.
    return {
      selection: transaction.startState.selection,
      effects: [
        protectedWysiwygChangeRejectedEffect.of(null),
        EditorView.announce.of(WYSIWYG_SOURCE_MODE_REQUIRED_MESSAGE),
      ],
      annotations: Transaction.addToHistory.of(false),
      userEvent: "input.wysiwyg-protected",
    };
  },
);

/**
 * 先问保护层的粘贴写入判定：受保护语义下粘贴不得绕过保护层。
 *
 * 调用方先用它判定已构造的事务，只有允许时才带授权注解落地：授权不是无条件放行，
 * 而是「保护层已确认这次变更不碰受保护区」之后的显式声明。
 */
export function isWysiwygPasteAllowed(transaction: Transaction): boolean {
  return isWysiwygChangeAllowed(transaction);
}

export function isWysiwygChangeAllowed(transaction: Transaction): boolean {
  if (
    !transaction.docChanged ||
    transaction.startState.field(editorModeField) === "source" ||
    transaction.isUserEvent("undo") ||
    transaction.isUserEvent("redo") ||
    isWysiwygStructuredCommandAuthorized(transaction.startState) ||
    transaction.annotation(authorizeWysiwygProtectedChange) === true
  ) {
    return true;
  }

  const protectedRanges = transaction.startState.field(wysiwygProjectionField).protectedRanges;
  if (protectedRanges.length === 0) {
    return true;
  }
  if (transactionTouchesCodeBlockSyntax(transaction)) {
    return false;
  }

  let allowed = true;
  transaction.changes.iterChangedRanges((from, to) => {
    if (!allowed) {
      return;
    }
    for (const protectedRange of protectedRanges) {
      if (!changesTouchRange(from, to, protectedRange.from, protectedRange.to)) {
        continue;
      }
      const broadSelectionCoversRange = transaction.startState.selection.ranges.some(
        (selection) =>
          !selection.empty &&
          selection.from <= protectedRange.from &&
          selection.to >= protectedRange.to &&
          // 按 provenance kind 区分放行语义：
          // - table/html：恰好相等选区也放行（整块原子选中后直接打字/粘贴/Delete
          //   等价于"先删整表再输入"）；同时容忍拖选含尾随换行
          //   （selection.to 到 fullRange.to + 1，layout decoration 替换范围含尾随换行）。
          // - 其他来源：必须严格更宽（G012 语义：恰好拒绝、跨块更宽才放行），
          //   避免默认 atom（footnote/autolink/reference）被恰好选区静默删除。
          (protectedRange.kind === "table" ||
            protectedRange.kind === "html" ||
            protectedRange.kind === "mdx" ||
            protectedRange.kind === "code" ||
            selection.from < protectedRange.from ||
            selection.to > protectedRange.to),
      );
      if (!broadSelectionCoversRange) {
        allowed = false;
        return;
      }
    }
  });
  return allowed;
}

function transactionTouchesCodeBlockSyntax(transaction: Transaction): boolean {
  const codeBlocks = transaction.startState.field(markdownRangeIndexField).byKind("deferred-code");
  if (codeBlocks.length === 0) {
    return false;
  }

  let touchesUncoveredCodeSyntax = false;
  transaction.changes.iterChangedRanges((from, to) => {
    if (touchesUncoveredCodeSyntax) {
      return;
    }
    for (const record of codeBlocks) {
      const protectedCodeRanges = getCodeBlockProtectedRanges(record);
      if (!protectedCodeRanges.some((range) => changesTouchRange(from, to, range.from, range.to))) {
        continue;
      }
      const sourceRange = record.codeBlock?.sourceBlockRange ?? record.fullRange;
      const coveredBySelection = transaction.startState.selection.ranges.some(
        (selection) =>
          !selection.empty && selection.from <= sourceRange.from && selection.to >= sourceRange.to,
      );
      const coveredByChange = from <= sourceRange.from && to >= sourceRange.to;
      if (!coveredBySelection && !coveredByChange) {
        touchesUncoveredCodeSyntax = true;
        return;
      }
    }
  });
  return touchesUncoveredCodeSyntax;
}

function changesTouchRange(from: number, to: number, rangeFrom: number, rangeTo: number): boolean {
  return from === to ? from > rangeFrom && from < rangeTo : from < rangeTo && to > rangeFrom;
}
