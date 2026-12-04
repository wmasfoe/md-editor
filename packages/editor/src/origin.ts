import { Annotation, type Transaction } from "@codemirror/state";

export type RendererTransactionOrigin =
  | { readonly kind: "external-edit"; readonly operationId: string }
  /**
   * 同一篇文档的外部核对落地：局部事务，不写入本地历史，只参与历史映射。
   */
  | { readonly kind: "external-reconcile" }
  | { readonly kind: "reconcile" }
  | { readonly kind: "mode"; readonly operationId: string }
  | { readonly kind: "mode-rollback"; readonly operationId: string }
  | { readonly kind: "code-block-line-numbers" }
  | { readonly kind: "inline-style-markers" }
  | { readonly kind: "markdown-lint" };

export const rendererTransactionOrigin = Annotation.define<RendererTransactionOrigin>();

export function readRendererTransactionOrigin(
  transaction: Transaction,
): RendererTransactionOrigin | undefined {
  return transaction.annotation(rendererTransactionOrigin);
}
