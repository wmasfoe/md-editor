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
 * - 所见即所得里不可见、不可停靠（`HardBreak` 语法节点 + 段落末行的孤立反斜杠；代码与
 *   行内代码里的反斜杠是内容，不处理），不按字符串形状猜；
 * - 光标所在行披露它（`--theme-control-subtle`，与提示卡片标题的源码披露同一套规则），
 *   光标离开该行立即隐藏；披露只改行内文字，不改行高；
 * - 行首 Backspace 删掉整个硬换行（含反斜杠），行末 Delete 直接合并两行；
 * - 复制跨硬换行的文本得到正常的纯文本两行（不含反斜杠），纯文本粘贴把单个换行还原成
 *   硬换行；源码模式照常显示、照常复制原字节。
 *
 * ## 为什么不能只靠 `atomicRanges`
 *
 * CodeMirror 的 atomic range 只跳过**严格落在区间内部**的位置；单字符替换没有内部位置，
 * 因此左右键仍会停在反斜杠两侧的边界上。这里在键位层显式定义跨越语义，并且把行尾的
 * 规范落点定在反斜杠**之前**（键盘/输入插入不会把反斜杠挤到字符中间而变成字面文本）。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { EditorSelection, Transaction, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";

/** 硬换行反斜杠的语法区间：`from` 是反斜杠，`to = from + 1`；换行紧跟在 `to`。 */
export interface HardBreakRange {
  readonly from: number;
  readonly to: number;
}

/** 披露态反斜杠的样式类（颜色 / 字号由 core-css 统一定义，不改行高）。 */
export const HARD_BREAK_MARKER_CLASS = "cm-md-hard-break-marker";

/** 这些记录里的空行 / 跨行文本是字面内容，粘贴时不得改写成硬换行。 */
const LITERAL_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "code",
  "deferred-table",
  "table",
  "deferred-html",
  "html",
  "mdx-jsx",
  "directive",
  "block-math",
  "raw-fallback",
  "footnote",
  "reference-definition",
]);

function isBackslashBreak(
  state: EditorState,
  node: { readonly from: number; readonly to: number },
): boolean {
  return node.to === node.from + 2 && state.sliceDoc(node.from, node.from + 1) === "\\";
}

/** 本模块使用的语法树：优先复用已推进的解析上下文，未完成时回退到快照。 */
function analysisTree(state: EditorState) {
  // `ensureSyntaxTree(..., 0)`：已完成即复用，未完成立即回退快照 —— 刚编辑完时
  // `syntaxTree()` 快照可能还是更新前的，会漏掉刚写下的硬换行。
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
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
  return index.at(position).some((record) => LITERAL_RECORD_KINDS.has(record.kind));
}

/**
 * 行尾孤立反斜杠（奇偶：连续偶数个是转义出来的字面 `\`）。
 *
 * `HardBreak` 节点之外的孤立反斜杠只可能出现在段落最后一行（后面没有同段内容）——
 * 它是 Shift+Enter 在段末留下的硬换行标记，属主口径同样是「不可见、不可停靠」。
 * 代码 / 行内代码 / 字面块里的反斜杠是内容，不算。
 */
function danglingBackslashInLine(state: EditorState, lineNumber: number): number | null {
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
  if (count % 2 === 0) {
    return null;
  }
  const position = line.to - 1;
  if (isLiteralRecordAt(state, position) || insideInlineCode(state, position)) {
    return null;
  }
  return position;
}

/**
 * `[from, to]` 内的反斜杠硬换行（语法节点 + 段末孤立反斜杠）。
 *
 * 行尾双空格硬换行（`HardBreak` 的另一种拼写）不属于本函数的返回集合：它的标记是空白，
 * 既有行为保持不变。
 */
