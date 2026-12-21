import { isolateHistory } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { removeIndent } from "./paragraph-indent.ts";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  type ChangeSpec,
  type EditorState,
  type Line,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import { keymap, type Command, type EditorView } from "@codemirror/view";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { continuationPrefixAt } from "../../markdown/line-break-container-prefix.ts";
import { editorModeField } from "../../mode.ts";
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
import { deleteProjectedBlockMarkerBackward } from "./block-marker-backspace.ts";
import { toggleSelectedTasks as toggleSelectedTasksBase } from "./task-toggle.ts";
import { enterSelectedTableCell } from "../widgets/table/index.ts";
import {
  deleteProseParagraphSeparatorBackward,
  deleteProseParagraphSeparatorForward,
  insertProseParagraphBreak,
  restoreProseSplitBackward,
} from "./paragraph-commands.ts";
import {
  containerContinuationMarkerField,
  innermostListContinuationOwner,
  LIST_CONTINUATION_RECORD_KINDS,
  listSiblingItemPrefix,
  nextListContinuationMarker,
  planContainerExit,
  recordsOnLine,
  restoreContainerExitBackward,
  setContainerContinuationMarkerEffect,
  setContainerExitRestoreEffect,
} from "./container-exit.ts";
import * as typedMarker from "./hard-break-typed-marker.ts";
import { setContainerExitParagraphContextEffect } from "./prose-split.ts";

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
          // 源码模式放行原生 Enter（默认键位仅插入换行，不补容器续行前缀）。
          if (view.state.field(editorModeField, false) === "source") {
            return false;
          }
          // 列表项行末场景始终用确定性 fallback:官方 insertNewlineContinueMarkup
          // 在投影模式下行为不稳定(有时抛语法树上下文异常,有时在非行末位置
          // 插入导致文本拆词),fallback 从 range-index 记录生成续行,插入点固定
          // 行末,跨平台一致。
          // 先由续行命令按真实容器链判断（含列表首行内嵌引用、多行续行），
          // 再交给首行列表项兜底；首行纯列表项由续行命令返回 false 后落入兜底。
          if (handleContinuationLineEnter(view)) {
            return true;
          }
          if (isListContinuationCandidate(view)) {
            return insertListContinuationFallback(view);
          }
          if (isBlockquoteCandidate(view)) {
            return handleBlockquoteEnter(view);
          }
          // 正文段落：空行分段（两次换行），与 main 单次换行呈 1.5 倍基线距离。
          if (continueProseParagraph(view)) {
            return true;
          }
          let tableResult = false;
          let markupResult = false;
          const currentLine = view.state.doc.lineAt(view.state.selection.main.head);
          const insideNonContinuationBlock = recordsOnLine(view.state, currentLine).some((record) =>
            NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind),
          );
          try {
            tableResult = enterSelectedTableCell(view);
          } catch {
            // 表格组件在投影模式下偶发异常：静默放行后续路径。
          }
          if (!insideNonContinuationBlock) {
            try {
              markupResult = viewCommand(continueMarkdownMarkup)(view);
            } catch {
              // 官方命令在投影模式下偶发抛异常(语法树上下文栈空);
              // 非列表场景下静默放行默认换行
            }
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

/** Enter 容器续行统一守卫：仅 WYSIWYG、非 IME 组合、无 composition guard。 */
function isWysiwygStructuredEnterContext(view: EditorView): boolean {
  return (
    !view.composing &&
    (view.state.field(editorModeField, false) ?? "wysiwyg") === "wysiwyg" &&
    canRunStructuredCommand(view.state)
  );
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
  const markerResult = deleteProjectedBlockMarkerBackward(
    target,
    deleteMarkdownMarkupBackwardAuthorized,
  );
  if (markerResult !== "pass") {
    return markerResult === "handled";
  }
  return deleteMarkdownMarkupBackwardAuthorized(target);
};

export const deleteMarkdownMarkupBackward: StateCommand = guarded(
  (target) =>
    restoreProseSplitBackward(target) ||
    restoreContainerExitBackward(target) ||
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
 * 判断光标是否处于"列表项行末 Enter 续行"场景：
 * 光标为空选区、位于列表项行、且该行光标之后只剩空白（真正行尾）。
 * 不做「末字符容差」——列表/引用行中按 Enter 必须严格按真实光标拆开，不能把光标
 * 右侧的字符留在左侧。
 */
function isListContinuationCandidate(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { head, empty } = view.state.selection.main;
  if (!empty) {
    return false;
  }
  const line = view.state.doc.lineAt(head);
  if (!/^\s*$/.test(view.state.sliceDoc(head, line.to))) {
    return false;
  }
  return selectedListTargetOnLine(view.state, line.from, line.to) !== null;
}

interface QuoteLinePrefix {
  readonly prefix: string;
  readonly segments: readonly string[];
  readonly depth: number;
  readonly content: string;
}

/** 解析行首连续引用标记（`> `、`> > ` 等），得到完整前缀与嵌套层数。 */
function parseQuoteLinePrefix(text: string): QuoteLinePrefix | null {
  const match = /^((?:[ \t]*> ?)+)/u.exec(text);
  if (!match) {
    return null;
  }
  const prefix = match[1];
  const segments = prefix.match(/[ \t]*> ?/gu) ?? [];
  if (segments.length === 0) {
    return null;
  }
  return { prefix, segments, depth: segments.length, content: text.slice(prefix.length) };
}

/**
 * 判断光标是否处于引用行末 Enter 场景（该行光标之后只剩空白）。
 */
function isBlockquoteCandidate(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state } = view;
  const { head, empty } = state.selection.main;
  if (!empty) {
    return false;
  }
  const line = state.doc.lineAt(head);
  if (!/^\s*$/.test(state.sliceDoc(head, line.to))) {
    return false;
  }
  if (parseQuoteLinePrefix(line.text) === null) {
    return false;
  }
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  return records.some((record) => record.kind === "quote");
}

/** 把当前空容器行退出为正文新段；返回 true 表示已派发事务。 */
function dispatchContainerExit(
  target: { readonly state: EditorState; dispatch: (transaction: Transaction) => void },
  line: Line,
  options: { readonly absorbPrecedingEmptyQuoteLines?: boolean } = {},
): boolean {
  const { state, dispatch } = target;
  const collapseContinuationLine = state.field(containerContinuationMarkerField, false) === true;
  const plan = planContainerExit(state, line, { collapseContinuationLine, ...options });
  if (!plan) {
    // 首行空容器行上方没有可分隔的容器内容：退回清空当前行的原路径。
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
  dispatch(
    state.update({
      changes: plan.specs as ChangeSpec[],
      selection: plan.selection,
      scrollIntoView: true,
      effects: [
        setContainerExitRestoreEffect.of(plan.restore),
        setContainerExitParagraphContextEffect.of(plan.paragraphContext),
      ],
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      userEvent: "delete.dedent",
    }),
  );
  return true;
}

/**
 * 非首行列表/任务/引用续行的确定性 Enter 处理。
 *
 * 续行（lazy continuation 或带缩进的显式续行）的列表 marker 位于更早的物理行，
 * 现有 selectedListTargetOnLine 只认当前行 marker，导致落入官方
 * insertNewlineContinueMarkup 后截断当前行内容。这里按 range-index 实际所属容器
 * 校验当前物理行：
 * - 仅当列表项 marker 位于更早物理行时接管（显式 marker 首行仍走既有续项/退出）；
 * - 非空续行绝不删除正文，始终在真实光标/单行选区处插入换行与标准续行前缀；
 * - 引用每层补 `> `；列表按所属项宽度缩进（task 仅按列表 marker 宽度，不计 checkbox；
 *   嵌套列表累计外层缩进；引用内列表保留完整引用层前缀）。
 *
 * 纯 lazy 引用续行（当前行没有显式 `> ` 前缀）由所属引用层数补全每层 `> `；
 * 首行显式引用与真实空标记行的续项/退出仍交由既有 handleBlockquoteEnter 处理。
 */
const NON_CONTINUATION_BLOCK_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "deferred-table",
  "table",
  "html",
  "mdx-jsx",
]);

