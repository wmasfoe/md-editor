/**
 * @file hard-break.ts
 * @description WYSIWYG 正文里 CommonMark 硬换行（`\` + 换行）的无痕呈现、光标跨越与剪贴板往返。
 *
 * ## 语义来源
 *
 * 正文 Shift+Enter 写的是 CommonMark §6.7 / GFM §6.12 的**反斜杠硬换行**（`\` 紧跟换行）：
 * 导出稳定得到 `<br />`，而不是被渲染成空格的 softbreak。行尾那个 `\` 是**标记**，
 * 不是可见内容，因此：
 *
 * - 所见即所得里不可见、不可停靠；光标所在行披露它（`--theme-control-subtle`），
 *   光标离开该行立即隐藏；披露只改行内文字，不改行高；
 * - 行首 Backspace 删掉整个硬换行（含反斜杠），行末 Delete 直接合并两行；
 * - 复制跨硬换行的文本得到正常的纯文本两行（不含反斜杠），纯文本粘贴在**段落型块内**
 *   把单个换行还原成硬换行；源码模式照常显示、照常复制原字节。
 *
 * ## 标记来源必须可追踪（不能按形状猜）
 *
 * 段落末行的孤立反斜杠在 CommonMark 里是**字面字符**（`路径 D:\` 导出就是 `D:\`）。
 * 这类反斜杠可能来自本编辑器的段末 Shift+Enter（错误产物，应在持久化前回收），也可能是
 * 用户真实内容 —— 按「行尾奇数个反斜杠」的形状判定会在保存时删掉用户数据。
 *
 * 因此本编辑器写入的每一个硬换行反斜杠都带一个**稳定身份（Symbol）+ 位置**记录在
 * `trackedHardBreakField` 里：随事务映射、撤销/重做经 `invertedEffects` 反演、反斜杠被
 * 删除时自动失效。只有**被追踪的**标记才允许在持久化 / 导出前回收；用户自己输入的反斜杠
 * 一律不动（既不隐藏、也不删除、也不当成硬换行跨过）。
 *
 * ## 性能
 *
 * 显示（隐藏 / 披露）由 `ViewPlugin` 只在 `visibleRanges` 内计算，并且只在文档、选区、
 * 视口或解析覆盖度变化时重算；不在光标移动时扫全文。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { invertedEffects } from "@codemirror/commands";
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { editorModeField } from "../../mode.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { LITERAL_BLOCK_RECORD_KINDS } from "./literal-records.ts";

/** 硬换行反斜杠的语法区间：`from` 是反斜杠，`to = from + 1`；换行紧跟在 `to`。 */
export interface HardBreakRange {
  readonly from: number;
  readonly to: number;
}

/** 本编辑器写入的硬换行反斜杠：稳定身份 + 它当前所在位置（反斜杠字符的偏移）。 */
export interface HardBreakMark {
  readonly id: symbol;
  readonly position: number;
}

/** 披露态反斜杠的样式类（颜色 / 字号由 core-css 统一定义，不改行高）。 */
export const HARD_BREAK_MARKER_CLASS = "cm-md-hard-break-marker";

/** 构造一条「本编辑器写入的硬换行反斜杠」标记。 */
export function hardBreakMark(position: number): HardBreakMark {
  return { id: Symbol("hard-break"), position };
}

/** 新增追踪标记（位置随 ChangeSet 映射）。 */
export const markHardBreaksEffect = StateEffect.define<readonly HardBreakMark[]>({
  map: (marks, changes) =>
    marks.map((mark) => ({ id: mark.id, position: changes.mapPos(mark.position, 1) })),
});

/** 移除追踪标记：只携带身份（不定义位置映射，空/短文档替换时不会越界）。 */
export const unmarkHardBreaksEffect = StateEffect.define<readonly symbol[]>();

/**
 * 官方 inverted-effects 机制：add 的逆 = 按身份 remove；remove 的逆 = 从 startState 取回
 * 原标记（其坐标正是逆事务的目标坐标）再 add。这样撤销/重做 Shift+Enter 后，标记与文档
 * 一一对应，持久化前的回收不会漏掉、也不会误删。
 */
