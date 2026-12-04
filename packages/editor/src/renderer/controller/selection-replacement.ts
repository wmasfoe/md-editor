/**
 * @file selection-replacement.ts
 * @description 选区替换端口：宿主拿到「用户已授权替换这段选区」的意向后，由编辑器落地。
 *
 * ## 为什么在 editor 包而不是宿主
 *
 * 一次「用新文本替换这段选区」的动作同时涉及三件编辑器语义：文档版本是否仍是同一个、
 * 那段源码现在还是不是原文、这次改动能否被一次撤销。宿主（MCP 桥、AI provider、插件）
 * 只应提供**意图与依据**（版本 + 范围 + 原文 + 新文本），不应自己算出「替换后的整篇文本」
 * 再走整篇替换 —— 那会绕过原文校验，也会把一次局部修改放大成整篇重渲染。
 *
 * 与 `document-protocol.ts` 同一协作者范式：不持有状态，视图与文档版本由 controller 通过
 * 窄 context 提供；落地走 `commitIsolatedViewEdit` 的单事务原语。
 */

import type { DocumentProtocolContext } from "./document-protocol.ts";
import { commitIsolatedViewEdit } from "./isolated-edit-commit.ts";

/** 端口只需要协议上下文里的视图、文档版本、生命周期与组合输入态。 */
export type SelectionReplacementPortContext = Pick<
  DocumentProtocolContext,
  "view" | "documentGeneration" | "contentRevision" | "destroyed" | "compositionActive"
>;

/**
 * 一次待落地的选区替换。
 *
 * `documentGeneration` / `contentRevision` / `from` / `to` / `originalText` 是**授权时的依据**，
 * 缺一不可：只比版本会漏掉「版本同步但范围换了」，只比原文会漏掉「范围外改了文档」。
 */
export interface SelectionReplacementRequest {
  readonly documentGeneration: number;
  readonly contentRevision: number;
  readonly from: number;
  readonly to: number;
  /** 授权时该范围里的原文；落地时逐字符比对。 */
  readonly originalText: string;
  /** 用于替换的新文本（可以是空串 = 删除选区）。 */
  readonly replacement: string;
}

export type SelectionReplacementResult =
  | {
      readonly status: "applied";
      readonly from: number;
      readonly to: number;
      readonly insertedLength: number;
    }
  /** 依据已过期：不改文档，宿主据此提示用户重新发起。 */
  | { readonly status: "stale"; readonly reason: "document" | "selection" | "original-text" }
  /** 组合输入（IME）进行中：推迟到组合结束后由宿主重试，绝不打断拼音上屏。 */
  | { readonly status: "composing" }
  | { readonly status: "destroyed" };

/**
 * 落地一次已授权的选区替换。
 *
 * 顺序刻意如此：先判生命周期（销毁后视图不可用），再判文档版本，最后才读视图文本 ——
 * 前两步失败时不需要触碰视图状态。
 */
export function applySelectionReplacement(
  context: SelectionReplacementPortContext,
  request: SelectionReplacementRequest,
): SelectionReplacementResult {
  if (context.destroyed) {
    return { status: "destroyed" };
  }
  if (
    request.documentGeneration !== context.documentGeneration ||
    request.contentRevision !== context.contentRevision
  ) {
    return { status: "stale", reason: "document" };
  }
  const doc = context.view.state.doc;
  if (
    !Number.isSafeInteger(request.from) ||
    !Number.isSafeInteger(request.to) ||
    request.from < 0 ||
    request.to < request.from ||
    request.to > doc.length
  ) {
    return { status: "stale", reason: "selection" };
  }
  if (doc.sliceString(request.from, request.to) !== request.originalText) {
    return { status: "stale", reason: "original-text" };
  }
  if (context.compositionActive || context.view.isComposing) {
    return { status: "composing" };
  }

  commitIsolatedViewEdit(context.view, {
    changes: { from: request.from, to: request.to, insert: request.replacement },
    userEvent: "edit.selectionReplacement",
    selection: { anchor: request.from + request.replacement.length },
  });

  return {
    status: "applied",
    from: request.from,
    to: request.to,
    insertedLength: request.replacement.length,
  };
}
