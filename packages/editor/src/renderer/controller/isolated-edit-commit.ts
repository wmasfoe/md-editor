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
import type { ChangeSpec, EditorSelection, StateEffect } from "@codemirror/state";
import { Transaction } from "@codemirror/state";
import type { RendererViewAdapter } from "../types.ts";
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
}

/** 以「单事务 + 独立历史 + 受保护区授权」落地一次已确认的编辑。 */
export function commitIsolatedViewEdit(view: RendererViewAdapter, spec: IsolatedEditSpec): void {
  view.dispatch({
    changes: spec.changes,
    ...(spec.selection === undefined ? {} : { selection: spec.selection }),
    ...(spec.effects === undefined ? {} : { effects: spec.effects }),
    userEvent: spec.userEvent,
    annotations: [
      Transaction.addToHistory.of(true),
      isolateHistory.of("full"),
      authorizeWysiwygProtectedChange.of(true),
    ],
  });
}