export const hardBreakMarkInvertedEffects = invertedEffects.of((transaction) => {
  const inverse: StateEffect<unknown>[] = [];
  const startMarks = transaction.startState.field(trackedHardBreakField, false) ?? [];
  for (const effect of transaction.effects) {
    if (effect.is(markHardBreaksEffect)) {
      inverse.push(unmarkHardBreaksEffect.of(effect.value.map((mark) => mark.id)));
    } else if (effect.is(unmarkHardBreaksEffect)) {
      const byId = new Map(startMarks.map((mark) => [mark.id, mark] as const));
      const restored = effect.value
        .map((id) => byId.get(id))
        .filter((mark): mark is HardBreakMark => mark !== undefined);
      if (restored.length > 0) {
        inverse.push(markHardBreaksEffect.of(restored));
      }
    }
  }
  return inverse;
});

/**
 * 追踪标记集合：随事务映射；反斜杠被删除 / 覆盖后自动失效（自发清理，不需要额外 effect）。
 */
export const trackedHardBreakField = StateField.define<readonly HardBreakMark[]>({
  create() {
    return [];
  },
  update(marks, transaction) {
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkHardBreaksEffect)) {
        for (const id of effect.value) {
          removed.add(id);
        }
      }
    }
    const state = transaction.state;
    const stillBackslash = (mark: HardBreakMark): boolean =>
      state.sliceDoc(mark.position, mark.position + 1) === "\\";
    const mapped = transaction.docChanged
      ? marks.map((mark) => ({
          id: mark.id,
          position: transaction.changes.mapPos(mark.position, 1),
        }))
      : marks;
    let next = mapped.filter((mark) => !removed.has(mark.id) && stillBackslash(mark));
    let changed = next.length !== marks.length || next.some((mark, i) => mark !== marks[i]);
    for (const effect of transaction.effects) {
      if (!effect.is(markHardBreaksEffect)) {
        continue;
      }
      for (const mark of effect.value) {
        if (!stillBackslash(mark) || next.some((item) => item.id === mark.id)) {
          continue;
        }
        next = [...next, mark];
        changed = true;
      }
    }
    return changed ? next : marks;
  },
});

/**
 * 反斜杠被删除时补一个可逆的 remove 效应，让撤销能把它连同标记一起恢复。
 *
 * 字段自身会在「字符不再是反斜杠」时丢弃标记（自发清理），但那条丢弃不在历史里；
 * 这里在同一个事务里显式声明 remove，`invertedEffects` 才能反演出「恢复标记」。
 */
export const hardBreakMarkTransactionExtender = EditorState.transactionExtender.of(
  (transaction) => {
    if (!transaction.docChanged) {
      return null;
    }
    const marks = transaction.startState.field(trackedHardBreakField, false) ?? [];
    if (marks.length === 0) {
      return null;
    }
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkHardBreaksEffect)) {
        for (const id of effect.value) {
          removed.add(id);
        }
      }
    }
    const dead = marks.filter((mark) => {
      if (removed.has(mark.id)) {
        return false;
      }
      const position = transaction.changes.mapPos(mark.position, 1);
      return transaction.newDoc.sliceString(position, position + 1) !== "\\";
    });
    return dead.length > 0
      ? { effects: unmarkHardBreaksEffect.of(dead.map((mark) => mark.id)) }
      : null;
  },
);

/** 当前追踪的硬换行标记（源码模式同样存在：它们描述文档，不是显示）。 */
export function trackedHardBreakMarks(state: EditorState): readonly HardBreakMark[] {
  return state.field(trackedHardBreakField, false) ?? [];
}

/** 本模块使用的语法树：优先复用已推进的解析上下文，未完成时回退到快照。 */
function analysisTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
}

function isBackslashBreak(
  state: EditorState,
  node: { readonly from: number; readonly to: number },
): boolean {
  return node.to === node.from + 2 && state.sliceDoc(node.from, node.from + 1) === "\\";
}

