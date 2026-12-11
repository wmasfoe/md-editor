/**
 * @file paragraph-separator.ts
 * @description WYSIWYG 里「块与块之间起分隔作用的那一条空行」的结构判定、折叠显示与不可停靠导航。
 *
 * ## 为什么要按解析结构判定，而不是按形状或「本次命令生成的身份」
 *
 * 段落之间的空行是 CommonMark 的块分隔（`paragraph` 由空行终止），它不是可见内容，而是
 * **块级排版间距**。按形状猜会把代码块里的空行、列表项里的空行、用户手写的第二条空行
 * 也一起压掉；只认「本次结构命令生成的身份」又会让旧文档里的同一结构保持 17px 的假空行
 * （属主已定：全部统一）。因此判定唯一来源是**语法树的兄弟块间隔**：
 *
 * - 只在 `Document` 与纯引用链（`Document` → `Blockquote` → …）里判；
 * - 间隔两侧必须真的各有一个块（`Document` 末尾允许只有前一个块，用于 Enter 后产生的
 *   新空段落）；
 * - 间隔里的**第一条**空行是段落分隔（折叠为段落间距）；第二条及以后是用户手写空行，
 *   保持整行高、保持可停靠；
 * - 列表项内部（`ListItem` 容器）不判：紧凑/松散列表有自己的几何契约，压行会改动列表几何；
 * - 落在字面块记录（代码 / 表格 / HTML / MDX / Frontmatter / 指令 / 数学 / 兜底源码）里的
 *   空行不是段落分隔，不折叠。
 *
 * 旧文档与新输入走同一条规则，纯显示层改动，**不改任何字节**。
 *
 * ## 为什么必须同时让分隔行不可停靠
 *
 * CodeMirror 的 selection 可以落在任何真实行上；只把行高压扁（或 CSS 隐藏）仍会让光标
 * 停在一条视觉上不存在的行上。因此导航（上下键、段首 Backspace、段末 Delete）必须使用
 * 同一份结构分隔行集合跳过它。这里不做 CSS `display:none` / `height:0` 的障眼法。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  EditorState,
  Transaction,
  type Annotation,
  type Extension,
  type SelectionRange,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { editorModeField } from "../../mode.ts";
import { markdownRangeIndexField, type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import { buildLayers, lineContentStart } from "./block-prefix.ts";
import { LITERAL_BLOCK_RECORD_KINDS } from "./literal-records.ts";

/** 分隔行在文档结构里的两种落点：顶层正文之间，或同一引用内的两段之间。 */
export type ParagraphSeparatorKind = "paragraph" | "quote";

/** 一条被折叠的段落分隔行（`position` 为行首偏移）。 */
export interface ParagraphSeparator {
  readonly position: number;
  readonly kind: ParagraphSeparatorKind;
}

/**
 * 容器节点里**不是块**的子节点（marker / 行内片段）。
 *
 * Blockquote 的子节点会把每行的 `QuoteMark` 与真正的块节点交错列出，因此兄弟间隔必须
 * 只按块节点计算；否则 `>` 标记会被当成一个「块」，分隔行判定整体失真。
 */
const NON_BLOCK_CHILDREN: ReadonlySet<string> = new Set([
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "HeaderMark",
  "LinkMark",
  "CodeMark",
  "EmphasisMark",
  "StrikethroughMark",
  "FootnoteMark",
  "LinkLabel",
  "URL",
  "LinkTitle",
  "CodeInfo",
]);

function isBlankContentLine(text: string, depth: number): boolean {
  let rest = text;
  for (let index = 0; index < depth; index += 1) {
    const match = /^[ \t]*>/u.exec(rest);
    if (!match) {
      return false;
    }
    rest = rest.slice(match[0].length);
  }
  return /^[ \t]*$/u.test(rest);
}

function isBlockChild(node: SyntaxNode): boolean {
  return !NON_BLOCK_CHILDREN.has(node.name);
}

function isLiteralPosition(index: MarkdownRangeIndex | null, position: number): boolean {
  if (!index) {
    return false;
  }
  return index.at(position).some((record) => LITERAL_BLOCK_RECORD_KINDS.has(record.kind));
}

