/**
 * @file prose-block.ts
 * @description 顶层普通正文段（top-level prose paragraph）的**结构判定**唯一口径。
 *
 * ## 为什么要独立一层
 *
 * 「Enter 分段」「段距折叠」「分隔行不可停靠」三件事必须对「什么是顶层正文段」「哪一条空行
 * 承担段落分隔」给出**同一个**答案。任何一处按行形状（空行紧跟正文）或按本次命令身份去猜，
 * 都会在旧文档、代码块、列表、引用里漂移出第二套规则。因此这里只做纯结构判定：
 *
 * - 块归属来自 Lezer Markdown 语法树的 **`Document` 直接子块**（顶层），不看字符形状；
 * - 「承接分隔的空行」= 两个相邻顶层正文段之间间隙里的**第一条**空行 —— 只有一条空行是
 *   结构，其余都是用户手按出来的可停靠空行（见 `prose-separator.ts`）；
 * - 字面块（代码 / 表格 / HTML / MDX / Frontmatter / 指令 / 数学 / 兜底源码 / 引用定义）
 *   由 range-index 记录兜底排除：那里的空行是内容，不是段落分隔。
 *
 * ## 边界（本项只覆盖这些，其余保持各自既有行为）
 *
 * 只认 `Document → Paragraph`。引用（`Blockquote`）、列表项（`ListItem` / `Task`）、标题
 * （`ATXHeading*` / `SetextHeading*`）、表格、代码块、MDX / HTML 面板、Frontmatter、
 * 分割线、源码模式全部**不是**本模块的正文段，调用方一律拿到 `null` 并交回既有路径。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { pendingProseHardBreak } from "./prose-hard-break.ts";

/**
 * 字面块 / 专有块的 range-index 记录种类。
 *
 * 这些块的空行是**内容**（围栏代码里的空行、Frontmatter 的 YAML 空行、HTML 块里的空行），
 * 既不能折成段距，Enter 也不能把它们切段。
 */
export const PROSE_LITERAL_RECORD_KINDS: ReadonlySet<string> = new Set([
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
  // 分割线是单行块：光标停在这一行上时不是「段内」，Enter 交回既有键位。
  "thematic-break",
]);

/**
 * 容器节点里**不是块**的子节点（marker / 行内片段）。
 *
 * `Document` 的直接子节点都是块，这里只为防御插件给容器补的 marker 子节点被当成「一个块」，
 * 从而让间隙两侧判定失真。
 */