/** 语法树里的反斜杠硬换行节点（`HardBreak` 的另一种拼写是行尾双空格，不在本集合里）。 */
function hardBreakNodes(state: EditorState, from: number, to: number): readonly HardBreakRange[] {
  const tree = analysisTree(state);
  const start = Math.max(0, from);
  const end = Math.min(to, state.doc.length);
  if (tree.length === 0 || start >= end) {
    return [];
  }
  const ranges: HardBreakRange[] = [];
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      if (node.name === "HardBreak" && isBackslashBreak(state, node)) {
        ranges.push({ from: node.from, to: node.from + 1 });
      }
    },
  });
  return ranges;
}

/** 反斜杠是否在行内代码里（`` `a\` `` 是字面内容，不是硬换行标记）。 */
function insideInlineCode(state: EditorState, position: number): boolean {
  const tree = analysisTree(state);
  for (const side of [-1, 1] as const) {
    for (
      let node: SyntaxNode | null = tree.resolveInner(position, side);
      node;
      node = node.parent
    ) {
      if (node.name === "InlineCode" || node.name === "CodeText" || node.name === "FencedCode") {
        return true;
      }
    }
  }
  return false;
}

function isLiteralRecordAt(state: EditorState, position: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return index.at(position).some((record) => LITERAL_BLOCK_RECORD_KINDS.has(record.kind));
}

/** 该标记是否仍是「段落末行的悬空反斜杠」（没有变成真正的 HardBreak 节点）。 */
function markerIsDangling(
  state: EditorState,
  mark: HardBreakMark,
  nodes?: readonly HardBreakRange[],
): boolean {
  const position = mark.position;
  if (position <= 0 || position >= state.doc.length) {
    return false;
  }
  const line = state.doc.lineAt(position);
  if (position !== line.to - 1 || state.sliceDoc(position, position + 1) !== "\\") {
    return false;
  }
  const hardBreak = (nodes ?? hardBreakNodes(state, position, position + 2)).some(
    (range) => range.from === position,
  );
  if (hardBreak) {
    return false;
  }
  return !isLiteralRecordAt(state, position) && !insideInlineCode(state, position);
}

/** 仍在文档里、且已经没有意义的追踪反斜杠位置（持久化前回收的目标）。 */
export function danglingTrackedHardBreaks(state: EditorState): readonly number[] {
  return trackedHardBreakMarks(state)
    .filter((mark) => markerIsDangling(state, mark))
    .map((mark) => mark.position);
}

/**
 * `[from, to]` 内的反斜杠硬换行：真正的 `HardBreak` 节点 + **被追踪**的段末反斜杠。
 *
 * 用户自己输入的行尾反斜杠不在集合里：它是字面内容，既不隐藏、也不跨过。
 * 行尾双空格硬换行（`HardBreak` 的另一种拼写）同样不在集合里（标记是空白，行为不变）。
 */
export function hardBreakRanges(
  state: EditorState,
  from: number,
  to: number,
): readonly HardBreakRange[] {
  const start = Math.max(0, Math.min(from, state.doc.length));
  const end = Math.max(0, Math.min(to, state.doc.length));
  if (start >= end) {
    return [];
  }
  const ranges = [...hardBreakNodes(state, start, end)];
  const known = new Set(ranges.map((range) => range.from));
  for (const mark of trackedHardBreakMarks(state)) {
    if (mark.position >= start && mark.position < end && !known.has(mark.position)) {
      ranges.push({ from: mark.position, to: mark.position + 1 });
    }
  }
  return ranges.toSorted((left, right) => left.from - right.from);
}

/** 反斜杠紧跟在 `position` 之前（光标位于行尾反斜杠之后 / 行内换行点）。 */
export function hardBreakEndingAt(state: EditorState, position: number): HardBreakRange | null {
  const ranges = hardBreakRanges(state, Math.max(0, position - 2), position + 1);
  return ranges.find((range) => range.to === position) ?? null;
}

/** 反斜杠从 `position` 开始（光标位于行尾反斜杠之前，规范行末落点）。 */
export function hardBreakStartingAt(state: EditorState, position: number): HardBreakRange | null {
  const ranges = hardBreakRanges(state, position, position + 2);
  return ranges.find((range) => range.from === position) ?? null;
}

/** 硬换行正好结束于 `position`（含换行；光标在下一行行首）。 */
export function hardBreakEndingBeforeLine(
  state: EditorState,
  position: number,
): HardBreakRange | null {
  const ranges = hardBreakRanges(state, Math.max(0, position - 3), position + 1);
  return ranges.find((range) => range.to + 1 === position) ?? null;
}