/**
 * 语法树里所有「块间隔」的第一条空行（已按文档顺序）。
 *
 * 复杂度与块数量同阶（一次树遍历 + 少量行查询），不做全文正则扫描。
 */
function collectSeparators(
  state: EditorState,
  index: MarkdownRangeIndex | null,
  window?: { readonly from: number; readonly to: number },
): ParagraphSeparator[] {
  // `ensureSyntaxTree(..., 0)`：已完成复用，未完成立即回退到快照，不在这里强制长解析。
  const tree = ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
  if (tree.length === 0) {
    return [];
  }
  const separators: ParagraphSeparator[] = [];
  const doc = state.doc;

  const considerGap = (previousTo: number, nextFrom: number, depth: number): void => {
    const firstLine = doc.lineAt(previousTo).number + 1;
    // 下一个块可能从行中开始（引用行的内容列），它自己那一行永远不算间隔。
    const lastLine = doc.lineAt(nextFrom).number - 1;
    for (let number = firstLine; number <= lastLine; number += 1) {
      const line = doc.line(number);
      if (!isBlankContentLine(line.text, depth) || isLiteralPosition(index, line.from)) {
        continue;
      }
      separators.push({ position: line.from, kind: depth === 0 ? "paragraph" : "quote" });
      // 一段间隔只折叠第一条空行：其余是用户手按出来的空行，保持整行高、保持可停靠。
      return;
    }
  };

  const visit = (container: SyntaxNode, depth: number): void => {
    let previous: SyntaxNode | null = null;
    for (let child = container.firstChild; child; child = child.nextSibling) {
      if (!isBlockChild(child)) {
        continue;
      }
      // 视口装饰只处理与窗口相交的兄弟块：窗口前的块仍作为 previous，边界空行不会漏。
      if (window && child.to < window.from) {
        previous = child;
        continue;
      }
      // 先判间隔再 break：下一块起点可能在 visibleRanges 之外，但它与上一块之间的
      // 分隔行仍可能落在窗口内（漏掉会不折叠 / 点击桥不接管，直到滚动才自愈）。
      if (previous) {
        considerGap(previous.to, child.from, depth);
      }
      if (window && child.from > window.to) {
        break;
      }
      previous = child;
      if (child.name === "Blockquote") {
        visit(child, depth + 1);
      }
    }
    // 末尾间隔：文末（或引用末尾）的空行同样是段落分隔 —— Document 与 Blockquote 都算，
    // 否则引用尾部的 `>` 空行既不折叠，也不会被「文末空段」的退格 / 删除识别为分隔行。
    const containerEnd = container.name === "Document" ? doc.length : container.to;
    if (previous && previous.to < containerEnd) {
      considerGap(previous.to, containerEnd, depth);
    }
  };

  visit(tree.topNode, 0);
  return separators;
}

/**
 * 全文结构分隔行（按 `doc` 身份与索引版本缓存）。
 *
 * 选区事务不产生新 `Text`，连续光标移动只遍历一次；文档变化（新 `Text`）或解析覆盖度
 * 刷新（新 version）时重算。视口装饰不走这里 —— 它按 `visibleRanges` 做窗口遍历。
 */
interface SeparatorCacheEntry {
  readonly version: number;
  readonly separators: readonly ParagraphSeparator[];
  readonly lines: ReadonlySet<number>;
}

const separatorCache = new WeakMap<Text, SeparatorCacheEntry>();

function separatorEntry(state: EditorState): SeparatorCacheEntry {
  const index = state.field(markdownRangeIndexField, false) ?? null;
  const version = index?.version ?? -1;
  const cached = separatorCache.get(state.doc);
  if (cached && cached.version === version) {
    return cached;
  }
  const separators = collectSeparators(state, index);
  const entry = {
    version,
    separators,
    lines: new Set(separators.map((separator) => separator.position)),
  };
  separatorCache.set(state.doc, entry);
  return entry;
}

export function paragraphSeparators(state: EditorState): readonly ParagraphSeparator[] {
  return separatorEntry(state).separators;
}

/** 折叠行行首集合（与 {@link paragraphSeparators} 共用同一份缓存，供吸附 / 导航 O(1) 判定）。 */
export function separatorLineSet(state: EditorState): ReadonlySet<number> {
  return separatorEntry(state).lines;
}