function isIndentationOnlyLine(line: Line): boolean {
  return line.text.length > 0 && /^[ \t]+$/u.test(line.text);
}

/** 纯缩进空续行按 Enter：按空列表项退出逻辑清行并离开列表回到正文新段。 */
function handleEmptyListContinuationEnter(view: EditorView, line: Line): boolean {
  if (line.number <= 1) {
    return false;
  }
  const { state } = view;
  const previousLine = state.doc.line(line.number - 1);
  const previousRecords = recordsOnLine(state, previousLine);
  if (previousRecords.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  const hasContainer = previousRecords.some(
    (record) => record.kind === "quote" || LIST_CONTINUATION_RECORD_KINDS.has(record.kind),
  );
  if (!hasContainer) {
    return false;
  }
  return dispatchContainerExit({ state, dispatch: view.dispatch }, line);
}

function dispatchContinuationLineEnter(
  target: { readonly state: EditorState; readonly dispatch: EditorView["dispatch"] },
  range: { readonly from: number; readonly to: number },
  prefix: string,
): boolean {
  const { state, dispatch } = target;
  const insert = `\n${prefix}`;
  dispatch(
    state.update({
      changes: { from: range.from, to: range.to, insert },
      selection: EditorSelection.cursor(range.from + insert.length),
      scrollIntoView: true,
      userEvent: "input.insertLine",
      effects: setContainerContinuationMarkerEffect.of(true),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
    }),
  );
  return true;
}

/** 普通 Enter 在非首行列表/任务/引用续行上的确定性拆行与同级续项（不删除任何正文）。 */
export function handleContinuationLineEnter(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state } = view;
  if (state.selection.ranges.length !== 1) {
    return false;
  }
  const range = state.selection.main;
  const doc = state.doc;
  const line = doc.lineAt(range.from);
  if (doc.lineAt(range.to).number !== line.number) {
    return false;
  }
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  // 仅缩进空白的续行（如 `"  "`）：按空列表项退出逻辑清掉空白行并离开列表。
  if (isIndentationOnlyLine(line)) {
    return handleEmptyListContinuationEnter(view, line);
  }
  // 真实空标记行（引用前缀后无正文，例如退出列表后留下的 `> `）必须走既有
  // 容器退出路径，不能被当作非首行续行补前缀。
  const explicitQuote = parseQuoteLinePrefix(line.text);
  if (explicitQuote && explicitQuote.content.trim().length === 0) {
    return false;
  }
  const quoteRecords = records.filter((record) => record.kind === "quote");
  const owner = innermostListContinuationOwner(state, line, records);
  if (owner) {
    // 列表内嵌引用（含列表首行直接嵌引用）：按完整容器前缀链续写内层引用。
    const hasInnerQuote = quoteRecords.some(
      (record) => record.fullRange.from > owner.record.fullRange.from,
    );
    if (hasInnerQuote) {
      return dispatchContinuationLineEnter(view, range, continuationPrefixAt(state, line.to));
    }
    // 列表首行显式 marker（无内嵌引用）仍交由首行列表项兜底/既有命令处理。
    if (owner.markerLine.from === line.from) {
      return false;
    }
    // 非空续行行末：开启同级新列表项（不把新行写成会被 CommonMark 并回上项的空格缩进）。
    if (range.empty && /^[ \t]*$/u.test(state.sliceDoc(range.to, line.to))) {
      return dispatchContinuationLineEnter(view, range, listSiblingItemPrefix(state, owner));
    }
    // 行中/选区拆行：仍留在当前列表项内补完整容器续行前缀。
    return dispatchContinuationLineEnter(view, range, continuationPrefixAt(state, line.to));
  }
  if (quoteRecords.length === 0) {
    return false;
  }
  // 首行显式引用交给既有 quote handler；仅接管非首行/懒续行引用。
  const isQuoteContinuation = quoteRecords.some(
    (record) => doc.lineAt(record.fullRange.from).from < line.from,
  );
  if (!isQuoteContinuation) {
    return false;
  }
  return dispatchContinuationLineEnter(view, range, continuationPrefixAt(state, line.to));
}

