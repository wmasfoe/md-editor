import { deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { removeIndent } from "./paragraph-indent.ts";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  Transaction,
  type EditorState,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import { keymap, type Command, type EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import {
  authorizeWysiwygProtectedChange,
  authorizeWysiwygStructuredCommand,
} from "../state/change-authorization.ts";
import {
  clearSelectedAtoms,
  deleteSelectedAtomBackward,
  deleteSelectedAtomForward,
  moveAtomVertically,
  selectAtomBackward,
  selectAtomForward,
} from "../blocks/atom-selection.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";
import { toggleSelectedTasks as toggleSelectedTasksBase } from "./task-toggle.ts";
import { enterSelectedTableCell } from "../widgets/table/index.ts";
import { blockEnterPlan, dispatchBlockEnterPlan } from "./enter-semantics.ts";
import {
  canonicalizeHardBreakStep,
  hardBreakDeletionRange,
  hardBreakFeaturesActive,
} from "./hard-break.ts";
import { paragraphJoinPlan } from "./paragraph-join.ts";

export { toggleTaskMarkerAt } from "./task-toggle.ts";

const continueMarkdownMarkupAuthorized = authorizeWysiwygStructuredCommand(
  insertNewlineContinueMarkup,
);
const deleteMarkdownMarkupBackwardAuthorized =
  authorizeWysiwygStructuredCommand(deleteMarkupBackward);

export const continueMarkdownMarkup: StateCommand = guarded(continueMarkdownMarkupAuthorized);
export const toggleSelectedTasks: StateCommand = guarded(toggleSelectedTasksBase);

/**
 * 结构尾动作（D2 全序第 5 步的 CM6 腿）：表格跳格 → 列表层级缩进。
 * 原为结构化 keymap 的内联 Tab lambda；收敛到统一 Tab arbiter 后由其按序调用。
 */
export function structuredTab(view: EditorView): boolean {
  return enterSelectedTableCell(view) || viewCommand(indentMarkdownList)(view);
}

export function createMarkdownStructuredCommandExtensions() {
  return Prec.highest(
    keymap.of([
      {
        key: "Enter",
        run: (view) => {
          // IME 组词中的 Enter 属于输入法（选词 / 上屏），结构命令一律让位。
          if (view.composing || !canRunStructuredCommand(view.state)) {
            return false;
          }
          // 整表原子选中：先把焦点送进单元格，再由 widget 处理单元格内的 Enter。
          if (enterSelectedTableCell(view)) {
            return true;
          }
          // 多选区保留上游命令的原子续行语义（Enter 分段只针对单光标）。
          if (view.state.selection.ranges.length > 1) {
            let markupResult = false;
            try {
              markupResult = viewCommand(continueMarkdownMarkup)(view);
            } catch {
              // 官方命令在投影模式下偶发抛异常（语法树上下文栈空），放行默认换行。
            }
            return markupResult;
          }
          return runBlockEnter(view, "paragraph");
        },
      },
      {
        key: "Shift-Enter",
        run: (view) => {
          if (view.composing || !canRunStructuredCommand(view.state)) {
            return false;
          }
          if (enterSelectedTableCell(view)) {
            return true;
          }
          // 多光标：交回原生 insertNewlineAndIndent，所有选区各自插入，绝不被主光标吞掉。
          if (view.state.selection.ranges.length > 1) {
            return false;
          }
          return runBlockEnter(view, "soft");
        },
      },
      {
        key: "Backspace",
        run: (view) =>
          deleteAcrossBlockBoundary(view, "backward") ||
          viewCommand(deleteMarkdownMarkupBackward)(view),
      },
      {
        key: "Delete",
        run: (view) =>
          deleteAcrossBlockBoundary(view, "forward") ||
          viewCommand(deleteMarkdownAtomForward)(view),
      },
      {
        key: "ArrowLeft",
        run: (view) =>
          moveAcrossHardBreak(view, "backward") || viewCommand(selectMarkdownAtomBackward)(view),
      },
      {
        key: "ArrowRight",
        run: (view) =>
          moveAcrossHardBreak(view, "forward") || viewCommand(selectMarkdownAtomForward)(view),
      },
      { key: "ArrowUp", run: moveMarkdownAtomUp },
      { key: "ArrowDown", run: moveMarkdownAtomDown },
      { key: "Escape", run: viewCommand(clearMarkdownAtomSelection) },
      // D-MB：Tab 已收敛到统一 Tab arbiter（tab-arbiter-command.ts）——
      // 「表格跳格 / 列表层级」作为结构尾动作由纯决策函数按 D2 全序调度。
      {
        key: "Shift-Tab",
        run: (view) =>
          enterSelectedTableCell(view) ||
          viewCommand(outdentMarkdownList)(view) ||
          // 兜底：普通段落的行级反缩进（列表/表格已在前两步消费；自己消费按键以免焦点离开编辑器）
          removeIndent(view),
      },
      { key: "Space", run: viewCommand(toggleSelectedTasks) },
    ]),
  );
}

function guarded(command: StateCommand): StateCommand {
  return (target) => (canRunStructuredCommand(target.state) ? command(target) : false);
}

function viewCommand(command: StateCommand): Command {
  return (view) => {
    if (view.composing) {
      return false;
    }
    return command({
      state: view.state,
      dispatch: (transaction) => view.dispatch(transaction),
    });
  };
}

function canRunStructuredCommand(state: EditorState): boolean {
  const projection = state.field(wysiwygProjectionField, false);
  return !projection || projection.compositionGuardRanges.length === 0;
}

interface ListLineTarget {
  readonly record: MarkdownRangeRecord;
  readonly marker: SourceRange;
  readonly lineFrom: number;
}

const indentListItems: StateCommand = ({ state, dispatch }) => {
  const targets = selectedListTargets(state);
  if (!targets) {
    return false;
  }
  const unit = state.facet(indentUnit);
  dispatch(
    state.update({
      changes: sortByPositionDescending(
        targets.map((target) => ({ from: target.marker.from, insert: unit })),
        (change) => change.from,
      ),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input.indent",
    }),
  );
  return true;
};

const outdentListItems: StateCommand = ({ state, dispatch }) => {
  const targets = selectedListTargets(state);
  if (!targets) {
    return false;
  }
  const removals = targets.map((target) => removableListIndent(state, target));
  if (removals.some((range) => range === null)) {
    return false;
  }
  dispatch(
    state.update({
      changes: sortByPositionDescending(
        removals.map((range) => ({ from: range!.from, to: range!.to })),
        (change) => change.from,
      ),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "delete.dedent",
    }),
  );
  return true;
};

const deleteListMarkupBackward: StateCommand = (target) => {
  const { state, dispatch } = target;
  const listTargets = state.selection.ranges.map((range) =>
    range.empty ? listTargetAtVisibleContentStart(state, range.from) : null,
  );
  if (listTargets.every((item) => item !== null)) {
    const removals = listTargets.map((item) => removableListIndent(state, item!));
    if (removals.every((range) => range !== null)) {
      dispatch(
        state.update({
          changes: sortByPositionDescending(
            removals.map((range) => ({ from: range!.from, to: range!.to })),
            (change) => change.from,
          ),
          annotations: authorizeWysiwygProtectedChange.of(true),
          userEvent: "delete.dedent",
        }),
      );
      return true;
    }
    if (removals.some((range) => range !== null)) {
      return false;
    }
  }
  return deleteMarkdownMarkupBackwardAuthorized(target);
};

export const deleteMarkdownMarkupBackward: StateCommand = guarded(
  (target) => deleteSelectedAtomBackward(target) || deleteListMarkupBackward(target),
);
export const deleteMarkdownAtomForward: StateCommand = guarded(deleteSelectedAtomForward);
export const selectMarkdownAtomBackward: StateCommand = guarded(selectAtomBackward);
export const selectMarkdownAtomForward: StateCommand = guarded(selectAtomForward);
export const moveMarkdownAtomUp: Command = (view) => moveAtomVertically(view, "backward");
export const moveMarkdownAtomDown: Command = (view) => moveAtomVertically(view, "forward");
export const clearMarkdownAtomSelection: StateCommand = guarded(clearSelectedAtoms);
export const indentMarkdownList: StateCommand = guarded(indentListItems);
export const outdentMarkdownList: StateCommand = guarded(outdentListItems);

function runBlockEnter(view: EditorView, mode: "paragraph" | "soft"): boolean {
  const range = view.state.selection.main;
  const plan = blockEnterPlan(view.state, range, mode);
  if (!plan) {
    return false;
  }
  dispatchBlockEnterPlan(view.state, (transaction) => view.dispatch(transaction), plan);
  return true;
}

/**
 * 左右键跳过隐藏的硬换行反斜杠：行尾（反斜杠之前）↔ 下一行行首。
 *
 * 多光标逐个处理：能跳的按规则跳，其余用原生 `moveByChar` 的目标，保证一次按键所有
 * 光标都动。
 */
function moveAcrossHardBreak(view: EditorView, direction: "backward" | "forward"): boolean {
  if (view.composing || !hardBreakFeaturesActive(view.state)) {
    return false;
  }
  const { state } = view;
  const ranges = state.selection.ranges;
  if (ranges.some((range) => !range.empty)) {
    return false;
  }
  const selection: SelectionRange[] = [];
  let touched = false;
  for (const range of ranges) {
    const native = view.moveByChar(range, direction === "forward");
    const target = canonicalizeHardBreakStep(state, native.head, direction);
    touched ||= target !== native.head;
    selection.push(
      EditorSelection.cursor(
        target,
        direction === "backward" ? -1 : 1,
        undefined,
        range.goalColumn,
      ),
    );
  }
  // 没有命中硬换行时完全交回原生键位（包括文末虚拟行 / 原子选中态等既有命令）。
  if (!touched) {
    return false;
  }
  view.dispatch(
    state.update({
      selection: EditorSelection.create(selection, state.selection.mainIndex),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
      scrollIntoView: true,
    }),
  );
  return true;
}

/**
 * 块边界上的退格 / 删除：先看硬换行（标记不可见），再看结构分隔行（不可停靠）。
 *
 * 两者都是「一次操作一个事务」：`\` + 换行、或分隔行 + 两侧换行整段删除，不出现
 * 「先删空行、再删字符」的中间态。多光标交回既有命令（只定义单光标语义）。
 */
function deleteAcrossBlockBoundary(view: EditorView, direction: "backward" | "forward"): boolean {
  if (view.composing || view.state.selection.ranges.length > 1) {
    return false;
  }
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) {
    return false;
  }
  const hardBreak = hardBreakFeaturesActive(state)
    ? hardBreakDeletionRange(state, range.head, direction)
    : null;
  if (hardBreak) {
    view.dispatch(
      state.update({
        changes: { from: hardBreak.from, to: hardBreak.to },
        selection: EditorSelection.cursor(hardBreak.from),
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: direction === "backward" ? "delete.backward" : "delete.forward",
        scrollIntoView: true,
      }),
    );
    return true;
  }
  const join = paragraphJoinPlan(state, range, direction);
  if (!join) {
    return false;
  }
  view.dispatch(
    state.update({
      changes: join.changes,
      selection: join.selection,
      // 合并会跨过引用 / 列表记录边界，与其余结构命令一样显式授权。
      annotations: [authorizeWysiwygProtectedChange.of(true)],
      userEvent: join.userEvent,
      scrollIntoView: true,
    }),
  );
  return true;
}

function selectedListTargets(state: EditorState): readonly ListLineTarget[] | null {
  const targets = new Map<number, ListLineTarget>();
  for (const range of state.selection.ranges) {
    const end =
      range.to > range.from && state.doc.lineAt(range.to).from === range.to
        ? range.to - 1
        : range.to;
    for (
      let line = state.doc.lineAt(range.from);
      line.from <= end;
      line = state.doc.line(line.number + 1)
    ) {
      const target = selectedListTargetOnLine(state, line.from, line.to);
      if (!target) {
        return null;
      }
      targets.set(target.marker.from, target);
      if (line.to >= end || line.number === state.doc.lines) {
        break;
      }
    }
  }
  return sortByPositionDescending([...targets.values()], (target) => target.marker.from);
}

function listTargetAtVisibleContentStart(
  state: EditorState,
  position: number,
): ListLineTarget | null {
  const line = state.doc.lineAt(position);
  const target = selectedListTargetOnLine(state, line.from, line.to);
  if (!target) {
    return null;
  }
  const taskMarker = state
    .field(markdownRangeIndexField)
    .overlapping(line.from, line.to)
    .filter((record) => record.kind === "task")
    .flatMap((record) => record.markerRanges)
    .find(
      (marker) =>
        marker.from >= target.marker.to && state.doc.lineAt(marker.from).from === line.from,
    );
  const markerEnd = taskMarker?.to ?? target.marker.to;
  return skipHorizontalSpace(state, markerEnd, line.to) === position ? target : null;
}

function selectedListTargetOnLine(
  state: EditorState,
  lineFrom: number,
  lineTo: number,
): ListLineTarget | null {
  const records = sortByPositionDescending(
    state
      .field(markdownRangeIndexField)
      .overlapping(lineFrom, lineTo)
      .filter(
        (record) =>
          (record.kind === "list-item-unordered" || record.kind === "list-item-ordered") &&
          record.markerRanges.some((marker) => state.doc.lineAt(marker.from).from === lineFrom),
      ),
    (record) => record.fullRange.from,
  );
  const record = records[0];
  const marker = record?.markerRanges.find(
    (candidate) => state.doc.lineAt(candidate.from).from === lineFrom,
  );
  return record && marker ? { record, marker, lineFrom } : null;
}

function removableListIndent(state: EditorState, target: ListLineTarget): SourceRange | null {
  const prefix = state.sliceDoc(target.lineFrom, target.marker.from);
  const trailingWhitespace = /[\t ]*$/u.exec(prefix)?.[0] ?? "";
  const structuralPrefix = prefix.slice(0, prefix.length - trailingWhitespace.length);
  const preservedSeparator =
    structuralPrefix.includes(">") && trailingWhitespace.length > 0 ? 1 : 0;
  const removableLength = trailingWhitespace.length - preservedSeparator;
  if (removableLength <= 0) {
    return null;
  }
  const unitLength = Math.max(1, state.facet(indentUnit).length);
  const to = target.marker.from;
  return { from: to - Math.min(unitLength, removableLength), to };
}

function skipHorizontalSpace(state: EditorState, from: number, to: number): number {
  let position = from;
  while (position < to && /[\t ]/u.test(state.sliceDoc(position, position + 1))) {
    position += 1;
  }
  return position;
}

function sortByPositionDescending<T>(values: readonly T[], position: (value: T) => number): T[] {
  const sorted: T[] = [];
  for (const value of values) {
    let index = 0;
    while (index < sorted.length && position(sorted[index]) >= position(value)) {
      index += 1;
    }
    sorted.splice(index, 0, value);
  }
  return sorted;
}
