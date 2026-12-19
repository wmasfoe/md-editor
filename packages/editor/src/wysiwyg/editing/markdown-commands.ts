import { deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { removeIndent } from "./paragraph-indent.ts";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, Prec, type EditorState, type StateCommand } from "@codemirror/state";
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
import {
  deleteProseParagraphSeparatorBackward,
  deleteProseParagraphSeparatorForward,
  insertProseParagraphBreak,
} from "./paragraph-commands.ts";

export { toggleTaskMarkerAt } from "./task-toggle.ts";

const continueMarkdownMarkupAuthorized = authorizeWysiwygStructuredCommand(
  insertNewlineContinueMarkup,
);
const deleteMarkdownMarkupBackwardAuthorized =
  authorizeWysiwygStructuredCommand(deleteMarkupBackward);

export const continueMarkdownMarkup: StateCommand = guarded(continueMarkdownMarkupAuthorized);
export const toggleSelectedTasks: StateCommand = guarded(toggleSelectedTasksBase);

/** 正文段落 Enter 分段（守卫：源码模式 / 特殊块 / 组合输入 / 手打硬换行自行让路）。 */
const continueProseParagraph = viewCommand(guarded(insertProseParagraphBreak));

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
          // 列表项行末场景始终用确定性 fallback:官方 insertNewlineContinueMarkup
          // 在投影模式下行为不稳定(有时抛语法树上下文异常,有时在非行末位置
          // 插入导致文本拆词),fallback 从 range-index 记录生成续行,插入点固定
          // 行末,跨平台一致。
          if (isListContinuationCandidate(view)) {
            return insertListContinuationFallback(view);
          }
          if (isBlockquoteCandidate(view)) {
            return handleBlockquoteEnter(view);
          }
          // 正文段落：空行分段（两次换行），与 main 单次换行呈 1.8 倍基线距离。
          if (continueProseParagraph(view)) {
            return true;
          }
          let tableResult = false;
          let markupResult = false;
          try {
            tableResult = enterSelectedTableCell(view);
            markupResult = viewCommand(continueMarkdownMarkup)(view);
          } catch {
            // 官方命令在投影模式下偶发抛异常(语法树上下文栈空);
            // 非列表场景下静默放行默认换行
          }
          return tableResult || markupResult;
        },
      },
      { key: "Backspace", run: viewCommand(deleteMarkdownMarkupBackward) },
      { key: "Delete", run: viewCommand(deleteMarkdownContentForward) },
      { key: "ArrowLeft", run: viewCommand(selectMarkdownAtomBackward) },
      { key: "ArrowRight", run: viewCommand(selectMarkdownAtomForward) },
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
  (target) =>
    deleteSelectedAtomBackward(target) ||
    deleteProseParagraphSeparatorBackward(target) ||
    deleteListMarkupBackward(target),
);
export const deleteMarkdownAtomForward: StateCommand = guarded(deleteSelectedAtomForward);
/** Delete 键统一入口：整原子向前删除优先，其次正文段尾分隔合并。 */
export const deleteMarkdownContentForward: StateCommand = guarded(
  (target) => deleteSelectedAtomForward(target) || deleteProseParagraphSeparatorForward(target),
);
export const selectMarkdownAtomBackward: StateCommand = guarded(selectAtomBackward);
export const selectMarkdownAtomForward: StateCommand = guarded(selectAtomForward);
export const moveMarkdownAtomUp: Command = (view) => moveAtomVertically(view, "backward");
export const moveMarkdownAtomDown: Command = (view) => moveAtomVertically(view, "forward");
export const clearMarkdownAtomSelection: StateCommand = guarded(clearSelectedAtoms);
export const indentMarkdownList: StateCommand = guarded(indentListItems);
export const outdentMarkdownList: StateCommand = guarded(outdentListItems);

/**
 * 判断光标是否处于"列表项行末 Enter 续行"场景:
 * 光标为空选区、位于列表项行、且在该行行尾(或行末 1 字符内,容忍投影
 * 模式的选区映射差异)。
 */
function isListContinuationCandidate(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main;
  if (!empty) {
    return false;
  }
  const line = view.state.doc.lineAt(head);
  // 行末 1 字符容差覆盖投影模式映射差异(macOS 上光标可能停在文本末字符)
  if (head < line.to - 1 && !/^\s*$/.test(view.state.sliceDoc(head, line.to))) {
    return false;
  }
  return selectedListTargetOnLine(view.state, line.from, line.to) !== null;
}

/**
 * 判断光标是否处于引用行末 Enter 场景
 */
function isBlockquoteCandidate(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main;
  if (!empty) {
    return false;
  }
  const line = view.state.doc.lineAt(head);
  if (head < line.to - 1 && !/^\s*$/.test(view.state.sliceDoc(head, line.to))) {
    return false;
  }
  return /^\s*>\s*/.test(line.text);
}

/**
 * 引用行 Enter 处理：
 * - 空引用行（仅有 > 前缀，无正文）：清除引用标记，退出引用块回到普通空行；
 * - 非空引用行行末：自动续行（插入 \n> ）。
 */
