/**
 * @file enter-plan.ts
 * @description Enter / 段边界命令的「单事务编辑计划」共享类型与组合工具。
 *
 * `enter-semantics.ts`（分段语义）、`quote-exit.ts`（引用退出）与 `paragraph-join.ts`
 * （段边界合并）共用同一份计划形状：调用方一次 dispatch 完成全部改动与选区，
 * 因此一次撤销即可整体回退。
 */

import { EditorSelection, type ChangeSpec, type EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import type { ContainerLayer } from "./block-prefix.ts";
import type { HardBreakMark } from "./hard-break.ts";
import type { PendingSeparatorSource } from "./separator-pending.ts";

/** 光标所在行的结构上下文（容器层、叶子块、真正内容起始列）。 */
export interface EnterContext {
  readonly pos: number;
  readonly line: ReturnType<EditorState["doc"]["lineAt"]>;
  readonly layers: readonly ContainerLayer[];
  readonly leaf: SyntaxNode | null;
  readonly contentStart: number;
}

/** 一次结构命令的编辑计划，由调用方在同一事务里派发。 */
export interface BlockEnterPlan {
  readonly changes: ChangeSpec | readonly ChangeSpec[];
  readonly selection: EditorSelection;
  readonly userEvent: string;
  /** 本次命令写入的硬换行标记（反斜杠就插在 `mark.position`）。 */
  readonly hardBreaks?: readonly HardBreakMark[];
  /**
   * Enter 之后仍需保持「段落分隔」语义的既有分隔行（坐标是 **Enter 前**的行首偏移）。
   *
   * 在已有两段之间新建空段时，解析器会把新段前后的两条结构分隔当成同一段间隙、
   * 只看得到最前面一条；把原分隔行的来源记下来，键入首字前后行框才能保持稳定。
   * 由 `dispatchBlockEnterPlan` 用本条事务的 `ChangeSet` 映射到 Enter 之后的行首。
   */
  readonly pendingSeparators?: readonly PendingSeparatorSource[];
}

/** 单点插入计划。 */
export function simplePlan(
  insertAt: number,
  insert: string,
  hardBreaks?: readonly HardBreakMark[],
): BlockEnterPlan {
  return {
    changes: { from: insertAt, insert },
    selection: EditorSelection.single(insertAt + insert.length),
    userEvent: "input.insertLine",
    ...(hardBreaks ? { hardBreaks } : {}),
  };
}

/**
 * 在计划里追加若干「单字符删除」（都在所有插入点之前），并同步平移光标。
 *
 * 用于回收段落边界上已失效的硬换行反斜杠：不新增事务、不拆成两次撤销。
 */
export function withExtraDeletions(
  state: EditorState,
  plan: BlockEnterPlan,
  positions: readonly number[],
): BlockEnterPlan {
  const extra = positions
    .filter((position) => position >= 0 && position < state.doc.length)
    .toSorted((left, right) => left - right)
    .map((position) => ({ from: position, to: position + 1 }));
  if (extra.length === 0) {
    return plan;
  }
  const normalized = Array.isArray(plan.changes) ? plan.changes : [plan.changes as ChangeSpec];
  const changes = [...extra, ...normalized].toSorted((left, right) => left.from - right.from);
  const shift = extra.length;
  return {
    changes,
    selection: EditorSelection.create(
      plan.selection.ranges.map((range) =>
        EditorSelection.range(range.anchor - shift, range.head - shift, range.goalColumn),
      ),
      plan.selection.mainIndex,
    ),
    userEvent: plan.userEvent,
  };
}