/**
 * 行尾「本编辑器写入的硬换行反斜杠」的位置（HardBreak 节点或追踪标记）。
 *
 * 用户自己输入的行尾反斜杠不在这里返回 —— 那是字面内容，删除边界时不得回收。
 */
export function trailingHardBreakBackslash(state: EditorState, lineNumber: number): number | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) {
    return null;
  }
  const line = state.doc.line(lineNumber);
  if (line.length === 0 || state.sliceDoc(line.to - 1, line.to) !== "\\") {
    return null;
  }
  const position = line.to - 1;
  const isNode = hardBreakNodes(state, position, position + 2).some(
    (range) => range.from === position,
  );
  if (isNode) {
    return position;
  }
  const tracked = trackedHardBreakMarks(state).some((mark) => mark.position === position);
  return tracked ? position : null;
}

/**
 * 行尾孤立反斜杠（**任何来源**，含用户手写）：段落边界合并时用来判断「合并点应保留换行」。
 *
 * 只用于「不删字节」的合并（行首 Backspace / 行末 Delete），因此不区分来源：保留换行后
 * 该反斜杠会自然变成真正的硬换行。
 */
export function trailingLiteralBackslash(state: EditorState, lineNumber: number): number | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) {
    return null;
  }
  const line = state.doc.line(lineNumber);
  if (line.length === 0 || !line.text.endsWith("\\")) {
    return null;
  }
  let count = 0;
  for (
    let index = line.to - 1;
    index >= line.from && state.sliceDoc(index, index + 1) === "\\";
    index -= 1
  ) {
    count += 1;
  }
  return count % 2 === 1 ? line.to - 1 : null;
}

/**
 * 结构命令写入硬换行时的文本片段：反斜杠 + 换行 + 续行前缀。
 *
 * 反斜杠必须紧贴换行（CommonMark 的硬换行判定），因此续行前缀只能放在换行之后。
 */
