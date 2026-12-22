import {
  type Annotation,
  type EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";

export interface TaskMarkerTarget extends SourceRange {
  readonly recordId: string;
}

type AnnotatedTransaction = Transaction & {
  readonly annotations?: readonly Annotation<unknown>[];
};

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

function isTaskToggleHistoryTransaction(transaction: Transaction): boolean {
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
 * 任务勾选撤销/重做时避免视口被 `scrollIntoView: true` 拉回旧光标位置。
 *
 * @codemirror/commands 生成的历史事务显式带 `filter: false` + `scrollIntoView: true`，
 * 常规 transactionFilter 不会运行；调用方在拿到历史事务后经本函数重建一个同内容但
 * 不滚动的事务。仅当全部文档变更都是精确 task marker 切换时才处理，普通编辑的
 * 撤销/重做保持既有滚动行为；原事务的全部注解（含历史恢复所需内部注解）原样保留。
 */
export function preserveTaskToggleViewport(
  state: EditorState,
  transaction: Transaction,
): Transaction {
  if (!isTaskToggleHistoryTransaction(transaction)) {
    return transaction;
  }
  const annotations = (transaction as AnnotatedTransaction).annotations ?? [];
  return state.update({
    changes: transaction.changes,
    ...(transaction.selection ? { selection: transaction.selection } : {}),
    effects: transaction.effects,
    annotations,
    filter: false,
    scrollIntoView: false,
  });
}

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