/** 某一位置是否是折叠的分隔行（按行首判定）。 */
export function separatorAt(state: EditorState, position: number): ParagraphSeparator | null {
  if (position < 0 || position > state.doc.length) {
    return null;
  }
  const line = state.doc.lineAt(position);
  if (line.from !== position) {
    return null;
  }
  return paragraphSeparators(state).find((separator) => separator.position === position) ?? null;
}

/** 光标是否落在分隔行上。 */
export function caretOnSeparator(state: EditorState, position: number): boolean {
  return separatorAt(state, state.doc.lineAt(position).from) !== null;
}

/**
 * 分隔行的显示：只复用宿主已经提供的排版 token。
 *
 * - `--theme-editor-paragraph-spacing`（Desk/Web/uTools 默认 `1.25em`）是段落间距；
 * - 宿主未提供时回落到正文行高 `--theme-editor-line-height`，空行高度与旧显示一致；
 * - `em` 按该行继承的正文字号解析，不额外写字号；行高之外的几何（边框、底色、内边距）
 *   全部来自该行既有的引用/列表装饰，不做任何覆盖。
 */
export const PARAGRAPH_SEPARATOR_LINE_STYLE =
  "line-height: var(--theme-editor-paragraph-spacing, var(--theme-editor-line-height, 1.62));";

/**
 * 两种分隔行的行装饰是**模块常量**：每次重算只引用同一实例，不为每行新建 Decoration
 * （4000 段文档每次文档变化都会重算，重复分配是实打实的开销）。
 */
const PARAGRAPH_SEPARATOR_DECORATION = Decoration.line({
  attributes: {
    style: PARAGRAPH_SEPARATOR_LINE_STYLE,
    "data-md-paragraph-separator": "paragraph",
  },
});

const QUOTE_SEPARATOR_DECORATION = Decoration.line({
  attributes: {
    style: PARAGRAPH_SEPARATOR_LINE_STYLE,
    "data-md-paragraph-separator": "quote",
  },
});

function separatorDecoration(kind: ParagraphSeparatorKind): Decoration {
  return kind === "quote" ? QUOTE_SEPARATOR_DECORATION : PARAGRAPH_SEPARATOR_DECORATION;
}

/**
 * 折叠装饰：只算**视口内**的分隔行（`visibleRanges`），在文档变化 / 视口滚动 / 模式切换 /
 * 解析覆盖度变化时重算。视口外的行不渲染，因此不必为 4000 段文档的每次键入遍历全树。
 */
function buildSeparatorDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  if (state.field(editorModeField, false) === "source") {
    return Decoration.none;
  }
  const index = state.field(markdownRangeIndexField, false) ?? null;
  const seen = new Set<number>();
  const ranges: ReturnType<Decoration["range"]>[] = [];
  for (const visible of view.visibleRanges) {
    for (const separator of collectSeparators(state, index, visible)) {
      if (seen.has(separator.position)) {
        continue;
      }
      seen.add(separator.position);
      ranges.push(separatorDecoration(separator.kind).range(separator.position));
    }
  }
  if (ranges.length === 0) {
    return Decoration.none;
  }
  return Decoration.set(
    ranges.toSorted((left, right) => left.from - right.from),
    true,
  );
}

class SeparatorDecorationView {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = buildSeparatorDecorations(view);
  }

  update(update: ViewUpdate): void {
    const modeChanged =
      update.startState.field(editorModeField, false) !==
      update.state.field(editorModeField, false);
    const coverageChanged =
      update.startState.field(markdownRangeIndexField, false) !==
      update.state.field(markdownRangeIndexField, false);
    if (update.docChanged || update.viewportChanged || modeChanged || coverageChanged) {
      this.decorations = buildSeparatorDecorations(update.view);
    }
  }
}

const separatorDecorationPlugin = ViewPlugin.fromClass(SeparatorDecorationView, {
  decorations: (value) => value.decorations,
});

/**
 * 上下键跨过结构分隔行：相邻行为分隔行时，直接落到同方向的下一块内容行。
 *
 * 不依赖几何测量（行高 / 视口），因此折叠行（高度为段落间距）与任何浏览器都得到
 * 同一个落点：段首按 ↑ 落到上一段末行行末，段末按 ↓ 落到下一段首行行首；其余位置
 * 保留目标列（`goalColumn`），列超出时夹到行末。
 */
