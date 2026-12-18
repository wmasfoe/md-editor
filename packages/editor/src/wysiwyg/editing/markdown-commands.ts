import { deleteMarkupBackward, insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { removeIndent } from "./paragraph-indent.ts";
import { indentUnit } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  type EditorState,
  type Line,
  type StateCommand,
} from "@codemirror/state";
import { keymap, type Command, type EditorView } from "@codemirror/view";
import { parser } from "@lezer/markdown";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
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
import { toggleSelectedTasks as toggleSelectedTasksBase } from "./task-toggle.ts";
import { enterSelectedTableCell } from "../widgets/table/index.ts";
import {
  containerLineBreakExtension,
  deleteContainerContinuationBackward,
  insertContainerHardBreak,
} from "./container-line-break.ts";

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
  return [
    Prec.highest(
      keymap.of([
        {
          key: "Enter",
          run: (view) => {
            // 组字期间不劫持 Enter（确认候选 / 上屏由输入法自然处理）。
            if (view.composing || !canRunStructuredCommand(view.state)) {
              return false;
            }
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
        {
          key: "Backspace",
          run: (view) =>
            deleteContainerContinuationBackward(view) ||
            viewCommand(deleteMarkdownMarkupBackward)(view),
        },
        { key: "Delete", run: viewCommand(deleteMarkdownAtomForward) },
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
        { key: "Shift-Enter", run: insertContainerHardBreak },
      ]),
    ),
    containerLineBreakExtension,
  ];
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
 * - 非空引用行行末：自动续行（插入 `\n` + 本行首层 marker 前缀）；
 * - 空引用行（WYSIWYG：marker 之后只剩空白，含多层嵌套）：退出**一层**引用，并在一次事务里
 *   跨引用层写足分隔（见 `planQuoteExit`）；
 * - 源码模式：**完整沿用旧流程**（只剥首层 marker 后决定清行还是续行），不参与逐层判空与分隔
 *   补齐 —— 否则 `> > ` 在源码下会被当成「全部 marker」而洗掉整行（实测回归）。
 */
function handleBlockquoteEnter(view: EditorView): boolean {
  const { state, dispatch } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  // 逐层解析只服务所见即所得的退出路径：源码模式没有隔离子层可言，保持旧按键。
  const quote =
    state.field(editorModeField, false) === "source" ? null : parseQuoteLayers(line.text);
  const plan =
    quote === null
      ? planLegacyQuoteEnter(line)
      : quote.content.trim().length > 0
        ? planQuoteContinuation(line, quote)
        : planQuoteExit(state, line, quote);
  if (!plan) {
    return false;
  }
  dispatch(
    state.update({
      changes: plan.changes,
      selection: EditorSelection.cursor(plan.caret),
      annotations: authorizeWysiwygProtectedChange.of(true),
      userEvent: plan.userEvent,
      scrollIntoView: true,
    }),
  );
  return true;
}

/** 引用行 Enter 的写入计划：一次事务的变更区间、光标落点与 userEvent。 */
interface BlockquoteEnterPlan {
  readonly changes: { readonly from: number; readonly to?: number; readonly insert: string };
  /** 写入后的光标位置。 */
  readonly caret: number;
  readonly userEvent: "delete.dedent" | "input.insertLine";
}

/**
 * 旧流程（只剥首层 marker）：
 * - 首层 marker 之后没有正文 → 清行退出引用；
 * - 否则 → 插入 `\n` + 首层 marker 前缀续行。
 *
 * 源码模式完整用它（与原实现逐字节一致）；所见即所得模式仍用它处理非空行与解析不了的前缀。
 */
function planLegacyQuoteEnter(line: Line): BlockquoteEnterPlan | null {
  const match = /^(\s*> ?)(.*)$/.exec(line.text);
  if (!match) {
    return null;
  }
  const prefix = match[1];
  if (match[2].trim().length === 0) {
    return {
      changes: { from: line.from, to: line.to, insert: "" },
      caret: line.from,
      userEvent: "delete.dedent",
    };
  }
  const insert = `\n${prefix}`;
  return {
    changes: { from: line.to, insert },
    caret: line.to + insert.length,
    userEvent: "input.insertLine",
  };
}

/**
 * 所见即所得非空引用行续行：保留行首缩进与**全部层**引用标记（`> > 引用` 续成 `> > `），
 * 不再只续首层。空标记行仍交给 `planQuoteExit` 逐层退出。
 */
function planQuoteContinuation(line: Line, quote: QuoteLayers): BlockquoteEnterPlan {
  const prefix = `${quote.indent}${quote.layers.join("")}`;
  const insert = `\n${prefix}`;
  return {
    changes: { from: line.to, insert },
    caret: line.to + insert.length,
    userEvent: "input.insertLine",
  };
}

/**
 * 引用行前缀的逐层结构：行首缩进 + 由外到内每层的 `>` marker 文本（含其后至多一个分隔空白）。
 */
interface QuoteLayers {
  /** 第一个 marker 之前的行首缩进（空格 / 制表符）。 */
  readonly indent: string;
  /** 由外到内的每层 marker：`>` / `> ` / `>\t`。 */
  readonly layers: readonly string[];
  /** 最内层 marker 之后的行内容（不裁剪空白）。 */
  readonly content: string;
}

/** 单层引用 marker：`>` 加其后至多一个分隔空白（CommonMark 允许 `>文字` 无空格）。 */
const QUOTE_MARKER = /^>[ \t]?/u;

/** 解析一行开头的引用层，非引用行为 `null`。 */
function parseQuoteLayers(text: string): QuoteLayers | null {
  const indent = /^[ \t]*/u.exec(text)?.[0] ?? "";
  const layers: string[] = [];
  let index = indent.length;
  for (;;) {
    // 嵌套层之间允许至多 3 列缩进（CommonMark 引用内容本身可缩进 1–3 列后再起 `>`），
    // 保留这段间隔到对应层标记之前；超过 3 列属于内容缩进，不算新的一层。
    const gapMatch = layers.length === 0 ? null : /^[ \t]{1,3}(?=>)/u.exec(text.slice(index));
    const gap = gapMatch?.[0] ?? "";
    const marker = QUOTE_MARKER.exec(text.slice(index + gap.length));
    if (!marker) {
      break;
    }
    layers.push(`${gap}${marker[0]}`);
    index += gap.length + marker[0].length;
  }
  return layers.length === 0 ? null : { indent, layers, content: text.slice(index) };
}

/** 没有任何内容字节的引用行：N 层 marker 之后只剩空白（`> ` / `> >` / `  > `）。 */
function isMarkerOnlyQuoteLine(text: string, depth: number, indent: string): boolean {
  const parsed = parseQuoteLayers(text);
  return (
    parsed !== null &&
    parsed.indent === indent &&
    parsed.layers.length === depth &&
    /^[ \t]*$/u.test(parsed.content)
  );
}

/** 后续行已经是分隔（裸空行，或外层引用内的 marker-only 行）—— 直接复用。 */
function isExistingSeparatorLine(text: string, outerDepth: number): boolean {
  if (/^[ \t]*$/u.test(text)) {
    return true;
  }
  const parsed = parseQuoteLayers(text);
  return parsed !== null && parsed.layers.length <= outerDepth && /^[ \t]*$/u.test(parsed.content);
}

/**
 * 退出探针专用的 Markdown 解析器（不参与建树、不进入渲染管线）。
 *
 * 只配仓库自带语法（`M1_MARKDOWN_EXTENSIONS`），**刻意不接入**渲染层插件的语法注册表
 * （`syntaxRegistry.getMarkdownExtensions()`）——编辑层依赖渲染层会把依赖方向倒过来。
 * 这个偏差只会让探针更保守：缺少插件块（公式 / directive / mermaid）时，那些行在探针里
 * 只是普通段落，于是被判为「后文会与本行合并」→ 多补一条空行（无害）；反向（插件让真实解析器
 * 合并、而探针判为自成一块）不成立——插件只**新增**块级语法，不会去掉基座语法。
 */
const separatorProbeParser = parser.configure(M1_MARKDOWN_EXTENSIONS);

/**
 * 探针：把「光标行将键入的正文 + 紧邻后文至多三行」放进外层上下文解析，
 * 若光标行所属的段落 / Setext 标题越过了该行，说明后文会与键入内容并成同一块 —— 需要下方分隔。
 */
function followingBlockMergesIntoNewLine(
  state: EditorState,
  nextLineNumber: number,
  caretPrefix: string,
): boolean {
  const following: string[] = [];
  const last = Math.min(state.doc.lines, nextLineNumber + 2);
  for (let number = nextLineNumber; number <= last; number += 1) {
    following.push(state.doc.line(number).text);
  }
  const probe = `${caretPrefix}x${state.lineBreak}${following.join(state.lineBreak)}`;
  const typedStart = caretPrefix.length;
  const typedEnd = typedStart + 1;
  let merges = false;
  separatorProbeParser.parse(probe).iterate({
    enter(node) {
      if (node.from !== typedStart) {
        return;
      }
      if (
        (node.name === "Paragraph" || /^SetextHeading[12]$/u.test(node.name)) &&
        node.to > typedEnd
      ) {
        merges = true;
      }
    },
  });
  return merges;
}

/** 退出后光标行下方是否需要再补一条分隔（已有分隔 / 后文自成一块时复用）。 */
function quoteExitNeedsSeparatorBelow(
  state: EditorState,
  lineNumber: number,
  outerDepth: number,
  caretPrefix: string,
): boolean {
  const nextLineNumber = lineNumber + 1;
  if (nextLineNumber > state.doc.lines) {
    return false;
  }
  if (isExistingSeparatorLine(state.doc.line(nextLineNumber).text, outerDepth)) {
    return false;
  }
  return followingBlockMergesIntoNewLine(state, nextLineNumber, caretPrefix);
}

/**
 * 规划「空引用行 Enter」的退出写入：一次事务内退**一层**引用，并把光标落到新内容起点。
 *
 * 三条硬约束：
 * 1. **不删内容字节**：只回收本行与紧邻其上、同缩进同深度的 marker-only 行（它们没有任何内容字节）；
 *    带内容的行、后续正文与其换行一律原样保留。
 * 2. **安全落点**：`> 甲` 后紧跟正文会被 GFM/CommonMark 当作引用的惰性续行（lazy continuation），
 *    所以光标行必须是空行，且在上方用一条分隔（顶层裸空行 / 外层引用写 `>`）断开；
 *    下方已有分隔或后文自成一块时复用，不叠空行。
 * 3. **单事务 + 单光标**：整次退出（含上方分隔、下方分隔、光标）只派发一个 transaction，
 *    一次撤销即可整体回退。
 */
function planQuoteExit(state: EditorState, line: Line, quote: QuoteLayers): BlockquoteEnterPlan {
  const lineBreak = state.lineBreak;
  const depth = quote.layers.length;
  const outerLayers = quote.layers.slice(0, depth - 1);
  // 只退一层：光标行保留外层 marker（到顶层则为裸空行）。
  // 顶层不留行首缩进——缩进只服务引用层，留着会变成缩进正文。
  const caretPrefix = outerLayers.length === 0 ? "" : `${quote.indent}${outerLayers.join("")}`;
  // 分隔行：外层上下文的裸形态（去掉行尾分隔空白：顶层是空行，外层引用是 `>`）。
  const separator = caretPrefix.replace(/[ \t]+$/u, "");

  // 1) 本行 + 紧邻其上的同层 marker-only 行一并回收（这两类行没有任何内容字节）。
  let from = line.from;
  for (let number = line.number - 1; number >= 1; number -= 1) {
    const previous = state.doc.line(number);
    if (!isMarkerOnlyQuoteLine(previous.text, depth, quote.indent)) {
      break;
    }
    from = previous.from;
  }

  // 2) 整篇只有这几行 marker（无前置内容也无后文）时不留多余空行，直接回到空正文。
  if (caretPrefix.length === 0 && from === 0 && line.to >= state.doc.length) {
    return { changes: { from: 0, to: line.to, insert: "" }, caret: 0, userEvent: "delete.dedent" };
  }

  // 3) 顶层退出时，紧邻下方的裸空行可以直接当光标行（不再多插一条换行）：
  //    它上方就是刚变成空行的本行，已经构成分隔；前提是「再下一行」不会把接下来的
  //    正文拉进自己的块（否则需要新开一行才能拿到下方分隔）。文件普遍以 `\n` 结尾，
  //    这条复用避免了每次在文末退出都多写一个空行。
  const nextLine = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  if (
    caretPrefix.length === 0 &&
    nextLine !== null &&
    /^[ \t]*$/u.test(nextLine.text) &&
    !(
      nextLine.number < state.doc.lines &&
      followingBlockMergesIntoNewLine(state, nextLine.number + 1, caretPrefix)
    )
  ) {
    // 删完 marker 行后，下一行整体左移到 `from + lineBreak.length`，即新光标位。
    return {
      changes: { from, to: line.to, insert: "" },
      caret: from + lineBreak.length,
      userEvent: "delete.dedent",
    };
  }

  // 4) 常规写入：上行分隔 + 光标行（保留外层 marker），下方需要时再补一条分隔。
  const needsBelow = quoteExitNeedsSeparatorBelow(
    state,
    line.number,
    outerLayers.length,
    caretPrefix,
  );
  const insert = `${separator}${lineBreak}${caretPrefix}${
    needsBelow ? `${lineBreak}${separator}` : ""
  }`;
  return {
    changes: { from, to: line.to, insert },
    caret: from + separator.length + lineBreak.length + caretPrefix.length,
    userEvent: "delete.dedent",
  };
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