/**
 * 引用行 Enter 处理：
 * - 空引用行（仅有 > 前缀，无正文）：清除引用标记，退出引用块回到普通空行；
 * - 非空引用行行末：自动续行（插入 \n> ）。
 */
export function handleBlockquoteEnter(view: EditorView): boolean {
  if (!isWysiwygStructuredEnterContext(view)) {
    return false;
  }
  const { state, dispatch } = view;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  const records = recordsOnLine(state, line);
  if (records.some((record) => NON_CONTINUATION_BLOCK_RECORD_KINDS.has(record.kind))) {
    return false;
  }
  if (!records.some((record) => record.kind === "quote")) {
    return false;
  }
  const quote = parseQuoteLinePrefix(line.text);
  if (!quote) {
    return false;
  }
  const content = quote.content.trim();

  if (content.length === 0) {
    if (quote.depth >= 2) {
      // 嵌套引用退出一层：仍留在外层引用内。先用空引用行（`>`）隔开内层内容与
      // 外层新段，避免 lazy continuation 把新段吸回内层引用；光标落在外层新段行前缀后。
      const outerSegments = quote.segments.slice(0, -1);
      const outerRaw = outerSegments.join("");
      const nextLinePrefix = outerRaw.endsWith(" ") ? outerRaw : `${outerRaw} `;
      const separatorLine = outerRaw.replace(/[ \t]+$/u, "");
      const replacement = `${separatorLine}\n${nextLinePrefix}`;
      const preserveContinuationMarker =
        state.field(containerContinuationMarkerField, false) === true;
      dispatch(
        state.update({
          changes: { from: line.from, to: line.to, insert: replacement },
          selection: EditorSelection.cursor(line.from + replacement.length),
          ...(preserveContinuationMarker
            ? { effects: setContainerContinuationMarkerEffect.of(true) }
            : {}),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
          userEvent: "input.insertLine",
        }),
      );
      return true;
    }
    // 顶层空引用行：退出引用块到正文新段（保留后文 / 已有空行 / 文末换行），
    // 并吸收紧邻上方的空引用行（嵌套退出一层留下的分隔行）。
    return dispatchContainerExit({ state, dispatch }, line, {
      absorbPrecedingEmptyQuoteLines: true,
    });
  }

  // 非空引用行：按完整引用前缀续行，并严格在真实光标处拆开。
  //
  // 若光标前是**旧文档里本来就有的**奇数个反斜杠（字面内容，不是刚手打），
  // 直接插入 `\n<前缀>` 会让它在 cmark 里变成真正的硬换行、把原字符吞掉。
  // 这里按已验收的口径补一个 ASCII 保护空格：`反斜杠 + 空格 + LF + 前缀`，
  // cmark 实测为「字面反斜杠 + 软换行」，原文与撤销都精确还原。
  const quoteGuard = typedMarker.quoteContinuationGuard(state, head);
  const insert = quoteGuard + `\n${quote.prefix}`;
  const insertAt = head;
  dispatch(
    state.update({
      changes: { from: insertAt, insert },
      selection: EditorSelection.cursor(insertAt + insert.length),
      effects: setContainerContinuationMarkerEffect.of(true),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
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
  // 光标之后只剩空白才按续行/退出处理；行中 Enter 交给官方命令严格按真实光标拆开。
  if (!/^\s*$/.test(state.sliceDoc(head, line.to))) {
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
      // 逐层退出中的缩进降级仍属于同一组连续 Enter；保留自动续行标记，供最后退出时
      // 一次 Backspace 还原最初容器末尾（不留中间层自动生成的空列表项）。
      const preserveContinuationMarker =
        state.field(containerContinuationMarkerField, false) === true;
      dispatch(
        state.update({
          changes: { from: indentRemoval.from, to: indentRemoval.to, insert: "" },
          ...(preserveContinuationMarker
            ? { effects: setContainerContinuationMarkerEffect.of(true) }
            : {}),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
          userEvent: "delete.dedent",
        }),
      );
      return true;
    }
    // 引用内的顶层列表项退出：只退出列表一层，仍留在外层引用内；用空引用行隔开
    // 列表内容与外层新段，避免 lazy continuation 把新段吸回。
    const quoteBeforeList = parseQuoteLinePrefix(state.sliceDoc(lineFrom, marker.from));
    if (quoteBeforeList) {
      const outerRaw = quoteBeforeList.prefix;
      const nextLinePrefix = outerRaw.endsWith(" ") ? outerRaw : `${outerRaw} `;
      const separatorLine = outerRaw.replace(/[ \t]+$/u, "");
      const replacement = `${separatorLine}\n${nextLinePrefix}`;
      const preserveContinuationMarker =
        state.field(containerContinuationMarkerField, false) === true;
      dispatch(
        state.update({
          changes: { from: line.from, to: line.to, insert: replacement },
          selection: EditorSelection.cursor(line.from + replacement.length),
          ...(preserveContinuationMarker
            ? { effects: setContainerContinuationMarkerEffect.of(true) }
            : {}),
          annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
          userEvent: "input.insertLine",
        }),
      );
      return true;
    }
    // 无缩进可降：退出为正文新段（保留后文 / 已有空行 / 文末换行）。
    return dispatchContainerExit({ state, dispatch }, line);
  }

  const indentation = state.sliceDoc(lineFrom, marker.from);
  const markerText = nextListContinuationMarker(state, record, marker, line);
  // 严格在真实光标处插入续行前缀，后续内容保留在新行前缀之后。
  const insertAt = head;
  const insert = `\n${indentation}${markerText}`;
  dispatch(
    state.update({
      changes: { from: insertAt, insert },
      selection: EditorSelection.cursor(insertAt + insert.length),
      effects: setContainerContinuationMarkerEffect.of(true),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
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