export function separatorVerticalTarget(
  state: EditorState,
  range: SelectionRange,
  nativeTarget: SelectionRange,
  direction: "backward" | "forward",
): SelectionRange | null {
  if (!range.empty) {
    return null;
  }
  const separatorLines = separatorLineSet(state);
  if (separatorLines.size === 0) {
    return null;
  }
  const forward = direction === "forward";
  const step = forward ? 1 : -1;
  const line = state.doc.lineAt(range.head);
  const nativeLine = state.doc.lineAt(nativeTarget.head);
  const nativeHit = separatorLines.has(nativeLine.from);
  const adjacentNumber = line.number + step;
  const adjacentLine =
    adjacentNumber >= 1 && adjacentNumber <= state.doc.lines
      ? state.doc.line(adjacentNumber)
      : null;
  const adjacentHit = adjacentLine !== null && separatorLines.has(adjacentLine.from);
  if (!nativeHit && !adjacentHit) {
    return null;
  }
  // 原生落点已经落在分隔行上时从它继续；否则从光标相邻的分隔行开始。
  let destinationNumber = nativeHit
    ? nativeLine.number
    : (adjacentLine as { number: number }).number;
  for (;;) {
    const candidate = state.doc.line(destinationNumber);
    if (!separatorLines.has(candidate.from)) {
      break;
    }
    const next = destinationNumber + step;
    if (next < 1 || next > state.doc.lines) {
      return null;
    }
    destinationNumber = next;
  }
  const destination = state.doc.line(destinationNumber);
  // 列号按**内容列**计算（引用 / 列表 marker 在所见即所得里隐藏，用户看到的行首是内容列）。
  const tree = ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
  const contentStart = (target: typeof line): number => {
    if (tree.length === 0) {
      return target.from;
    }
    const layers = buildLayers(state, tree, Math.min(target.to, target.from + 1));
    return lineContentStart(state, target, layers);
  };
  const caretContentStart = contentStart(line);
  const destinationContentStart = contentStart(destination);
  const goal = range.goalColumn ?? range.head - caretContentStart;
  const atBoundary = forward ? range.head === line.to : range.head === caretContentStart;
  if (atBoundary) {
    // 段首按 ↑ 落到上一段末行行末；段末按 ↓ 落到下一段首行行首（Typora 口径）。
    return EditorSelection.cursor(
      forward ? destinationContentStart : destination.to,
      undefined,
      undefined,
      forward ? 0 : destination.length,
    );
  }
  const maximum = Math.max(0, destination.length - (destinationContentStart - destination.from));
  const offset = Math.min(goal, maximum);
  return EditorSelection.cursor(destinationContentStart + offset, undefined, undefined, offset);
}

/** 整块专用块（代码 / 数学 / 指令 / MDX / Frontmatter / 兜底源码）的落点行记录。 */
const BLOCK_LANDING_KINDS: ReadonlySet<string> = new Set([
  "deferred-code",
  "code",
  "deferred-table",
  "table",
  "deferred-html",
  "html",
  "mdx-jsx",
  "directive",
  "block-math",
  "frontmatter",
  "raw-fallback",
  "thematic-break",
]);

/**
 * 该位置是否落在整块专用块的行上（表格 / 代码 / 数学 / 指令 / MDX / Frontmatter / 兜底源码）。
 *
 * 用于区分「落入块自身的落点语义」与「落入普通正文行」：前者的落点由该块决定
 * （单元格、块内可编辑位置、整块选中），后者用段落边界的行末 / 行首规则。
 */
export function isBlockLandingLine(state: EditorState, position: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return index
    .at(Math.max(0, Math.min(position, state.doc.length)))
    .some((record) => BLOCK_LANDING_KINDS.has(record.kind));
}

// ─────────────────────────────────────────────────────────────────────────────
// 折叠行不可落点：鼠标点击重定向 + 任何路径的选区吸附
// ─────────────────────────────────────────────────────────────────────────────

/** 行首前缀之后是否只剩空白（引用 `>` 行 / 裸空行）。 */
function isBlankishLineText(text: string): boolean {
  return /^[ \t>]*$/u.test(text);
}

