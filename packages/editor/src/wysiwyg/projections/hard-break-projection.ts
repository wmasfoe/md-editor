/**
 * @file hard-break-projection.ts
 * @description 正文硬换行反斜杠的隐藏呈现（`Decoration.replace` + 原子范围），以及由此产生的
 * 「光标停在不可见标记之后」的落点规范化。
 *
 * ## 隐藏什么
 *
 * 只隐藏**语法树确认为硬换行**、且位于正文段落里的反斜杠：
 *
 * - 节点必须是 `HardBreak` 且源码正好是「`\` + 换行」（行尾双空格的另一种拼写不在本集合里，
 *   它的标记是空白，本来就不可见）；
 * - 节点祖先链里必须有 `Paragraph`：标题（含 Setext 多行标题，硬换行唯一能落进 `<hN>` 的写法）、
 *   表格单元格、代码块里没有 `Paragraph` 祖先，因此**不会被隐藏**；
 * - 只隐藏反斜杠本身（零宽替换），换行与后续文字的原生排版不变。
 *
 * 因此用户手写的**字面**反斜杠（`路径 D:\`、`正则 末尾是 \`、行内的 `a\b`）一个都不动 ——
 * 它们不是 `HardBreak` 节点。
 *
 * 属主口径是「用户不该看见自动生成的标记字符」，所以**光标在同一行也不披露**：
 * 与 `state/visible-marks.ts` 的行内标记（光标落在标记内即显形）语义相反，这里没有显隐分支。
 * 源码模式（`editorModeField === "source"`）交回原生纯文本行体系，字节照常可见。
 *
 * ## 原子范围
 *
 * 被替换成零宽的字符仍然是文档里的一个真实位置，左右键 / 纵向移动 / 点击如果停进去，
 * 光标在那里键入会把标记变成字面文本（`A\X`，硬换行同时丢失）。因此同一批范围也提供给
 * `EditorView.atomicRanges`，让移动与 DOM 落点跳过它。
 *
 * 仍有一条路径绕开原子范围：`End` / `Cmd+→` 这类行边界命令直接把选区写到行尾，
 * 而零宽反斜杠位于「视觉行尾」与「行末换行」之间。这类落点由
 * `proseHardBreakTypingInputHandler`（键入）与 `proseHardBreakInsertionDOMHandlers`
 * （粘贴 / 拖放）在事件开头收敛到反斜杠之前 —— 只改落点，不接管事件本身。
 */

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, Transaction, type EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";

/** 硬换行反斜杠区间：`[from, from+1)`。 */
export interface ProseHardBreakMarkerRange {
  readonly from: number;
  readonly to: number;
}

/** 零宽替换：所见即所得里标记完全不可见，也不可停靠。 */
const HIDDEN_MARKER = Decoration.replace({});

/** 祖先链里是否有一个 `Paragraph`（到 `Document` 为止）—— 「正文」的唯一判据。 */
function insideParagraph(node: SyntaxNode | null): boolean {
  for (let current = node?.parent ?? null; current; current = current.parent) {
    if (current.name === "Paragraph") {
      return true;
    }
    if (current.name === "Document") {
      return false;
    }
  }
  return false;
}

/**
 * `[from, to)` 内需要隐藏的硬换行反斜杠。
 *
 * 只读**快照树**（`syntaxTree`），不在这里 `ensureSyntaxTree`：解析推进由
 * `markdownRangeIndexField`（每个事务后 `ensureSyntaxTree(doc.length, 5000)`）单点负责，
 * 而 `ensureSyntaxTree` 会临时改写 `ParseContext.viewport` 再复原 —— 对**嵌套代码块语言**
 * 的异步解析来说是多余的 viewport 抖动。插件在树身份变化时会重建，解析推进自然跟上。
 */
export function proseHardBreakMarkerRanges(
  state: EditorState,
  from: number,
  to: number,
): readonly ProseHardBreakMarkerRange[] {
  if (state.field(editorModeField, false) === "source") {
    return [];
  }
  const start = Math.max(0, Math.min(from, state.doc.length));
  const end = Math.max(0, Math.min(to, state.doc.length));
  if (start >= end) {
    return [];
  }
  const tree = syntaxTree(state);
  const ranges: ProseHardBreakMarkerRange[] = [];
  tree.iterate({
    from: start,
    to: end,
    enter(node) {
      if (node.name !== "HardBreak" || node.to !== node.from + 2) {
        return;
      }
      if (state.sliceDoc(node.from, node.from + 1) !== "\\") {
        return;
      }
      if (!insideParagraph(node.node)) {
        return;
      }
      ranges.push({ from: node.from, to: node.from + 1 });
    },
  });
  return ranges;
}

