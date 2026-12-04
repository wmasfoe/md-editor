/**
 * @file typography-ports.ts
 * @description 中文排版端口：把视图状态交给纯计算层，并单事务落地已确认的编辑。
 *
 * 与 `document-protocol.ts` 同一协作者范式：**不持有状态**，视图与文档版本由 controller 通过
 * 窄 context 提供。这里只做三件事：读当前选区、校验计划是否过期、把计划里的多条编辑
 * **一次事务**提交；规则与受保护范围全在 `../../typography/cjk-typography.ts`。
 */

import { isolateHistory } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { authorizeWysiwygProtectedChange } from "../../wysiwyg/state/change-authorization.ts";
import {
  buildCjkTypographyPlan,
  inspectCjkTypographyPlan,
  type CjkTypographyApplyResult,
  type CjkTypographyPlan,
  type CjkTypographyPlanResult,
} from "../../typography/cjk-typography.ts";
import type { DocumentProtocolContext } from "./document-protocol.ts";

/** 排版端口只需要协议上下文里的视图、文档版本与生命周期。 */
export type TypographyPortContext = Pick<
  DocumentProtocolContext,
  "view" | "documentGeneration" | "contentRevision" | "destroyed"
>;

/** 按当前选区出计划；选区为空时返回 `no-selection`（不猜目标范围）。 */
export function planCjkTypography(context: TypographyPortContext): CjkTypographyPlanResult {
  if (context.destroyed) {
    return { status: "unavailable" };
  }
  const selection = context.view.state.selection.main;
  return buildCjkTypographyPlan({
    state: context.view.state,
    documentGeneration: context.documentGeneration,
    contentRevision: context.contentRevision,
    target: { from: selection.from, to: selection.to },
  });
}

/**
 * 确认后应用计划：过期则拒绝，否则用**一个**事务写入全部编辑。
 *
 * 单事务 + `isolateHistory`：一次撤销即可全部回退，而不会把排版改动和相邻打字混成一步。
 */
export function applyCjkTypography(
  context: TypographyPortContext,
  plan: CjkTypographyPlan,
): CjkTypographyApplyResult {
  if (context.destroyed) {
    return { status: "destroyed" };
  }
  const selection = context.view.state.selection.main;
  const inspection = inspectCjkTypographyPlan(
    context.view.state,
    {
      documentGeneration: context.documentGeneration,
      contentRevision: context.contentRevision,
      selection: { from: selection.from, to: selection.to },
    },
    plan,
  );
  if (inspection.check !== "fresh" || !inspection.changes) {
    return {
      status: "stale",
      reason: inspection.check === "selection-changed" ? "selection" : "document",
    };
  }

  context.view.dispatch({
    changes: inspection.changes,
    userEvent: "edit.cjkTypography",
    annotations: [
      Transaction.addToHistory.of(true),
      isolateHistory.of("full"),
      authorizeWysiwygProtectedChange.of(true),
    ],
  });
  return { status: "applied", appliedCount: plan.edits.length };
}