/** 某一行的「真正内容起点」（引用 / 列表前缀之后）。 */
function contentStartOfLine(
  state: EditorState,
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>> | null,
  line: ReturnType<EditorState["doc"]["lineAt"]>,
): number {
  if (!tree || tree.length === 0) {
    return line.from;
  }
  const probe = Math.min(line.to, line.from + 1);
  return lineContentStart(state, line, buildLayers(state, tree, probe));
}

/** 当前状态已推进的解析树（`0` 预算：完成即复用，未完成退回快照，不强制长解析）。 */
function separatorTree(state: EditorState): ReturnType<typeof syntaxTree> | null {
  return ensureSyntaxTree(state, state.doc.length, 0) ?? syntaxTree(state);
}

/**
 * 折叠行两侧的「最近段边界」：上半 → 上一段末行行末，下半 → 下一段首行行首。
 *
 * 只跨过连续的空白行（手写空行 / 更外层的引用空行），落到真正的内容行；
 * 引用 / 列表前缀在所见即所得里不可见，因此下方落点用**内容起点**。
 */
export function separatorBoundaryTarget(
  state: EditorState,
  separatorStart: number,
  side: "above" | "below",
): number {
  const line = state.doc.lineAt(separatorStart);
  const tree = separatorTree(state);
  if (side === "above") {
    let number = line.number - 1;
    while (number >= 1 && isBlankishLineText(state.doc.line(number).text)) {
      number -= 1;
    }
    return number >= 1 ? state.doc.line(number).to : line.from;
  }
  let number = line.number + 1;
  while (number <= state.doc.lines && isBlankishLineText(state.doc.line(number).text)) {
    number += 1;
  }
  if (number > state.doc.lines) {
    // 文末分隔行：下方没有内容行时落到文档末尾（文档自带的那条空行，仍可停靠）。
    return state.doc.length;
  }
  return contentStartOfLine(state, tree, state.doc.line(number));
}

/**
 * 光标吸附：落在折叠行上的**空光标**吸附到最近段边界；非空选区只吸附「正在长大的」一端。
 *
 * - 空光标（`range.empty`）：一律吸附。`bias` 由调用方按**移动方向**给出（向后 → 上一段末，
 *   向前 → 下一段首），避免「→ 落到折叠行又被弹回」；程序化 `setSelection` 等无方向路径
 *   默认取上方段末。
 * - 非空选区：端点允许停在折叠行上（拖拽 / Shift+方向键跨过分隔行时本来就会短暂落上去，
 *   一律吸附会与拖拽互相打架、甚至自激）。只有「向外扩展」的那一端会跳过折叠行
 *   （`previous` 里同一序号的范围用来判断是长大还是收缩）；收缩方向保持原生落点，
 *   因此「Shift+↑ 后再 Shift+↓」不会把选区塌成光标。
 */
export function snapSelectionOffSeparators(
  state: EditorState,
  selection: EditorSelection = state.selection,
  bias: "above" | "below" = "above",
  previous?: EditorSelection,
): EditorSelection | null {
  if (state.field(editorModeField, false) === "source") {
    return null;
  }
  const ranges = selection.ranges;
  // 快路径：落点行不是空白行时不可能命中折叠行，避免每次都做结构遍历。
  const candidates = ranges.flatMap((range) => [range.anchor, range.head]);
  if (!candidates.some((position) => isBlankishLineText(state.doc.lineAt(position).text))) {
    return null;
  }
  const separatorLines = separatorLineSet(state);
  if (separatorLines.size === 0) {
    return null;
  }
  const snap = (position: number, side: "above" | "below"): number => {
    const line = state.doc.lineAt(position);
    return separatorLines.has(line.from)
      ? separatorBoundaryTarget(state, line.from, side)
      : position;
  };
  let changed = false;
  const next = ranges.map((range, index) => {
    // 非空选区：只吸附「正在长大的」那一端（Shift+方向键向外扩展时跳过折叠行）；
    // 收缩方向的端点允许停在折叠行上 —— 拖拽 / Shift+↑ 后再 Shift+↓ 不会被打断或塌陷。
    if (!range.empty) {
      const old = previous?.ranges[index];
      const growing = old
        ? Math.abs(range.head - range.anchor) > Math.abs(old.head - old.anchor)
        : false;
      if (!growing) {
        return range;
      }
      const side = old && range.head < old.head ? "above" : "below";
      const head = snap(range.head, side);
      if (head === range.head) {
        return range;
      }
      changed = true;
      return EditorSelection.range(range.anchor, head, range.goalColumn);
    }
    const head = snap(range.head, bias);
    if (head === range.head) {
      return range;
    }
    changed = true;
    return EditorSelection.cursor(head, range.assoc, undefined, range.goalColumn);
  });
  return changed ? EditorSelection.create(next, selection.mainIndex) : null;
}

