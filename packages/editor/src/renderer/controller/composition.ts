/** IME guards and deferred edit notification preserve their original dispatch ordering. */
import { Transaction } from "@codemirror/state";
import {
  endWysiwygCompositionGuardEffect,
  refreshWysiwygProjectionEffect,
  startWysiwygCompositionGuardEffect,
} from "../../wysiwyg/state/types.ts";
import { getCompositionTagConversionSpec } from "../../wysiwyg/editing/hard-break-composition-tag.ts";
import type {
  CodeMirrorRendererOptions,
  ExternalEditRequest,
  RendererViewAdapter,
} from "../types.ts";
export interface CompositionContext {
  readonly view: RendererViewAdapter;
  readonly destroyed: boolean;
  readonly options: Pick<CodeMirrorRendererOptions, "onQueuedExternalEditReady">;
  compositionActive: boolean;
  queuedExternalEdit: ExternalEditRequest | null;
  lastErrorCode: string | null;
}
export function startComposition(context: CompositionContext): void {
  if (context.compositionActive || context.destroyed) {
    return;
  }
  context.compositionActive = true;
  context.view.dispatch({
    effects: startWysiwygCompositionGuardEffect.of(
      context.view.state.selection.ranges.map((range) => ({
        from: range.from,
        to: range.to,
      })),
    ),
    annotations: Transaction.addToHistory.of(false),
  });
}

export function finishComposition(context: CompositionContext): void {
  if (!context.compositionActive) {
    return;
  }
  context.compositionActive = false;
  if (!context.destroyed) {
    const state = context.view.state;
    // 本次组合若正好发生在会话待定 `<br>` 后面，且已上屏同一行的可见正文，
    // 就把标签回写成反斜杠硬换行。候选、语法安全与选区映射全在编辑层判定，
    // 这里只负责与下面两项既有 effects **同事务**发出，不重建原事务注解。
    const conversion = getCompositionTagConversionSpec(state);
    const guardEffects = [
      endWysiwygCompositionGuardEffect.of(null),
      // G004 P0-2:composition 期间投影装饰只 map 未重建,结束必须全量重建一次,
      // 保证装饰与 IME 提交后的最终文档一致。
      refreshWysiwygProjectionEffect.of(null),
    ];
    context.view.dispatch(
      conversion
        ? { ...conversion, effects: [...conversion.effects, ...guardEffects] }
        : { effects: guardEffects, annotations: [Transaction.addToHistory.of(false)] },
    );
  }
  const request = context.queuedExternalEdit;
  context.queuedExternalEdit = null;
  if (request === null || context.destroyed) {
    return;
  }
  try {
    context.options.onQueuedExternalEditReady(request);
  } catch {
    context.lastErrorCode = "QUEUED_READY_CALLBACK_FAILED";
  }
}