export function hardBreakRanges(
  state: EditorState,
  from: number,
  to: number,
): readonly HardBreakRange[] {
  const ranges = [...hardBreakNodes(state, from, to)];
  const known = new Set(ranges.map((range) => range.from));
  const firstLine = state.doc.lineAt(Math.max(0, Math.min(from, state.doc.length)));
  const lastLine = state.doc.lineAt(Math.max(0, Math.min(to, state.doc.length)));
  for (let number = firstLine.number; number <= lastLine.number; number += 1) {
    const position = danglingBackslashInLine(state, number);
    if (position === null || known.has(position)) {
      continue;
    }
    if (position >= from && position < to) {
      ranges.push({ from: position, to: position + 1 });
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
 * 行尾「硬换行式反斜杠」的位置。
 *
 * 优先取真实 `HardBreak` 语法节点（行尾该反斜杠确实构成硬换行）；段落最后一行的孤立
 * 反斜杠（后面没有同段内容，CommonMark 视为字面字符）也算 —— 它在段落边界被另一段
 * 接上时就会成为真正的硬换行，因此删除边界时必须一并处理，否则会去转义下一段首字符。
 * 连续偶数个反斜杠是转义出来的字面 `\`，不算。
 */
export function trailingHardBreakBackslash(state: EditorState, lineNumber: number): number | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) {
    return null;
  }
  const line = state.doc.line(lineNumber);
  if (line.length === 0 || state.sliceDoc(line.to - 1, line.to) !== "\\") {
    return null;
  }
  const hardBreak = hardBreakStartingAt(state, line.to - 1);
  return hardBreak ? hardBreak.from : danglingBackslashInLine(state, lineNumber);
}

/**
 * 结构命令写入硬换行时的文本片段：反斜杠 + 换行 + 续行前缀。
 *
 * 反斜杠必须紧贴换行（CommonMark 的硬换行判定），因此续行前缀只能放在换行之后。
 */
export function hardBreakInsert(lineBreak: string, prefix: string): string {
  return `\\${lineBreak}${prefix}`;
}

/** 光标是否落在硬换行所在行（用于披露行尾反斜杠）。 */
function caretOnHardBreakLine(state: EditorState, range: HardBreakRange): boolean {
  const line = state.doc.lineAt(range.from);
  return state.selection.ranges.some((selection) => {
    const caretLine = state.doc.lineAt(selection.head);
    return caretLine.from === line.from;
  });
}

function hardBreakDecoration(range: HardBreakRange, reveal: boolean): Decoration {
  return reveal ? Decoration.mark({ class: HARD_BREAK_MARKER_CLASS }) : Decoration.replace({});
}

/**
 * 硬换行的显示：默认隐藏反斜杠，仅当光标在该行时以弱化标记披露。
 *
 * 随文档 / 选区 / 解析覆盖度重算（不做坐标映射，因此全文替换、全选删除与宿主
 * non-history 替换都不会产生越界映射）。
 */
export const hardBreakDecorations: Extension = EditorView.decorations.compute(
  ["doc", "selection", markdownRangeIndexField, editorModeField],
  (state): DecorationSet => {
    if (state.field(editorModeField, false) === "source") {
      return Decoration.none;
    }
    const ranges = hardBreakRanges(state, 0, state.doc.length).map((range) =>
      hardBreakDecoration(range, caretOnHardBreakLine(state, range)).range(range.from, range.to),
    );
    return ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
  },
);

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
    if (before) {
      return before;
    }
    return null;
  }
  const atLineEnd = hardBreakStartingAt(state, position) ?? hardBreakEndingAt(state, position);
  if (atLineEnd) {
    return { from: atLineEnd.from, to: atLineEnd.to + 1 };
  }
  return null;
}

/**
 * 段落末的**悬空**硬换行反斜杠（后面没有同段内容，CommonMark 把它当字面字符）。
 *
 * 这些是 Shift+Enter 在段末留下的错误产物：编辑器里不可见，导出却会变成字面 `\`。
 * 只收集非 `HardBreak` 节点的孤立反斜杠（代码 / 行内代码 / 字面块里的是内容，排除）。
 */
export function danglingHardBreakBackslashes(state: EditorState): readonly number[] {
  const positions: number[] = [];
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const position = danglingBackslashInLine(state, number);
    if (position === null) {
      continue;
    }
    // 只排除真正的 HardBreak 节点；`hardBreakRanges` 也会返回悬空反斜杠，不能拿它判。
    const isNode = hardBreakNodes(state, position, position + 2).some(
      (range) => range.from === position,
    );
    if (!isNode) {
      positions.push(position);
    }
  }
  return positions;
}

/**
 * 保存 / 导出前的规范化：把块末悬空反斜杠从文档里**真正删掉**（一次可撤销的编辑）。
 *
 * 只在所见即所得模式执行：源码模式是用户显式编辑的字面字节（`C:\` 这类真实内容），
 * 不在保存时静默改写。规范化是一次普通事务，撤销即可恢复，源码模式与文件内容始终一致。
 */
export function normalizeDanglingHardBreaks(view: EditorView): boolean {
  const { state } = view;
  if (state.field(editorModeField, false) !== "wysiwyg") {
    return false;
  }
  const positions = danglingHardBreakBackslashes(state);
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

/** 参与披露 / 跨越判定的模式守卫：源码模式一律交回原生行为。 */
export function hardBreakFeaturesActive(state: EditorState): boolean {
  return state.field(editorModeField, false) !== "source";
}

/**
 * 复制：去掉硬换行的反斜杠，得到正常的纯文本换行。
 *
 * 只在单选区时按语法节点精确剔除（多选区复制由 CodeMirror 自行拼接，保持原样）。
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
    const drops = hardBreakRanges(state, from, to)
      .map((range) => range.from)
      .filter((position) => position >= from && position < to);
    if (drops.length === 0) {
      return text;
    }
    const dropOffsets = new Set(drops.map((position) => position - from));
    let output = "";
    for (let index = 0; index < text.length; index += 1) {
      if (!dropOffsets.has(index)) {
        output += text[index];
      }
    }
    return output;
  },
);

function pasteTargetIsLiteral(state: EditorState): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return state.selection.ranges.some((range) =>
    index.overlapping(range.from, range.to).some((record) => LITERAL_RECORD_KINDS.has(record.kind)),
  );
}

/**
 * 粘贴：把纯文本里的**单个换行**还原成硬换行（复制跨硬换行的逆操作）。
 *
 * 段落分隔（空行：`\n\n` 或行首/行尾换行）保持原样；字面块（代码 / 表格 / HTML / MDX /
 * Frontmatter / 指令 / 数学）内不动；源码模式不动。已经以反斜杠结尾的换行不重复加。
 */
export function restoreHardBreaksInPastedText(text: string): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  return normalized.replace(/([^\\\n])\n(?=[^\n])/gu, "$1\\\n");
}

export const hardBreakClipboardInputFilter: Extension = EditorView.clipboardInputFilter.of(
  (text, state) => {
    if (!hardBreakFeaturesActive(state) || pasteTargetIsLiteral(state)) {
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

/** 硬换行完整扩展：显示 + 剪贴板往返 + 键入兜底 + 粘贴/拖放落点收敛。 */
export const hardBreakExtension: Extension = [
  hardBreakDecorations,
  hardBreakClipboardOutputFilter,
  hardBreakClipboardInputFilter,
  hardBreakTypingInputHandler,
  hardBreakInsertionDOMHandlers,
];

/** 保证语法树已推进到指定位置（结构命令里的局部探测用，不在这里强制长解析）。 */
export function hardBreakTreeReady(state: EditorState, position: number): boolean {
  return ensureSyntaxTree(state, Math.min(state.doc.length, position + 1), 0) !== null;
}