/**
 * 视图 dispatch 收口处的同步吸附：**文档未变**的选区事务（方向键 / PageUp·PageDown /
 * Shift+↑↓ / 鼠标点击 / 程序化 setSelection / 撤销重做恢复的选区）在提交前就把落在
 * 折叠行上的空选区重排到最近段边界。
 *
 * 文档变化的事务不在这里处理（需要新文档的语法树才能精确判定），由
 * `ParagraphSeparatorSelectionGuard` 在微任务里用最终状态补齐 —— 微任务先于下一个
 * 输入事件执行，所以键入 / 退格 / 粘贴永远发生在有效落点上。
 */
export const separatorSelectionFilter: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (transaction.docChanged || !transaction.selection) {
      return transaction;
    }
    // 方向键 / Shift+方向键 / PageUp·PageDown：按移动方向吸附，避免「→ 落到上方又被弹回」
    // 形成按键陷阱；程序化 setSelection 无方向时用上方段末。
    const before = transaction.startState.selection.main.head;
    const after = transaction.newSelection.main.head;
    const bias = after > before ? "below" : "above";
    const fixed = snapSelectionOffSeparators(
      transaction.startState,
      transaction.newSelection,
      bias,
      transaction.startState.selection,
    );
    if (!fixed) {
      return transaction;
    }
    // 重建事务时把原事务的注解**全量**带过去（Transaction 的公开 API 只能按类型查，
    // `annotations` 是它内部保存的完整数组；选区事务不进历史，这里只做无损搬运）。
    const annotations =
      (
        transaction as unknown as {
          readonly annotations?: readonly Annotation<unknown>[];
        }
      ).annotations ?? [];
    return {
      selection: fixed,
      effects: transaction.effects,
      annotations: [...annotations],
      scrollIntoView: transaction.scrollIntoView,
    };
  },
);

/**
 * 正在按下鼠标的视图：拖动过程中 CM 会按指针位置不断重置选区，此时**不能**由微任务
 * 吸附（会被指针立刻改回去，形成 dispatch 自激）。改为 mouseup 之后再吸附一次。
 */
const pointerDownViews = new WeakSet<EditorView>();

function eventDocument(view: EditorView): Document | null {
  return view.dom.ownerDocument ?? null;
}

/** 折叠行上的鼠标按下：重定向到最近段边界并阻止默认落点（含双击 / 三击）。 */
class ParagraphSeparatorClickBridge {
  readonly #view: EditorView;
  readonly #listener: (event: MouseEvent) => void;

