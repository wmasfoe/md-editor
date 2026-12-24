/**
 * @file isolated-edit-commit.ts
 * @description 宿主确认后落地的「一次可撤销」编辑提交原语。
 *
 * 两个前置条件缺一不可，且都属于编辑器语义，不能交给宿主自行拼装：
 * 1. `isolateHistory` + `addToHistory`：把这次改动与相邻打字隔离开，用户按一次撤销即可整体回退；
 * 2. `authorizeWysiwygProtectedChange`：用户显式确认（排版预览、AI 建议、选区替换）等价于授权，
 *    否则受保护区（表格单元格 / 围栏代码 / 原子控件）会静默拒绝改动，出现「已确认却没落字」。
 *
 * 只做这两件事，规则与是否该落地由调用方判定。
 */

import { isolateHistory } from "@codemirror/commands";
import {
  Facet,
  Transaction,
  type ChangeSpec,
  type EditorSelection,
  type StateEffect,
  type TransactionSpec,
} from "@codemirror/state";
import type { DocumentProtocolContext } from "./document-protocol.ts";
import { rendererTransactionOrigin } from "../../origin.ts";
import { aiSuggestionAcceptedAnnotation } from "../../wysiwyg/view/suggestion-model.ts";
import type { CodeMirrorRendererOptions } from "../types.ts";
import { authorizeWysiwygProtectedChange } from "../../wysiwyg/state/change-authorization.ts";

export interface IsolatedEditSpec {
  /** 单事务内的全部变更；多条时按 `from` 升序给出（CodeMirror 的要求）。 */
  readonly changes: ChangeSpec | readonly ChangeSpec[];
  /** 事务来源标识，用于用户事件溯源（`edit.*`）。 */
  readonly userEvent: string;
  /** 落地后的光标/选区；缺省保留 CodeMirror 的映射结果。 */
  readonly selection?: EditorSelection | { readonly anchor: number; readonly head?: number };
  /** 与本次编辑同一事务落地的视图层 effects（例如落笔淡高亮）；不得改写文档。 */
  readonly effects?: readonly StateEffect<unknown>[];
  readonly annotations?: TransactionSpec["annotations"];
}

// Keyboard and pointer acceptance share the controller commit path with the public ports.
export const isolatedViewEditFacet = Facet.define<
  (spec: IsolatedEditSpec) => boolean,
  ((spec: IsolatedEditSpec) => boolean) | undefined
>({
  combine: (values) => values[0],
});

export function isolatedViewEditTransaction(spec: IsolatedEditSpec): TransactionSpec {
  const annotations = spec.annotations === undefined ? [] : [spec.annotations].flat();
  return {
    ...spec,
    annotations: [
      ...annotations,
      Transaction.addToHistory.of(true),
      isolateHistory.of("full"),
      authorizeWysiwygProtectedChange.of(true),
    ],
  };
}

export function commitIsolatedViewEdit(
  context: Pick<
    DocumentProtocolContext,
    | "clientId"
    | "view"
    | "viewId"
    | "stateEpochId"
    | "ledger"
    | "contentRevision"
    | "documentGeneration"
    | "pendingExternalEdit"
  >,
  spec: IsolatedEditSpec,
  commitLocalEdit: CodeMirrorRendererOptions["commitLocalEdit"],
  onAccepted: CodeMirrorRendererOptions["onAiSuggestionAccepted"],
): boolean {
  const start = context.view.state;
  const edit = isolatedViewEditTransaction(spec);
  const expected = start.changes(spec.changes).apply(start.doc);
  if (start.doc.eq(expected)) return false;

  let committed: Transaction | undefined;
  if (commitLocalEdit) {
    const operationId = `${context.clientId}:local:${context.ledger.documentTransactionCount + 1}`;
    const request = {
      operationId,
      expectedGeneration: context.documentGeneration,
      expectedContentRevision: context.contentRevision,
    };
    const result = commitLocalEdit(request, start.doc.toString(), () => {
      if (context.view.state !== start) return null;
      const transaction = start.update(edit, {
        annotations: rendererTransactionOrigin.of({ kind: "external-edit", operationId }),
      });
      if (!expected.eq(transaction.newDoc)) return null;
      context.pendingExternalEdit = request;
      try {
        context.view.dispatchTransaction(transaction);
        if (context.view.state !== transaction.state) return null;
        committed = transaction;
        return {
          operationId,
          markdown: transaction.newDoc.toString(),
          viewId: context.viewId,
          stateEpochId: context.stateEpochId,
          transactionSequence: context.ledger.documentTransactionCount,
        };
      } finally {
        if (!committed) context.pendingExternalEdit = null;
      }
    });
    if (!result) return false;
  } else {
    // A standalone renderer owns only the view. Its host handles normal local publication.
    const candidate = start.update(edit);
    if (!expected.eq(candidate.newDoc)) return false;
    context.view.dispatchTransaction(candidate);
    if (context.view.state !== candidate.state) return false;
    committed = candidate;
  }

  const accepted = committed?.annotation(aiSuggestionAcceptedAnnotation);
  if (accepted) {
    try {
      onAccepted?.(accepted);
    } catch (error) {
      console.error("[suggestion acceptance callback failed]", error);
    }
  }
  return committed !== undefined;
}