export function hardBreakInsert(lineBreak: string, prefix: string): string {
  return `\\${lineBreak}${prefix}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 显示：只在 visibleRanges 内计算（光标移动不扫全文）
// ─────────────────────────────────────────────────────────────────────────────

function markerDecoration(reveal: boolean): Decoration {
  return reveal ? Decoration.mark({ class: HARD_BREAK_MARKER_CLASS }) : Decoration.replace({});
}

function buildHardBreakDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  if (state.field(editorModeField, false) === "source") {
    return Decoration.none;
  }
  const caretLines = new Set<number>();
  for (const range of state.selection.ranges) {
    caretLines.add(state.doc.lineAt(range.head).from);
  }
  const marks = trackedHardBreakMarks(state);
  const ranges: Array<{ from: number; to: number }> = [];
  const seen = new Set<number>();
  for (const visible of view.visibleRanges) {
    for (const range of hardBreakNodes(state, visible.from, visible.to)) {
      if (!seen.has(range.from)) {
        seen.add(range.from);
        ranges.push(range);
      }
    }
    for (const mark of marks) {
      if (mark.position >= visible.from && mark.position < visible.to && !seen.has(mark.position)) {
        seen.add(mark.position);
        ranges.push({ from: mark.position, to: mark.position + 1 });
      }
    }
  }
  if (ranges.length === 0) {
    return Decoration.none;
  }
  return Decoration.set(
    ranges
      .toSorted((left, right) => left.from - right.from)
      .map((range) =>
        markerDecoration(caretLines.has(state.doc.lineAt(range.from).from)).range(
          range.from,
          range.to,
        ),
      ),
    true,
  );
}

/** 视口内所有硬换行标记的位置（语法节点 + 追踪标记）。 */
function visibleHardBreakPositions(view: EditorView): readonly number[] {
  const { state } = view;
  const positions: number[] = [];
  for (const visible of view.visibleRanges) {
    for (const range of hardBreakNodes(state, visible.from, visible.to)) {
      positions.push(range.from);
    }
  }
  for (const mark of trackedHardBreakMarks(state)) {
    if (
      view.visibleRanges.some(
        (visible) => mark.position >= visible.from && mark.position < visible.to,
      )
    ) {
      positions.push(mark.position);
    }
  }
  return positions;
}

/** 当前是否有标记处于披露态（光标落在它的行上）。 */
function hasRevealedMarker(view: EditorView, positions: readonly number[]): boolean {
  const { state } = view;
  const caretLines = new Set<number>();
  for (const range of state.selection.ranges) {
    caretLines.add(state.doc.lineAt(range.head).from);
  }
  return positions.some((position) => caretLines.has(state.doc.lineAt(position).from));
}

class HardBreakDecorationView {
  decorations: DecorationSet;
  /** 视口内的标记位置（避免每次光标移动都重扫视口）。 */
  #positions: readonly number[] = [];
  #revealed = false;

  constructor(view: EditorView) {
    this.decorations = buildHardBreakDecorations(view);
    this.#positions = visibleHardBreakPositions(view);
    this.#revealed = hasRevealedMarker(view, this.#positions);
  }

  update(update: ViewUpdate): void {
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    const coverageChanged =
      update.startState.field(markdownRangeIndexField, false) !==
      update.state.field(markdownRangeIndexField, false);
    if (update.docChanged || update.viewportChanged || modeChanged || coverageChanged) {
      this.#rebuild(update.view);
      return;
    }
    if (!update.selectionSet) {
      return;
    }
    // 光标移动只有「进入 / 离开带标记的行」才需要改披露，段落内移动保持原集合。
    const caretLines = new Set<number>();
    for (const range of update.state.selection.ranges) {
      caretLines.add(update.state.doc.lineAt(range.head).from);
    }
    const touchesMarker = this.#positions.some((position) =>
      caretLines.has(update.state.doc.lineAt(position).from),
    );
    if (!touchesMarker && !this.#revealed) {
      return;
    }
    this.#rebuild(update.view);
  }

  #rebuild(view: EditorView): void {
    this.decorations = buildHardBreakDecorations(view);
    this.#positions = visibleHardBreakPositions(view);
    this.#revealed = hasRevealedMarker(view, this.#positions);
  }
}

const hardBreakDecorationPlugin = ViewPlugin.fromClass(HardBreakDecorationView, {
  decorations: (value) => value.decorations,
});

// ─────────────────────────────────────────────────────────────────────────────
// 光标跨越 / 删除 / 键入
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 左右键的硬换行跨越：对原生落点做一次规范化。
 *
 * - 规范行末落点在反斜杠**之前**（键入落到反斜杠前面，不会被它转义）；
 * - 向左落到「反斜杠之后」时跳过反斜杠（不停在隐藏字符上）；
 * - 向右落到「反斜杠之前」时跳过硬换行到下一行行首。
 */
export function canonicalizeHardBreakStep(
  state: EditorState,
  nativeTarget: number,
  direction: "backward" | "forward",
): number {
  if (direction === "backward") {
    const after = hardBreakEndingAt(state, nativeTarget);
    return after ? after.from : nativeTarget;
  }
  const before = hardBreakStartingAt(state, nativeTarget);
  if (before) {
    return before.to + 1;
  }
  const after = hardBreakEndingAt(state, nativeTarget);
  if (after) {
    return after.to + 1;
  }
  return nativeTarget;
}

/**
 * 行首 Backspace / 行末 Delete 对硬换行的处理（返回要删除的区间与落点）。
 *
 * - 行首（换行之后）Backspace：删掉整个硬换行（含反斜杠），两行并成一行；
 * - 行尾（反斜杠之前或之后）Backspace：只删反斜杠，保留换行（软换行），视觉无跳动；
 * - 行尾 Delete：删掉整个硬换行，两行并成一行（避免反斜杠去转义下一行首字符）。
 */
export function hardBreakDeletionRange(
  state: EditorState,
  position: number,
  direction: "backward" | "forward",
): HardBreakRange | null {
  if (direction === "backward") {
    const whole = hardBreakEndingBeforeLine(state, position);
    if (whole) {
      return { from: whole.from, to: whole.to + 1 };
    }
    // 续行行首（引用 `> ` / 列表缩进在所见即所得里不可见）：整段删到内容起点，
    // 两行并成一行，且不把续行的容器前缀留成空壳。
    const line = state.doc.lineAt(position);
    const prefixLength = /^[ \t>]*/u.exec(line.text)?.[0].length ?? 0;
    if (position >= line.from && position <= line.from + prefixLength && line.number > 1) {
      const backslash = trailingHardBreakBackslash(state, line.number - 1);
      if (backslash !== null) {
        return { from: backslash, to: position };
      }
    }
    const before = hardBreakStartingAt(state, position) ?? hardBreakEndingAt(state, position - 1);
    return before ?? null;
  }
  const atLineEnd = hardBreakStartingAt(state, position) ?? hardBreakEndingAt(state, position);
  return atLineEnd ? { from: atLineEnd.from, to: atLineEnd.to + 1 } : null;
}

/** 参与披露 / 跨越判定的模式守卫：源码模式一律交回原生行为。 */
export function hardBreakFeaturesActive(state: EditorState): boolean {
  return state.field(editorModeField, false) !== "source";
}

/**
 * 持久化 / 导出前的规范化：把**本编辑器写入**、且已经悬空的段末反斜杠真正删掉
 * （一次普通、可撤销的编辑）。
 *
 * 只处理追踪标记：用户手写的行尾反斜杠（`路径 D:\`、正则 `末尾是 \` 等）一个字节都不动。
 * 调用方只能是真正的落盘 / 导出路径（见 renderer 的 `flushPendingEdits({ normalizeHardBreaks })`），
 * 模式切换、普通命令、放弃改动检查都不允许改写文档。
 */
export function normalizeTrackedHardBreaks(view: EditorView): boolean {
  const { state } = view;
  const positions = danglingTrackedHardBreaks(state);
  if (positions.length === 0) {
    return false;
  }
  view.dispatch(
    state.update({
      changes: positions.map((position) => ({ from: position, to: position + 1 })),
      annotations: [authorizeWysiwygProtectedChange.of(true)],
      userEvent: "delete.dangling-hard-break",
    }),
  );
  return true;
}

/**
 * 复制：去掉硬换行标记的反斜杠，得到正常的纯文本换行。
 *
 * 只在单选区时按语法节点 + 追踪标记精确剔除（多选区复制由 CodeMirror 自行拼接，保持原样）。
 */
export const hardBreakClipboardOutputFilter: Extension = EditorView.clipboardOutputFilter.of(
  (text, state) => {
    if (!hardBreakFeaturesActive(state)) {
      return text;
    }
    const ranges = state.selection.ranges;
    if (ranges.length !== 1) {
      return text;
    }
    const { from, to } = ranges[0];
    const dropOffsets = new Set(
      hardBreakRanges(state, from, to)
        .map((range) => range.from - from)
        .filter((offset) => offset >= 0),
    );
    if (dropOffsets.size === 0) {
      return text;
    }
    let output = "";
    for (let index = 0; index < text.length; index += 1) {
      if (!dropOffsets.has(index)) {
        output += text[index];
      }
    }
    return output;
  },
);

/**
 * 光标是否在一个**段落型块**里（正文 / 引用 / 列表 / 任务项内的 Paragraph）。
 *
 * 空文档 / 块之间的空行上也算：那里键入会直接创建段落，写硬换行是合理的；标题、Setext
 * 内容行、表格、代码块、HTML/MDX、行内代码里一律不算（反斜杠在那里只会是字面字符）。
 */
function caretInParagraph(state: EditorState): boolean {
  const tree = analysisTree(state);
  for (const range of state.selection.ranges) {
    const position = Math.min(range.head, state.doc.length);
    const node = tree.resolveInner(position, -1);
    let paragraph = false;
    for (let current: SyntaxNode | null = node; current; current = current.parent) {
      if (current.name === "Paragraph") {
        paragraph = true;
        break;
      }
      if (
        /^(?:ATXHeading|SetextHeading)/u.test(current.name) ||
        current.name === "FencedCode" ||
        current.name === "CodeBlock" ||
        current.name === "Table" ||
        current.name === "HTMLBlock" ||
        current.name === "InlineCode" ||
        current.name === "FootnoteDefinition" ||
        current.name === "HorizontalRule"
      ) {
        return false;
      }
    }
    if (!paragraph && !/^[ \t>]*$/u.test(state.doc.lineAt(position).text)) {
      return false;
    }
  }
  return true;
}

/**
 * 粘贴：把纯文本里的**单个换行**还原成硬换行（复制跨硬换行的逆操作）。
 *
 * 段落分隔（空行）保持原样；只有在**段落型块内**才还原 —— 标题、Setext 内容行、表格、
 * 代码块、HTML/MDX 等字面块里保持原文本（那里写反斜杠只会得到字面字符）。
 */
export function restoreHardBreaksInPastedText(text: string): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  return normalized.replace(/([^\\\n])\n(?=[^\n])/gu, "$1\\\n");
}

export const hardBreakClipboardInputFilter: Extension = EditorView.clipboardInputFilter.of(
  (text, state) => {
    if (!hardBreakFeaturesActive(state) || !caretInParagraph(state)) {
      return text;
    }
    return restoreHardBreaksInPastedText(text);
  },
);

/**
 * 键入兜底：光标位于隐藏反斜杠**之后**时，把插入点挪到反斜杠之前。
 *
 * 行尾两个位置（`\` 前 / `\` 后）视觉完全相同，但插在 `\` 之后会把标记变成字面文本
 * （`甲\丙`），所以这里统一收敛到 `\` 之前。IME 组合态让位给输入法。
 */
export const hardBreakTypingInputHandler: Extension = EditorView.inputHandler.of(
  (view, from, to, insert) => {
    if (view.composing || insert === "" || insert.includes("\n")) {
      return false;
    }
    if (!hardBreakFeaturesActive(view.state)) {
      return false;
    }
    const range = from === to ? hardBreakEndingAt(view.state, from) : null;
    if (!range) {
      return false;
    }
    view.dispatch(
      view.state.update({
        changes: { from: range.from, to: range.from, insert },
        selection: EditorSelection.cursor(range.from + insert.length),
        // 与其余结构命令一致：写入点紧贴行尾标记，显式授权保护层。
        annotations: [authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
        scrollIntoView: true,
      }),
    );
    return true;
  },
);

/**
 * 把「紧贴隐藏反斜杠之后」的折叠光标收敛到反斜杠之前（规范行末落点）。
 *
 * 键入由 `hardBreakTypingInputHandler` 兜底；粘贴 / 拖放没有 input handler，落点若在
 * 反斜杠之后，插入的文本会被反斜杠转义、硬换行同时丢失。这里在粘贴 / 拖放事件开头
 * 先收敛选区（selection-only、不进历史），再交回 CodeMirror 原生插入。
 */
export function canonicalizeHardBreakSelection(view: EditorView): void {
  const { state } = view;
  if (!hardBreakFeaturesActive(state)) {
    return;
  }
  let changed = false;
  const ranges = state.selection.ranges.map((range) => {
    if (!range.empty) {
      return range;
    }
    const after = hardBreakEndingAt(state, range.head);
    if (!after) {
      return range;
    }
    changed = true;
    return EditorSelection.cursor(after.from, undefined, undefined, range.goalColumn);
  });
  if (!changed) {
    return;
  }
  view.dispatch(
    state.update({
      selection: EditorSelection.create(ranges, state.selection.mainIndex),
      annotations: Transaction.addToHistory.of(false),
      userEvent: "select",
    }),
  );
}

/** 粘贴 / 拖放前收敛行末落点（返回 false：不拦截事件本身）。 */
const hardBreakInsertionDOMHandlers = EditorView.domEventHandlers({
  paste(_event, view) {
    canonicalizeHardBreakSelection(view);
    return false;
  },
  drop(_event, view) {
    canonicalizeHardBreakSelection(view);
    return false;
  },
});

/** 硬换行完整扩展：标记字段 + 历史反演 + 显示 + 剪贴板往返 + 键入兜底。 */
export const hardBreakExtension: Extension = [
  trackedHardBreakField,
  hardBreakMarkTransactionExtender,
  hardBreakMarkInvertedEffects,
  hardBreakDecorationPlugin,
  hardBreakClipboardOutputFilter,
  hardBreakClipboardInputFilter,
  hardBreakTypingInputHandler,
  hardBreakInsertionDOMHandlers,
];
