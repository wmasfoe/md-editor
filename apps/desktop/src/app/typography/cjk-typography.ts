/**
 * @file cjk-typography.ts
 * @description 桌面端「中文排版规范化」流程编排：取计划 → 展示 diff → 确认落地。
 *
 * 规则与受保护范围归编辑器（`@md-editor/editor` 的 `planCjkTypography`），本模块只做两件事：
 * 1. 把端口结果翻译成 UI 可用的状态（无选区 / 仍在解析 / 无可调整 / 就绪）；
 * 2. 确认时先用**当前文档版本 + 当前选区原文**校验预览是否过期，再把已确认的计划交给端口
 *    单事务应用。过期一律不落地 —— 宁可让用户重跑，也不把旧偏移写进新文本。
 */

import type { CodeMirrorEditorPorts, CjkTypographyPlan } from "@md-editor/editor";

/** 除「已就绪」之外的每一种结局都对应一条本地化提示。 */
export type CjkTypographyNotice =
  | "editor-unavailable"
  | "no-selection"
  | "coverage-incomplete"
  | "no-changes"
  | "composing"
  | "stale";

/**
 * 提示 → i18n key 的**唯一**映射。
 *
 * 控制器只负责 `t(key)`，不重复一遍 if/switch；key 的联合类型让 `t()` 保持静态校验。
 */
const NOTICE_KEYS = {
  "editor-unavailable": "cjkTypography.editorUnavailable",
  "no-selection": "cjkTypography.noSelection",
  "coverage-incomplete": "cjkTypography.coverageIncomplete",
  "no-changes": "cjkTypography.noChanges",
  composing: "cjkTypography.composing",
  stale: "cjkTypography.stale",
} as const satisfies Record<CjkTypographyNotice, string>;

export type CjkTypographyNoticeKey = (typeof NOTICE_KEYS)[CjkTypographyNotice];

export function cjkTypographyNoticeKey(notice: CjkTypographyNotice): CjkTypographyNoticeKey {
  return NOTICE_KEYS[notice];
}

/** 命令入口的结局：`ready` 打开预览，其余只提示（不猜目标、不自动改文档）。 */
export type CjkTypographyPreviewRequest =
  | { readonly kind: "ready"; readonly plan: CjkTypographyPlan }
  | { readonly kind: "notice"; readonly notice: CjkTypographyNotice };

/** 命令入口：向编辑器要计划，并把端口状态归约成「打开预览」或「一条提示」。 */
export function requestCjkTypographyPreview(
  ports: CodeMirrorEditorPorts | null,
): CjkTypographyPreviewRequest {
  if (!ports) {
    return { kind: "notice", notice: "editor-unavailable" };
  }
  const result = ports.planCjkTypography();
  // 穷举 switch：端口新增一个状态时，这里必须跟着决定对应的宿主提示（不靠默认分支猜）。
  switch (result.status) {
    case "planned":
      return { kind: "ready", plan: result.plan };
    case "unavailable":
      return { kind: "notice", notice: "editor-unavailable" };
    case "no-selection":
      return { kind: "notice", notice: "no-selection" };
    case "coverage-incomplete":
      return { kind: "notice", notice: "coverage-incomplete" };
    case "no-changes":
      return { kind: "notice", notice: "no-changes" };
    case "composing":
      return { kind: "notice", notice: "composing" };
  }
}

/** 确认时用于过期校验的当前宿主状态。 */
export interface CjkTypographyDocumentState {
  readonly documentGeneration: number;
  readonly contentRevision: number;
  /** 端口不可用时为 null：此时无法校验选区原文，按过期处理。 */
  readonly selection: {
    readonly from: number;
    readonly to: number;
    readonly text: string;
  } | null;
}

/**
 * 预览是否仍然对应当前文档与选区。
 *
 * 三道校验缺一不可：文档版本（generation + contentRevision）、选区范围、**选区原文**。
 * 只比版本号会漏掉「版本同步但选区换了」；只比原文会漏掉「别处改了文档」。
 */
export function isCjkTypographyPlanFresh(
  plan: CjkTypographyPlan,
  current: CjkTypographyDocumentState,
): boolean {
  const { selection } = current;
  return (
    selection !== null &&
    plan.documentGeneration === current.documentGeneration &&
    plan.contentRevision === current.contentRevision &&
    plan.target.from === selection.from &&
    plan.target.to === selection.to &&
    plan.original === selection.text
  );
}

/** 确认入口的结局：成功带应用条数，失败只带一条提示。 */
export type CjkTypographyConfirmResult =
  | { readonly kind: "applied"; readonly appliedCount: number }
  | { readonly kind: "notice"; readonly notice: CjkTypographyNotice };

/**
 * 确认入口：用**当前**文档版本 + 当前选区原文校验预览是否过期，再交给端口单事务落地。
 *
 * 端口内部还会用同一套条件再校验一次（二次防御）：宿主判断与渲染器状态之间仍可能有时序缝隙。
 */
export function confirmCjkTypographyPreview(
  ports: CodeMirrorEditorPorts | null,
  plan: CjkTypographyPlan,
  current: CjkTypographyDocumentState,
): CjkTypographyConfirmResult {
  if (!ports) {
    return { kind: "notice", notice: "editor-unavailable" };
  }
  if (!isCjkTypographyPlanFresh(plan, current)) {
    return { kind: "notice", notice: "stale" };
  }
  const result = ports.applyCjkTypographyPlan(plan);
  switch (result.status) {
    case "applied":
      return { kind: "applied", appliedCount: result.appliedCount };
    case "stale":
      return { kind: "notice", notice: "stale" };
    case "rejected":
    case "destroyed":
      return { kind: "notice", notice: "editor-unavailable" };
    case "composing":
      return { kind: "notice", notice: "composing" };
  }
}
