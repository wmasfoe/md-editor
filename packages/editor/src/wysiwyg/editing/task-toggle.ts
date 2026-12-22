import {
  type EditorState,
  type Extension,
  StateField,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";

export interface TaskMarkerTarget extends SourceRange {
  readonly recordId: string;
}

export const toggleSelectedTasks: StateCommand = ({ state, dispatch }) => {
  if (state.field(editorModeField) !== "wysiwyg") {
    return false;
  }
  const targets = state.selection.ranges.map((range) =>
    range.empty ? null : findExactTaskMarker(state, range.from, range.to),
  );
  if (targets.some((target) => target === null)) {
    return false;
  }
  const changes = targets.map((target) => ({
    from: target!.from,
    to: target!.to,
    insert: taskToggleText(state.sliceDoc(target!.from, target!.to)),
  }));
  dispatch(
    state.update({
      changes,
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input.task-toggle",
    }),
  );
  return true;
};

export function toggleTaskMarkerAt(view: EditorView, target: TaskMarkerTarget): boolean {
  const { state } = view;
  if (
    view.composing ||
    state.field(editorModeField) !== "wysiwyg" ||
    findExactTaskMarker(state, target.from, target.to)?.recordId !== target.recordId
  ) {
    return false;
  }
  view.dispatch({
    changes: {
      from: target.from,
      to: target.to,
      insert: taskToggleText(state.sliceDoc(target.from, target.to)),
    },
    annotations: authorizeWysiwygProtectedChange.of(true),
    userEvent: "input.task-toggle",
  });
  // 指针路径的 pointerdown 被 preventDefault 抑制了原生 mousedown 聚焦；
  // 显式 focus（CM6 内部使用 focusPreventScroll）让编辑器获得焦点但不滚动/不改选区。
  view.focus();
  return true;
}

function isTaskToggleTokenPair(previous: string, next: string): boolean {
  if (previous === "[ ]") {
    return next === "[x]" || next === "[X]";
  }
  if (previous === "[x]" || previous === "[X]") {
    return next === "[ ]";
  }
  return false;
}

/**
 * 是否为「精确 task marker 切换」的历史撤销/重做事务。
 *
 * 只看 startState 的 range-index 与 changes/userEvent，不读取 `transaction.state`，
 * 避免在字段/扩展器计算状态时产生递归或额外一次状态构建。
 */
export function isTaskToggleHistoryTransaction(transaction: Transaction): boolean {
  if (!transaction.docChanged) {
    return false;
  }
  if (!transaction.isUserEvent("undo") && !transaction.isUserEvent("redo")) {
    return false;
  }
  const index = transaction.startState.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  let hasChange = false;
  let allTaskToggles = true;
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (!allTaskToggles) {
      return;
    }
    hasChange = true;
    const previous = transaction.startState.sliceDoc(fromA, toA);
    const next = inserted.toString();
    if (!isTaskToggleTokenPair(previous, next)) {
      allTaskToggles = false;
      return;
    }
    const matchedTaskMarker = index
      .overlapping(fromA, toA)
      .some(
        (record) =>
          record.kind === "task" &&
          record.markerRanges.some((marker) => marker.from === fromA && marker.to === toA),
      );
    if (!matchedTaskMarker) {
      allTaskToggles = false;
    }
  });
  return hasChange && allTaskToggles;
}

/**
 * 任务勾选历史事务的视口稳定守卫。
 *
 * `history()` 生成 undo/redo 事务时固定带 `filter: false` + `scrollIntoView: true`，
 * 常规 transactionFilter 看不到它；若在命令层用 startState 重建事务，又会让同一历史
 * 事务的 EditorState 计算两次。这里复用原事务：StateField 只在状态构建时标记该事务
 * 是否为精确 task marker 历史切换，真正滚动阶段由公开的 `EditorView.scrollHandler`
 * 一次性消费该标记并跳过默认滚动，不读取/改写任何私有字段。
 */
export const taskToggleHistoryScrollField = StateField.define<boolean>({
  create: () => false,
  update(_previous, transaction) {
    return isTaskToggleHistoryTransaction(transaction);
  },
});

// 同一 EditorState 只消费一次抑制，确保随后复用该状态触发的正常滚动不会被吞掉。
const consumedTaskToggleScrollStates = new WeakSet<EditorState>();

export const taskToggleHistoryScrollGuard: Extension = [
  taskToggleHistoryScrollField,
  EditorView.scrollHandler.of((view) => {
    if (
      !view.state.field(taskToggleHistoryScrollField, false) ||
      consumedTaskToggleScrollStates.has(view.state)
    ) {
      return false;
    }
    consumedTaskToggleScrollStates.add(view.state);
    return true;
  }),
];

function findExactTaskMarker(
  state: EditorView["state"],
  from: number,
  to: number,
): TaskMarkerTarget | null {
  for (const record of state.field(markdownRangeIndexField).overlapping(from, to)) {
    if (record.kind !== "task") {
      continue;
    }
    const marker = record.markerRanges.find(
      (candidate) => candidate.from === from && candidate.to === to,
    );
    if (marker) {
      return { recordId: record.id, from: marker.from, to: marker.to };
    }
  }
  return null;
}

function taskToggleText(marker: string): string {
  return marker === "[ ]" ? "[x]" : "[ ]";
}