const NON_BLOCK_CHILD_NAMES: ReadonlySet<string> = new Set([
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

/** 该子节点是否是一个「块」（参与块间隔计算）。 */
export function isBlockChild(node: SyntaxNode): boolean {
  return !NON_BLOCK_CHILD_NAMES.has(node.name);
}

/**
 * 解析到 `pos` 为止的语法树。
 *
 * `ensureSyntaxTree(..., 0)` 的 0 预算语义：**已经解析过就直接复用；没解析到就立刻交回**，
 * 绝不在这里强制长解析（正文键入的同步路径上不允许新增全文解析）。树没覆盖到目标位置时
 * 返回 `null`，调用方按「不知道 → 不接管」处理（安全侧）。
 */
export function syntaxTreeUpTo(state: EditorState, pos: number): Tree | null {
  if (state.doc.length === 0) {
    return null;
  }
  const need = Math.min(state.doc.length, Math.max(1, pos + 1));
  const tree = ensureSyntaxTree(state, need, 0) ?? syntaxTree(state);
  return tree.length >= need ? tree : null;
}

/**
 * `pos` 所在（或紧贴）的**顶层块**：`Document` 的直接子块。
 *
 * 两侧解析：块首（`pos === block.from`）用 `-1` 会退回 `Document`（块边界的既有解析行为），
 * 因此先试 `-1`，拿不到顶层块再试 `+1`。光标落在段尾（`pos === block.to`）时 `+1` 会越到
 * 下一个块，所以 `-1` 必须优先。
 */
export function topLevelBlockAt(tree: Tree, pos: number): SyntaxNode | null {
  const clamped = Math.max(0, Math.min(pos, tree.length));
  for (const side of [-1, 1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(clamped, side);
    while (node && node.parent && node.parent.name !== "Document") {
      node = node.parent;
    }
    if (
      node &&
      node.name !== "Document" &&
      isBlockChild(node) &&
      node.from <= clamped &&
      node.to >= clamped
    ) {
      return node;
    }
  }
  return null;
}

/** 该位置是否落在字面块 / 专有块里（代码、表格、HTML、MDX、Frontmatter…）。 */
export function insideLiteralRecord(state: EditorState, pos: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  const at = Math.max(0, Math.min(pos, state.doc.length));
  return index.at(at).some((record) => PROSE_LITERAL_RECORD_KINDS.has(record.kind));
}

/** 行内容是否为空（只有空白）—— 顶层正文里这就是一条空行。 */
export function isBlankLineText(text: string): boolean {
  return text.trim().length === 0;
}

/**
 * 光标是否正好夹在**硬换行的反斜杠与换行之间**（`A\` + 换行 + `B` 里反斜杠之后那一格）。
 *
 * 语法树把这个组合解析成行内 `HardBreak`，range-index 也给它一条 `raw-fallback` 记录（它确实
 * 按原文显示）。这条记录会命中「字面块」判定，但这里不是块级字面块：段落照样可以在这里分段，
 * 且字节与原生 Enter 完全一致（换行已经存在，只补另一条）—— 2026-12 修复：此前这种位置会
 * 退回原生换行，原生落点又把光标停在分隔空行上、被不可停靠规则吸回上一行末尾。
 *
 * 只放行真正贴着硬换行反斜杠的这一侧：紧贴反斜杠之前、以及非硬换行（`\\` 转义）的位置保持
 * 既有路径，不改任何其他硬换行规则。
 */
function caretBetweenHardBreakEscape(state: EditorState, pos: number, tree: Tree): boolean {
  const lineBreak = state.lineBreak;
  if (pos <= 0 || pos + lineBreak.length > state.doc.length) {
    return false;
  }
  if (state.sliceDoc(pos - 1, pos) !== "\\") {
    return false;
  }
  if (state.sliceDoc(pos, pos + lineBreak.length) !== lineBreak) {
    return false;
  }
  const innermost = tree.resolveInner(pos, -1);
  return innermost.name === "HardBreak" || innermost.parent?.name === "HardBreak";
}

/** 一个顶层普通正文段（`Document` 的直接 `Paragraph` 子块）。 */
export interface ProseParagraph {
  readonly node: SyntaxNode;
  readonly from: number;
  readonly to: number;
}

/**
 * 光标位置所在的顶层普通正文段；不在其中（源码模式 / 引用 / 列表 / 标题 / 字面块 / 空行 /
 * 未解析）时返回 `null`，调用方必须交回既有键位。
 */
export function proseParagraphAt(state: EditorState, pos: number): ProseParagraph | null {
  if (state.field(editorModeField, false) === "source") {
    return null;
  }
  if (isBlankLineText(state.doc.lineAt(pos).text)) {
    return null;
  }
  const literal = insideLiteralRecord(state, pos);
  const tree = syntaxTreeUpTo(state, pos);
  if (!tree) {
    return null;
  }
  // 字面块（代码 / 表格 / HTML / MDX / Frontmatter…）里 Enter 不得切段；唯一例外是光标正
  // 夹在硬换行的反斜杠与换行之间（见 `caretBetweenHardBreakEscape`）。
  if (literal && !caretBetweenHardBreakEscape(state, pos, tree)) {
    return null;
  }
  const block = topLevelBlockAt(tree, pos);
  if (!block || block.name !== "Paragraph") {
    return null;
  }
  return { node: block, from: block.from, to: block.to };
}

/** 从 `number` 起（含）的第一条非空行的行号；到文末都没有时返回 `null`。 */
export function nextNonBlankLineNumber(state: EditorState, number: number): number | null {
  for (let current = number; current <= state.doc.lines; current += 1) {
    if (!isBlankLineText(state.doc.line(current).text)) {
      return current;
    }
  }
  return null;
}

/**
 * 该行是否是**承担段落分隔的结构空行**：两个相邻顶层正文段之间间隙里的第一条空行。
 *
 * 判定全部是局部查询（相邻两三行 + 语法树 resolve），不做全文扫描，因此可以安全地按视口
 * 逐行调用（见 `prose-separator.ts` 的装饰插件）。
 *
 * 允许的两种落点：
 * - 两条顶层正文段之间的第一条空行；
 * - 文末正文段之后的第一条空行（Enter 在文末新建空段时，它的段后分隔还没有下一段）。
 *
 * 其余一律不算：间隙里的第二条及以后（用户手写空行）、代码 / 表格 / 引用 / 列表内部、
 * 标题与段落之间（标题有自己的段前留白，不能改它的几何）、源码模式。
 */
export function isProseSeparatorLine(state: EditorState, lineNumber: number): boolean {
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  const doc = state.doc;
  if (lineNumber < 2 || lineNumber > doc.lines) {
    return false;
  }
  const line = doc.line(lineNumber);
  if (!isBlankLineText(line.text)) {
    return false;
  }
  // 文末那条「零长度幽灵行」本身就是可编辑落点（Enter 新建的空段），永远不折。
  if (line.from === doc.length) {
    return false;
  }
  // Shift+Enter 刚写下的裸硬换行还挂着「待确认边界」时，它下面那一行是**续写落点**：
  // 反斜杠确认后正文就写在这一行，它不是承担段落结构分隔的空行。
  // 折掉它会把光标吸附回上一段末，#364「先裸换行后补标记」的续写就会并回上一行，
  // 所以待确认期间一律不折（确认成内容行后它本来就不再是空行，折叠语义自然恢复）。
  const pendingBreak = pendingProseHardBreak(state);
  if (pendingBreak && pendingBreak.newline + 1 === line.from) {
    return false;
  }
  const previous = doc.line(lineNumber - 1);
  // 只折间隙的**第一条**空行：它上方必须是正文行，否则就是用户手按出来的可停靠空行。
  if (isBlankLineText(previous.text)) {
    return false;
  }
  if (insideLiteralRecord(state, line.from)) {
    return false;
  }
  const nextNumber = nextNonBlankLineNumber(state, lineNumber + 1);
  const tree = syntaxTreeUpTo(state, nextNumber === null ? line.from : doc.line(nextNumber).from);
  if (!tree) {
    return false;
  }
  const above = topLevelBlockAt(tree, previous.to);
  if (!above || above.name !== "Paragraph") {
    return false;
  }
  if (nextNumber === null) {
    // 文末：Enter 新建空段的段后分隔（还没有下一段），保留折叠语义。
    return true;
  }
  const below = topLevelBlockAt(tree, doc.line(nextNumber).from);
  return below?.name === "Paragraph";
}

/**
 * 折叠行两侧的最近落点：上方 → 上一段末行行末；下方 → 下一段首行行首。
 *
 * 只跨过连续的空行（手写空行 / 更靠外的空白），落到真正的内容行；文末没有内容行时落到
 * 文档末尾（文档自带的那条空行仍可停靠）。
 */
export function proseSeparatorTarget(
  state: EditorState,
  lineFrom: number,
  side: "above" | "below",
): number {
  const line = state.doc.lineAt(lineFrom);
  if (side === "above") {
    let number = line.number - 1;
    while (number >= 1 && isBlankLineText(state.doc.line(number).text)) {
      number -= 1;
    }
    return number >= 1 ? state.doc.line(number).to : 0;
  }
  let number = line.number + 1;
  while (number <= state.doc.lines && isBlankLineText(state.doc.line(number).text)) {
    number += 1;
  }
  return number > state.doc.lines ? state.doc.length : state.doc.line(number).from;
}