  constructor(view: EditorView) {
    this.#view = view;
    this.#listener = (event) => this.#handle(event);
    // capture 阶段：抢在 CodeMirror 自己的 mousedown（bubble）之前，
    // 拖拽 / 双击 / 三击都不会以折叠行为锚点。
    view.contentDOM.addEventListener("mousedown", this.#listener, { capture: true });
  }

  destroy(): void {
    this.#view.contentDOM.removeEventListener("mousedown", this.#listener, { capture: true });
  }

  #handle(event: MouseEvent): void {
    const view = this.#view;
    if (event.button !== 0) {
      return;
    }
    pointerDownViews.add(view);
    if (view.state.field(editorModeField, false) === "source") {
      return;
    }
    const element = (event.target as Element | null)?.closest?.(".cm-line") ?? null;
    if (!element?.hasAttribute("data-md-paragraph-separator")) {
      return;
    }
    const rect = element.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom) {
      return;
    }
    // 折叠行上没有可选内容：按下即重定向到段边界并 preventDefault，**不接管**
    // 「从折叠行上起拖」这条路径（它本来就没有可拖的锚点）。从正文起拖、跨过折叠行
    // 的拖拽完全不受影响：这里只拦 mousedown 命中的正好是折叠行行框的情况。
    const lineStart = this.#lineStart(element, rect);
    if (lineStart === null) {
      return;
    }
    const position = separatorBoundaryTarget(
      view.state,
      lineStart,
      event.clientY < rect.top + rect.height / 2 ? "above" : "below",
    );
    event.preventDefault();
    event.stopPropagation();
    const { state } = view;
    const main = state.selection.main;
    const range = event.shiftKey
      ? EditorSelection.range(main.anchor, position, main.goalColumn)
      : EditorSelection.cursor(position);
    const ranges = state.selection.ranges.slice();
    ranges[state.selection.mainIndex] = range;
    view.dispatch(
      state.update({
        selection: EditorSelection.create(ranges, state.selection.mainIndex),
        annotations: Transaction.addToHistory.of(false),
        userEvent: "select.pointer",
        scrollIntoView: true,
      }),
    );
    view.focus();
  }

  /** 折叠行的行首位置：优先用 DOM 位置换算，失败时退回坐标命中。 */
  #lineStart(element: Element, rect: DOMRect): number | null {
    const { state } = this.#view;
    try {
      const position = this.#view.posAtDOM(element, 0);
      const line = state.doc.lineAt(position);
      if (separatorAt(state, line.from)) {
        return line.from;
      }
    } catch {
      // 落在视图外 / 特殊节点：退回坐标换算。
    }
    const position = this.#view.posAtCoords({ x: rect.left + 1, y: rect.top + 1 });
    if (position === null) {
      return null;
    }
    const line = state.doc.lineAt(position);
    return separatorAt(state, line.from) ? line.from : null;
  }
}

const paragraphSeparatorClickPlugin = ViewPlugin.fromClass(ParagraphSeparatorClickBridge);

/**
 * 选区兜底吸附：每次选区变化 / 文档变化后（微任务里）检查一次，把落在折叠行上的落点
 * 吸附到最近段边界。微任务在下一个输入事件之前执行，因此键入 / 退格 / 粘贴永远在
 * 吸附后的有效落点上发生，不会改动段落结构。
 */
class ParagraphSeparatorSelectionGuard {
  readonly #view: EditorView;
  readonly #onMouseUp: () => void;
  #scheduled = false;
  #destroyed = false;

  constructor(view: EditorView) {
    this.#view = view;
    this.#onMouseUp = () => {
      pointerDownViews.delete(view);
      this.#schedule();
    };
    eventDocument(view)?.addEventListener("mouseup", this.#onMouseUp, true);
    this.#schedule();
  }

  update(update: ViewUpdate): void {
    if (update.selectionSet || update.docChanged) {
      this.#schedule();
    }
  }

  destroy(): void {
    this.#destroyed = true;
    eventDocument(this.#view)?.removeEventListener("mouseup", this.#onMouseUp, true);
  }

  #schedule(): void {
    if (this.#scheduled || this.#destroyed) {
      return;
    }
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (this.#destroyed) {
        return;
      }
      // 拖动中：落点由指针决定，等 mouseup 后再吸附（否则 dispatch 会被指针立刻改回）。
      if (pointerDownViews.has(this.#view)) {
        return;
      }
      const state = this.#view.state;
      const fixed = snapSelectionOffSeparators(state);
      if (!fixed) {
        return;
      }
      this.#view.dispatch(
        state.update({
          selection: fixed,
          annotations: Transaction.addToHistory.of(false),
          userEvent: "select",
        }),
      );
    });
  }
}

const paragraphSeparatorSelectionGuard = ViewPlugin.fromClass(ParagraphSeparatorSelectionGuard);

/** 完整扩展：结构分隔行的折叠显示 + 折叠行不可落点（鼠标点击重定向 + 选区兜底吸附）。 */
export const paragraphSeparatorExtension: Extension = [
  separatorDecorationPlugin,
  separatorSelectionFilter,
  paragraphSeparatorClickPlugin,
  paragraphSeparatorSelectionGuard,
];