function handleBlockquoteEnter(view: EditorView): boolean {
  const { state, dispatch } = view;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const match = /^(\s*> ?)(.*)$/.exec(line.text);
  if (!match) {
    return false;
  }
  const prefix = match[1];
  const content = match[2].trim();

  // 空引用行：清除引用前缀，退出引用块
  if (content.length === 0) {
    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: EditorSelection.cursor(line.from),
        annotations: authorizeWysiwygProtectedChange.of(true),
        userEvent: "delete.dedent",
      }),
    );
    return true;
  }

  // 非空引用行行末：自动续行
  const insert = `\n${prefix}`;
  const insertAt = line.to;
  dispatch(
    state.update({
      changes: { from: insertAt, insert },
      selection: EditorSelection.cursor(insertAt + insert.length),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input.insertLine",
    }),
  );
  return true;
}

/**
 * 列表项行末 Enter 的兜底续行:官方 insertNewlineContinueMarkup 在
 * wysiwyg 投影模式下偶发判定失败(语法树/语言状态时序差异,macOS
 * headless 上稳定复现),此时手动插入同缩进同 marker 的新列表项,
 * 保证列表编辑语义跨平台一致。
 *
 * 若当前列表项内容为空（连续两次 Enter），则清除该行列表 marker（或缩进降级），
 * 退出列表回到普通段落，避免列表死锁。
 */
export function insertListContinuationFallback(view: EditorView): boolean {
  const { state, dispatch } = view;
  const { head, empty } = state.selection.main;
  if (!empty) {
    return false;
  }
  const line = state.doc.lineAt(head);
  // 光标必须在该行行尾(或行末 1 字符内):列表中间 Enter 交给默认换行。
  // 行末 1 字符容差覆盖投影模式的选区映射差异(macOS 上光标可能停在
  // 文本末字符而非精确行尾)。
  if (head < line.to - 1 && !/^\s*$/.test(state.sliceDoc(head, line.to))) {
    return false;
  }
  const target = selectedListTargetOnLine(state, line.from, line.to);
  if (!target) {
    return false;
  }
  const { record, marker, lineFrom } = target;

  const taskRecord = state
    .field(markdownRangeIndexField)
    .overlapping(line.from, line.to)
    .find((item) => item.kind === "task" && item.fullRange.from >= lineFrom);
  const taskMarker = taskRecord?.markerRanges[0];

  // 检查列表项是否有正文内容
  const contentStart = taskMarker ? taskMarker.to : marker.to;
  const itemContent = state.sliceDoc(contentStart, line.to).trim();

  // 空列表项回车（两次回车退出列表）：
  // 若有缩进则缩进降级，若为顶层列表项则清除 marker 回到普通段落
  if (itemContent.length === 0) {
    const indentRemoval = removableListIndent(state, target);
    if (indentRemoval) {
      dispatch(
        state.update({
          changes: { from: indentRemoval.from, to: indentRemoval.to, insert: "" },
          annotations: authorizeWysiwygProtectedChange.of(true),
          userEvent: "delete.dedent",
        }),
      );
      return true;
    }
    // 无缩进可降：清除整行列表 marker 与前缀，退出列表
    dispatch(
      state.update({
        changes: { from: lineFrom, to: line.to, insert: "" },
        selection: EditorSelection.cursor(lineFrom),
        annotations: authorizeWysiwygProtectedChange.of(true),
        userEvent: "delete.dedent",
      }),
    );
    return true;
  }

  const indentation = state.sliceDoc(lineFrom, marker.from);
  let markerText = state.sliceDoc(marker.from, marker.to);
  // marker 后的分隔空白(如 "- " 的空格;ListMark 范围不含分隔符)
  const afterMarker = state.sliceDoc(marker.to, line.to);
  const separator = /^[ \t]*/.exec(afterMarker)?.[0] ?? "";
  markerText += separator;
  if (record.kind === "list-item-ordered") {
    // 有序列表:序号递增(只替换数字部分,保留 marker 后的空格)
    markerText = markerText.replace(
      /^(\d+)([.)])/,
      (_match, number: string, suffix: string) => `${Number(number) + 1}${suffix}`,
    );
  }
  // 任务项:续行补 checkbox,保持任务列表语义
  if (taskMarker) {
    // 新任务行默认未勾选(不沿用原行的勾选状态)
    const taskText = state.sliceDoc(taskMarker.from, taskMarker.to);
    markerText += taskText.replace(/\[[ xX]\]/, "[ ]");
    // checkbox 后的分隔空格
    const afterTask = state.sliceDoc(taskMarker.to, line.to);
    markerText += /^[ \t]*/.exec(afterTask)?.[0] ?? "";
  }
  // 插入位置固定为行末(不受 head 偏差影响:光标可能停在文本末字符上,
  // 但续行必须从行末换行,否则会把末字符拆到新行)
  const insertAt = line.to;
  const insert = `\n${indentation}${markerText}`;
  dispatch(
    state.update({
      changes: { from: insertAt, insert },
      selection: EditorSelection.cursor(insertAt + insert.length),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: "input.insertLine",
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