/** 可见范围内需要隐藏的全部反斜杠。 */
function visibleMarkerRanges(view: EditorView): readonly ProseHardBreakMarkerRange[] {
  const ranges: ProseHardBreakMarkerRange[] = [];
  const seen = new Set<number>();
  for (const visible of view.visibleRanges) {
    for (const range of proseHardBreakMarkerRanges(view.state, visible.from, visible.to)) {
      if (!seen.has(range.from)) {
        seen.add(range.from);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

function buildDecorations(ranges: readonly ProseHardBreakMarkerRange[]): DecorationSet {
  if (ranges.length === 0) {
    return Decoration.none;
  }
  return Decoration.set(
    ranges.map((range) => HIDDEN_MARKER.range(range.from, range.to)),
    true,
  );
}

/**
 * 隐藏呈现插件。
 *
 * 只在**文档 / 视口 / 模式 / 解析树**变化时重算 —— 尤其**不随光标移动重建**（本派系没有
 * 光标披露规则）。解析树用对象身份比较：`syntaxTree` 每次推进都给出新的 `Tree` 实例，
 * 因此「后台解析推进了」也能被捕捉到，不需要轮询。
 */
class ProseHardBreakPresentation {
  decorations: DecorationSet;
  atoms: DecorationSet;

  constructor(view: EditorView) {
    const decorations = buildDecorations(visibleMarkerRanges(view));
    this.decorations = decorations;
    // 同一批零宽替换同时也是原子范围：光标不能停进被隐藏的字符里。
    this.atoms = decorations;
  }

  update(update: ViewUpdate): void {
    // 组字期间只 map 不重建：替换装饰会重建被组合的 DOM 节点，直接取消输入法
    // （与 `state/visible-marks.ts` 的 G004 P0-2 同一条结论）。组字结束后
    // `docChanged` 会带来下一次重建。
    if (update.view.composing) {
      this.decorations = this.decorations.map(update.changes);
      this.atoms = this.decorations;
      return;
    }
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    if (!update.docChanged && !update.viewportChanged && !modeChanged && !treeChanged) {
      return;
    }
    const decorations = buildDecorations(visibleMarkerRanges(update.view));
    this.decorations = decorations;
    this.atoms = decorations;
  }
}

export const proseHardBreakPresentationPlugin: Extension = ViewPlugin.fromClass(
  ProseHardBreakPresentation,
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atoms ?? Decoration.none),
  },
);

/**
 * 紧挨在 `position` 之前结束的隐藏反斜杠（光标落在「不可见标记之后」）。
 *
 * 先按「前一个字符是不是 `\`」做一次 O(1) 早退：这个函数会在**每一次**纯文本键入前被
 * 调用，绝大多数击键前一个字符都不是反斜杠，不该为此去碰语法树。
 */
export function proseHardBreakMarkerBefore(
  state: EditorState,
  position: number,
): ProseHardBreakMarkerRange | null {
  if (position <= 0 || state.sliceDoc(position - 1, position) !== "\\") {
    return null;
  }
  const ranges = proseHardBreakMarkerRanges(state, position - 2, position);
  return ranges.find((range) => range.to === position) ?? null;
}

/**
 * 键入兜底：落点在隐藏反斜杠**之后**时，把插入点挪到反斜杠**之前**。
 *
 * 行尾两个位置（`\` 前 / `\` 后）视觉完全相同，但插在 `\` 之后会把标记变成字面文本
 * （`A\X`），硬换行同时丢失。组字态一律让位给输入法 —— 组合期间改写文档会取消输入法。
 */
export function handleProseHardBreakTyping(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  if (view.composing || text === "" || text.includes("\n")) {
    return false;
  }
  if (from !== to) {
    return false;
  }
  const marker = proseHardBreakMarkerBefore(view.state, from);
  if (!marker) {
    return false;
  }
  view.dispatch({
    changes: { from: marker.from, insert: text },
    selection: EditorSelection.cursor(marker.from + text.length),
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
  });
  return true;
}

export const proseHardBreakTypingInputHandler: Extension = EditorView.inputHandler.of(
  handleProseHardBreakTyping,
);

/**
 * 把「紧贴隐藏反斜杠之后」的折叠光标收敛到反斜杠之前（规范行尾落点）。
 * 粘贴 / 拖放没有 input handler，落点若在反斜杠之后，插入的文本会被反斜杠转义。
 */
export function canonicalizeProseHardBreakSelection(view: EditorView): void {
  const { state } = view;
  let changed = false;
  const ranges = state.selection.ranges.map((range) => {
    if (!range.empty) {
      return range;
    }
    const marker = proseHardBreakMarkerBefore(state, range.head);
    if (!marker) {
      return range;
    }
    changed = true;
    return EditorSelection.cursor(marker.from, undefined, undefined, range.goalColumn);
  });
  if (!changed) {
    return;
  }
  view.dispatch({
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    annotations: Transaction.addToHistory.of(false),
    userEvent: "select",
  });
}

/**
 * 粘贴前收敛落点（返回 false：不拦截事件本身）。
 *
 * 只挂 `paste`：粘贴目标就是当前选区，收敛有效。拖放的落点来自鼠标坐标
 * （`posAtCoords`），与选区无关，收敛不适用。
 */
export const proseHardBreakInsertionDOMHandlers: Extension = EditorView.domEventHandlers({
  paste(_event, view) {
    canonicalizeProseHardBreakSelection(view);
    return false;
  },
});

/** 隐藏呈现 + 落点规范化的完整扩展。 */
export const proseHardBreakPresentationExtension: Extension = [
  proseHardBreakPresentationPlugin,
  proseHardBreakTypingInputHandler,
  proseHardBreakInsertionDOMHandlers,
];
