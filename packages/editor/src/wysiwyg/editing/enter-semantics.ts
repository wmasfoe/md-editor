/**
 * @file enter-semantics.ts
 * @description WYSIWYG 下 Enter / Shift+Enter 的统一块级语义（正文、引用、列表、任务、标题）。
 *
 * ## 为什么需要独立于 `@codemirror/lang-markdown` 的默认命令
 *
 * 上游 `insertNewlineContinueMarkup` 只做「行末续写容器前缀」：段落行末 Enter 写一个换行
 * （软换行），不会生成 CommonMark 的段落分隔空行，光标不在行末时直接放弃。本编辑器需要
 * Typora 式语义（源码必须合法、可被 CommonMark / GFM 解析）：
 *
 * | 场景 | Enter | Shift+Enter |
 * | --- | --- | --- |
 * | 普通正文 | 两个段落：光标处写空行分隔 | 同段硬换行：`甲\` / 换行 / `乙`（CommonMark 硬换行） |
 * | 引用内段落 | 同引用新段落：`> 甲` / `>` / `> 乙` | 同引用同段硬换行：`> 甲\` / `> 乙` |
 * | 引用内空行 | 退出一层引用；外层仍是引用时只退一层 | 同 Enter |
 * | 列表 / 任务项 | 同级新项（保留 marker 类型、有序编号、未勾选 task、子块归属） | 同项内硬换行（缩进到真正内容起始列） |
 * | 空列表项 | 退出一级（嵌套→父级空项；顶层→空行 + 必要分隔空行） | 同项内硬换行 |
 * | ATX 标题 | 结束标题进入正文 | 同 Enter（ATX 不能承载物理换行） |
 * | Setext 标题 | 结束标题，下划线留在标题末行 | 内容行内软换行；末行末尾等同 Enter |
 * | 围栏 / 缩进代码 | 字面换行（交给 code-block 命令，保留自动缩进） | 同 Enter |
 * | 表格 | 落到下一单元格（widget 负责） | 单元格内 `<br>`（widget 负责） |
 * | HTML / MDX / Frontmatter / 脚注 / 分隔线 | 不放行（保护既有专用键） | 同 Enter |
 *
 * ## 结构来源
 *
 * - 容器与叶子块来自 Lezer 语法树：`Blockquote` / `ListItem` / `Task` / `Paragraph` /
 *   `ATXHeadingN` / `SetextHeadingN` 节点给出精确的 marker 与内容起始列。
 * - 「不可分段」的字面块与专有块来自 range-index 记录（frontmatter / 代码 / 表格 / HTML /
 *   MDX / 指令 / 分隔线 / 脚注）：这些块由投影层或插件接管，Enter 不得把它们切开。
 *
 * ## 不变量
 *
 * 1. **单事务**：一次 Enter 的全部改动（分隔行、新容器 marker、被移动的尾文本）与选区在
 *    同一个 transaction 内完成 —— 一次撤销即可整体回退。
 * 2. **按真正内容列缩进**：续行缩进由容器的内容起始列决定（跨 `9.` → `10.` 的宽度变化、
 *    tab、嵌套、引用/列表互嵌共用同一套列计算），不按 marker 字符数猜。
 * 3. **不改写无关行**：只触碰光标所在叶子块与本次新生成的容器行；既有 lazy continuation
 *    行不会因本次编辑被重写。
 * 4. **源码模式不介入**：源码模式直接编辑原文，这里返回 null 交回原生换行。
 */

import { ensureSyntaxTree } from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import {
  ChangeSet,
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
  type StateEffect,
  type Transaction,
} from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import {
  caretRestsOnVirtualTrailingLine,
  needsVirtualTrailingLine,
} from "./virtual-trailing-line.ts";
import { virtualTrailingLineActiveField } from "../state/types.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import {
  hardBreakInsert,
  hardBreakMark,
  markHardBreaksEffect,
  trailingHardBreakBackslash,
} from "./hard-break.ts";
import { ENTER_PROTECTED_RECORD_KINDS } from "./literal-records.ts";
import { renumberFollowingSiblings } from "./list-renumber.ts";
import {
  simplePlan,
  withExtraDeletions,
  type BlockEnterPlan,
  type EnterContext,
} from "./enter-plan.ts";
import { exitToOuterLine, planQuoteExit } from "./quote-exit.ts";
import {
  buildLayers,
  composePrefix,
  continuationPrefix,
  headingContentStart,
  innermostLeaf,
  isBlankContentLine,
  lineContentStart,
  type ContainerLayer,
} from "./block-prefix.ts";
import { separatorLineSet } from "./paragraph-separator.ts";
import { markPendingSeparatorsEffect, pendingSeparatorMark } from "./separator-pending.ts";

/**
 * Enter（`"paragraph"`）与 Shift+Enter（`"soft"`）的统一入口。
 *
 * 返回 null 表示「不接管」：源码模式、非空选区（原子选中 / 选区编辑）、组合输入、
 * 无 range-index、字面块（frontmatter / 代码 / 表格 / HTML / MDX / 指令 / 分隔线 / 脚注）
 * 都交回既有键位与默认换行。
 */
export function blockEnterPlan(
  state: EditorState,
  range: SelectionRange,
  mode: "paragraph" | "soft",
): BlockEnterPlan | null {
  if (!range.empty) {
    return null;
  }
  if (state.field(editorModeField, false) === "source") {
    return null;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return null;
  }
  const pos = range.head;
  if (index.at(pos).some((record) => ENTER_PROTECTED_RECORD_KINDS.has(record.kind))) {
    return null;
  }
  // 文末虚拟行（合成行）上真正激活的 Enter 交回既有 VTL 命令（零污染 / 原子退出）。
  // 只有「合成行 + 已激活 + 唯一空光标 + 未物化」才算；真实尾随空行、普通正文末尾、
  // 手动把标志设为 true 的普通段落都不拦（仍走正常新段语义）。
  if (
    state.field(virtualTrailingLineActiveField, false) === true &&
    state.selection.ranges.length === 1 &&
    state.selection.main.empty &&
    state.selection.main.head === state.doc.length &&
    state.doc.length > 0 &&
    state.doc.lineAt(state.doc.length).from !== state.doc.length &&
    needsVirtualTrailingLine(state) &&
    caretRestsOnVirtualTrailingLine(state)
  ) {
    return null;
  }
  // 不在这里做长同步解析：range-index 在每次文档变化时已把解析上下文推进到全文。
  // 0ms 预算 = 「已解析就直接复用；未解析（慢文档/冷启动）立即交回原生换行」。
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, pos + 1), 0);
  if (!tree) {
    return null;
  }
  const context = resolveEnterContext(state, tree, pos);
  if (!context) {
    return null;
  }
  const leafName = context.leaf?.name ?? "";
  if (leafName === "FencedCode" || leafName === "CodeBlock") {
    return null;
  }
  if (leafName.startsWith("ATXHeading") || leafName.startsWith("SetextHeading")) {
    return planHeadingEnter(state, context, mode);
  }
  if (isItemLike(context.layers[context.layers.length - 1])) {
    return planListItemEnter(state, context, mode);
  }
  return planParagraphEnter(state, context, mode);
}

/** 在同一个事务里应用计划（授权 WYSIWYG 结构改动 + 单次撤销单位）。 */
export function dispatchBlockEnterPlan(
  state: EditorState,
  dispatch: (transaction: Transaction) => void,
  plan: BlockEnterPlan,
): void {
  const effects: StateEffect<unknown>[] = [];
  if (plan.hardBreaks && plan.hardBreaks.length > 0) {
    effects.push(markHardBreaksEffect.of(plan.hardBreaks));
  }
  if (plan.pendingSeparators && plan.pendingSeparators.length > 0) {
    // 临时分隔行的坐标是 Enter 前的行首偏移：用本条事务的 ChangeSet 映射到 Enter 之后。
    const changes = ChangeSet.of(plan.changes, state.doc.length);
    effects.push(
      markPendingSeparatorsEffect.of(
        plan.pendingSeparators.map((source) =>
          pendingSeparatorMark(changes.mapPos(source.position, 1), source.depth),
        ),
      ),
    );
  }
  dispatch(
    state.update({
      changes: plan.changes,
      selection: plan.selection,
      effects: effects.length > 0 ? effects : undefined,
      annotations: [
        authorizeWysiwygProtectedChange.of(true),
        // 每次结构 Enter 是独立的撤销项：连续 Enter 不会被 history 合并成一个事件，
        // 撤销一次 Exit 就能恢复它之前的引用/列表结构与分隔行装饰。
        isolateHistory.of("full"),
      ],
      userEvent: plan.userEvent,
      scrollIntoView: true,
    }),
  );
}

function isItemLike(layer: ContainerLayer | undefined): layer is ContainerLayer {
  return layer?.kind === "item" || layer?.kind === "task";
}

function resolveEnterContext(
  state: EditorState,
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>>,
  pos: number,
): EnterContext {
  const line = state.doc.lineAt(pos);
  const layers = buildLayers(state, tree, pos);
  const leaf = innermostLeaf(tree, pos);
  const contentStart = headingContentStart(state, leaf) ?? lineContentStart(state, line, layers);
  return { pos, line, layers, leaf, contentStart };
}

// ─────────────────────────────────────────────────────────────────────────────
// 段落 / 引用
// ─────────────────────────────────────────────────────────────────────────────

function planParagraphEnter(
  state: EditorState,
  context: EnterContext,
  mode: "paragraph" | "soft",
): BlockEnterPlan {
  const { line, layers, contentStart } = context;
  const lineBreak = state.lineBreak;
  const insertAt = clampSplitPos(context);
  const content = state.sliceDoc(contentStart, line.to);

  if (mode === "soft") {
    // 空段落行：Shift+Enter 与 Enter 一致（新增一个空行），不写硬换行标记。
    if (content.trim().length === 0) {
      return simplePlan(insertAt, `${lineBreak}${continuationPrefix(layers)}`);
    }
    return planSoftLineBreak(state, context, insertAt);
  }

  if (content.trim().length === 0) {
    const quote = lastQuoteAtEmptyLineEnd(state, context);
    if (quote) {
      return planQuoteExit(state, context, quote);
    }
    // 空段落行上方若是本行段尾的硬换行，则回收那个反斜杠：段落在这里结束，
    // 硬换行已由段落分隔取代，不留下字面 `\`（导出保真）。
    const dangling = trailingHardBreakBackslash(state, line.number - 1);
    return withExtraDeletions(
      state,
      simplePlan(insertAt, `${lineBreak}${continuationPrefix(layers)}`),
      dangling === null ? [] : [dangling],
    );
  }

  const gap = composePrefix(layers, [], { trimTrailing: true });
  const prefix = continuationPrefix(layers);
  const separatorInsert =
    gap.length > 0 ? `${lineBreak}${gap}${lineBreak}${prefix}` : `${lineBreak}${lineBreak}`;
  // 光标停在段末硬换行处（End / 点击行尾）：把「反斜杠 + 换行」整体替换成段落分隔，
  // 反斜杠不会残留成字面字符，下一段首字符也不会被它转义。
  const trailing = trailingHardBreakBackslash(state, line.number);
  if (
    trailing !== null &&
    insertAt >= trailing &&
    state.sliceDoc(trailing + 1, trailing + 1 + lineBreak.length) === lineBreak &&
    line.number < state.doc.lines
  ) {
    // 一并删掉下一行不可见的容器前缀（引用 `> ` / 懒续行的行首空白），前缀由插入文本重建。
    const nextLine = state.doc.line(line.number + 1);
    const prefixLength = contentStart - line.from;
    const nextPrefix = state.sliceDoc(nextLine.from, nextLine.from + prefixLength);
    const nextContentStart = /^[ \t>]*$/u.test(nextPrefix)
      ? nextLine.from + prefixLength
      : nextLine.from;
    const to = Math.max(trailing + 1 + lineBreak.length, nextContentStart);
    return {
      changes: { from: trailing, to, insert: separatorInsert },
      selection: EditorSelection.single(trailing + separatorInsert.length),
      userEvent: "input.insertLine",
    };
  }
  return {
    changes: { from: insertAt, insert: separatorInsert },
    selection: EditorSelection.single(insertAt + separatorInsert.length),
    userEvent: "input.insertLine",
    // Enter 在段末新建空段：紧随其后的既有分隔行会被解析器并进同一段间隙（见
    // separator-pending.ts）。把它的来源记进本次事务，键入首字前后行框保持稳定。
    ...pendingSeparatorsFor(state, context, insertAt),
  };
}

/**
 * 记录「Enter 之前紧邻本段的结构分隔行」，让它在 Enter 之后（新空段之后）继续按分隔行渲染。
 *
 * 只有同时满足以下条件才记录（折叠范围不扩大）：
 *
 * - 新段仍是空段：插入点到行末只剩空白（行中分段会直接产生一个新块，间隙已被拆开）；
 * - 下一行就是本容器的结构分隔行（`separatorLineSet`，与显示 / 导航同一来源），
 *   文末空段 / 没有既有分隔时不记录；
 * - 分隔行与光标行**同容器前缀**（引用层数相等）：跨容器不接管。
 */
function pendingSeparatorsFor(
  state: EditorState,
  context: EnterContext,
  insertAt: number,
): Pick<BlockEnterPlan, "pendingSeparators"> {
  if (state.sliceDoc(insertAt, context.line.to).trim().length > 0) {
    return {};
  }
  if (context.line.number >= state.doc.lines) {
    return {};
  }
  const separatorStart = context.line.to + state.lineBreak.length;
  if (!separatorLineSet(state).has(separatorStart)) {
    return {};
  }
  const depth = context.layers.filter((layer) => layer.kind === "quote").length;
  const separatorLine = state.doc.lineAt(separatorStart);
  if (!isBlankContentLine(separatorLine.text, depth)) {
    return {};
  }
  return { pendingSeparators: [{ position: separatorStart, depth }] };
}

/**
 * Shift+Enter：在正文里写 CommonMark 硬换行（`\` + 换行 + 续行前缀）。
 *
 * 光标在行末且同一段落已有续行时，**不新增换行**：只把已有的软换行升级成硬换行，
 * 光标落到下一行内容起点。否则插入反斜杠 + 换行，续行前缀按真正内容列缩进。
 */
function planSoftLineBreak(
  state: EditorState,
  context: EnterContext,
  insertAt: number,
): BlockEnterPlan {
  const { line, layers, leaf, contentStart } = context;
  const lineBreak = state.lineBreak;
  const continues = leaf ? leaf.to > line.to : false;
  // 行尾已经带硬换行标记（光标可能停在标记之后，例如按 End）：新换行必须插在标记之前，
  // 否则会写成 `\` + 换行（反斜杠被转义、硬换行丢失）。
  const trailing = trailingHardBreakBackslash(state, line.number);
  if (trailing !== null && insertAt > trailing) {
    return simplePlan(trailing, hardBreakInsert(lineBreak, continuationPrefix(layers)), [
      hardBreakMark(trailing),
    ]);
  }
  if (continues && insertAt >= line.to && line.number < state.doc.lines) {
    const nextLine = state.doc.line(line.number + 1);
    // 插入点在下一行行首之前，下一行整体右移 1 个字符（反斜杠）。
    const nextStart = continuationContentStart(state, nextLine, contentStart - line.from) + 1;
    return {
      changes: { from: line.to, insert: "\\" },
      selection: EditorSelection.single(nextStart),
      userEvent: "input.insertLine",
      hardBreaks: [hardBreakMark(line.to)],
    };
  }
  return simplePlan(insertAt, hardBreakInsert(lineBreak, continuationPrefix(layers)), [
    hardBreakMark(insertAt),
  ]);
}

/**
 * 已有续行的下一行内容起点：优先复用本行前缀（`> ` / 列表缩进），否则退回到行首。
 */
function continuationContentStart(
  state: EditorState,
  nextLine: ReturnType<EditorState["doc"]["lineAt"]>,
  prefixLength: number,
): number {
  if (prefixLength <= 0) {
    return nextLine.from;
  }
  const prefix = state.sliceDoc(nextLine.from, nextLine.from + prefixLength);
  return /^[ \t>]*$/u.test(prefix) ? nextLine.from + prefix.length : nextLine.from;
}

/** 空行 Enter 是否应退出一层引用：本行必须带该层 `>`，且其后没有引用内容行。 */
function lastQuoteAtEmptyLineEnd(state: EditorState, context: EnterContext): ContainerLayer | null {
  const quote = context.layers[context.layers.length - 1];
  if (!quote || quote.kind !== "quote") {
    return null;
  }
  const quoteDepth = context.layers.filter((layer) => layer.kind === "quote").length;
  const markerCount = (context.line.text.match(/>/gu) ?? []).length;
  // 纯空行（没有 `>`）已经不属于引用：那是引用之后的普通空行，按普通空行处理。
  if (!/^[ \t>]*$/u.test(context.line.text) || markerCount < quoteDepth) {
    return null;
  }
  const lastLine = state.doc.lineAt(Math.max(quote.node.from, quote.node.to - 1));
  for (let number = context.line.number + 1; number <= lastLine.number; number += 1) {
    if (!/^[ \t>]*$/u.test(state.doc.line(number).text)) {
      return null;
    }
  }
  return quote;
}

/** 跟随块的判定：用仓库同一个 Lezer Markdown 解析器，而不是按首字符猜。 */
// ─────────────────────────────────────────────────────────────────────────────
// 标题
// ─────────────────────────────────────────────────────────────────────────────

function planHeadingEnter(
  state: EditorState,
  context: EnterContext,
  mode: "paragraph" | "soft",
): BlockEnterPlan {
  const leaf = context.leaf!;
  const lineBreak = state.lineBreak;
  const prefix = continuationPrefix(context.layers);
  const insertParagraphBreak = (at: number): BlockEnterPlan =>
    simplePlan(at, `${lineBreak}${prefix}`);

  if (leaf.name.startsWith("ATXHeading")) {
    // ATX 标题是单物理行：Enter / Shift+Enter 都结束标题，后续内容落到下一行。
    // 不写入 `<br>`：本编辑器正文行不渲染行内 HTML 换行，写标记会以字面文本出现在正文里。
    // 光标在 `#` 标记内（行首到内容列之间）：在行首开新行，保留标题标记与内容；
    // 光标在内容里才按内容位置拆分。
    const splitAt =
      context.pos < context.contentStart
        ? context.line.from
        : Math.min(context.pos, context.line.to);
    return insertParagraphBreak(splitAt);
  }

  // Setext：内容行在前，下划线（末尾 HeaderMark）在最后。
  const underline = lastChildNamed(leaf, "HeaderMark");
  const contentEnd = underline ? contentLineEnd(state, underline) : leaf.to;
  const splitAt = Math.min(Math.max(context.pos, context.contentStart), contentEnd);
  const tail = state.sliceDoc(splitAt, contentEnd);
  if (mode === "soft" && tail.length > 0) {
    // 标题内容行内软换行必须带容器续行前缀（引用 / 列表），否则新行掉出外层容器。
    return simplePlan(splitAt, `${lineBreak}${prefix}`);
  }
  if (tail.length === 0) {
    // 标题已到文档末尾：先补出「分隔空行 + 新段落行」，避免键入首字时虚拟末行再补换行
    // 把光标整体下移一行（Enter 与首字位置必须稳定）。后面已有行时只加新段落行，
    // 由已有换行承担分隔（不额外改写后续内容）。
    const gap = composePrefix(context.layers, [], { trimTrailing: true });
    const atDocumentEnd = leaf.to >= state.doc.length;
    const insert = atDocumentEnd
      ? `${lineBreak}${gap}${lineBreak}${prefix}`
      : `${lineBreak}${prefix}`;
    return {
      changes: { from: leaf.to, insert },
      selection: EditorSelection.single(leaf.to + insert.length),
      userEvent: "input.insertLine",
    };
  }
  // 标题中间 Enter：尾文本移到下划线之后成为正文段落（下划线不残留到正文里）。
  const moved = tail
    .split(lineBreak)
    .map((segment, index) => (index === 0 ? segment : `${prefix}${segment}`))
    .join(lineBreak);
  // 删除尾文本会让下划线之后的插入点左移，光标坐标必须按**新文档**计算。
  const insertAt = leaf.to - (contentEnd - splitAt);
  return {
    changes: [
      { from: splitAt, to: contentEnd, insert: "" },
      { from: leaf.to, insert: `${lineBreak}${prefix}${moved}` },
    ],
    selection: EditorSelection.single(insertAt + lineBreak.length + prefix.length),
    userEvent: "input.insertLine",
  };
}

/** Setext 下划线之前一行（最后一个内容行）的行尾。 */
function contentLineEnd(state: EditorState, underline: SyntaxNode): number {
  const underlineLine = state.doc.lineAt(underline.from);
  return underlineLine.number > 1 ? state.doc.line(underlineLine.number - 1).to : underline.from;
}

function lastChildNamed(node: SyntaxNode, name: string): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) {
      found = child;
    }
  }
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// 列表 / 任务项
// ─────────────────────────────────────────────────────────────────────────────

function planListItemEnter(
  state: EditorState,
  context: EnterContext,
  mode: "paragraph" | "soft",
): BlockEnterPlan | null {
  const { line, layers, contentStart, leaf } = context;
  const lineBreak = state.lineBreak;
  const itemIndex = layers.findLastIndex((layer) => layer.kind === "item");
  const item = layers[itemIndex];
  const splitAt = clampSplitPos(context);

  if (mode === "soft") {
    // 空项行上的 Shift+Enter 与 Enter 一致（退出/新增），不写硬换行。
    if (state.sliceDoc(contentStart, line.to).trim().length === 0) {
      return simplePlan(splitAt, `${lineBreak}${continuationPrefix(layers)}`);
    }
    return planSoftLineBreak(state, context, splitAt);
  }

  const content = state.sliceDoc(contentStart, line.to);
  if (content.trim().length === 0) {
    return planEmptyItemExit(state, context);
  }
  // 光标落在 marker / 缩进内（行首到内容列之间）：不能把 marker 当尾文本搬走。
  // 若处于已识别的引用内，裸原生换行会丢掉外层 `>`（`> - 甲` 变成 `> \n- 甲`），
  // 因此在该行**行首**插入一条外层引用空行：保留原项与引用前缀，不复制列表 marker。
  // 非引用的 marker 起点维持已确认的兼容行为（交回原生换行）。
  if (context.pos < contentStart) {
    const quoteLayers = layers.filter((layer) => layer.kind === "quote");
    if (quoteLayers.length === 0) {
      return null;
    }
    const gap = composePrefix(quoteLayers, [], { trimTrailing: true });
    const insert = `${gap}${lineBreak}`;
    return {
      changes: { from: line.from, insert },
      selection: EditorSelection.single(line.from + gap.length),
      userEvent: "input.insertLine",
    };
  }

  const plans = siblingMarkerPlans(layers, itemIndex);
  const prefix = composePrefix(layers, plans);
  const continuation = prefix.replace(/[^\s>]/gu, " ");
  const tail = extractTail(state, context, leaf, splitAt);
  const moved = tail.lines
    .map((segment, index) => (index === 0 ? segment.text : `${continuation}${segment.text}`))
    .join(lineBreak);
  const itemEnd = item.node.to;
  const insertion = `${lineBreak}${prefix}${moved}`;
  const changes: ChangeSpec[] = [];
  if (tail.to === itemEnd) {
    changes.push({ from: splitAt, to: itemEnd, insert: insertion });
  } else {
    changes.push({ from: splitAt, to: tail.to, insert: "" }, { from: itemEnd, insert: insertion });
  }
  // 有序列表：仅当原编号严格连续时把后续同级编号 +1（不改写无关编号）。
  // 跨标记宽度（9. → 10.）时若子块无法无损平移，返回 null：保留原编号，避免脱层。
  changes.push(...(renumberFollowingSiblings(state, item.node) ?? []));
  // 光标落在新项内容的起点（prefix 之后、被移动的尾文本之前）。
  // 两处变化（删尾文本 + 在子树末尾插入新项）时，必须按实际 ChangeSet 映射旧坐标：
  // 删除发生在插入点之前，用原始 itemEnd 会把光标推到被移动文本末尾。
  const changeSet = ChangeSet.of(changes, state.doc.length);
  // 合并替换（尾文本吃到 item 末尾）时插入点就是 splitAt；两处变化（先删尾文本、
  // 再在子树末尾插入）时用实际 ChangeSet 把旧 itemEnd 映射到新文档坐标。
  const insertionStart = tail.to === itemEnd ? splitAt : changeSet.mapPos(itemEnd, -1);
  return {
    changes,
    selection: EditorSelection.single(insertionStart + lineBreak.length + prefix.length),
    userEvent: "input.insertLine",
  };
}

/** 新同级项的 marker 计划：目标项写新 marker，其 task 层写 `[ ]`。 */
function siblingMarkerPlans(
  layers: readonly ContainerLayer[],
  itemIndex: number,
): readonly { readonly index: number; readonly text: string | null }[] {
  const item = layers[itemIndex];
  const marker = item.ordered
    ? `${item.ordered.number + 1}${item.ordered.delimiter}${item.separator}`
    : `${item.markerText}${item.separator}`;
  const plans: { index: number; text: string | null }[] = [{ index: itemIndex, text: marker }];
  const taskIndex = layers.findIndex((layer, index) => index > itemIndex && layer.kind === "task");
  if (taskIndex >= 0) {
    plans.push({ index: taskIndex, text: `[ ]${layers[taskIndex].separator}` });
  }
  return plans;
}

interface TailExtraction {
  readonly to: number;
  readonly lines: readonly { readonly text: string; readonly from: number }[];
}

/**
 * 光标之后的「叶子块尾文本」：当前行残文 + 同段落后续行（去掉结构前缀）。
 * 尾文本先取出，再按新项内容列重新缩进，因此前后文本顺序与子块归属不变。
 */
function extractTail(
  state: EditorState,
  context: EnterContext,
  leaf: SyntaxNode | null,
  splitAt: number,
): TailExtraction {
  const leafTo = leaf ? leaf.to : context.line.to;
  const to = Math.max(splitAt, Math.min(leafTo, state.doc.length));
  const lastLine = state.doc.lineAt(to);
  const lines: { text: string; from: number }[] = [];
  for (let number = context.line.number; number <= lastLine.number; number += 1) {
    const line = state.doc.line(number);
    if (number === context.line.number) {
      lines.push({ from: splitAt, text: state.sliceDoc(splitAt, Math.min(to, line.to)) });
      continue;
    }
    const contentFrom = number === lastLine.number && to < line.to ? to : line.to;
    const start = lineContentStart(state, line, context.layers);
    lines.push({ from: start, text: state.sliceDoc(Math.min(start, contentFrom), contentFrom) });
  }
  return { to, lines };
}

/** 空项 Enter：退出一级（嵌套 → 父级空项；顶层 → 空行 + 必要分隔空行）。 */
function planEmptyItemExit(state: EditorState, context: EnterContext): BlockEnterPlan {
  const lineBreak = state.lineBreak;
  const layers = context.layers;
  const itemIndex = layers.findLastIndex((layer) => layer.kind === "item");
  const parentItemIndex = layers.findLastIndex(
    (layer, index) => index < itemIndex && layer.kind === "item",
  );
  if (parentItemIndex >= 0) {
    const outerLayers = layers.slice(0, parentItemIndex + 1);
    const parentTaskIndex = layers[parentItemIndex + 1]?.kind === "task" ? parentItemIndex + 1 : -1;
    const plans = siblingMarkerPlans(
      parentTaskIndex >= 0 ? layers.slice(0, parentTaskIndex + 1) : outerLayers,
      parentItemIndex,
    );
    const prefix = composePrefix(
      parentTaskIndex >= 0 ? layers.slice(0, parentTaskIndex + 1) : outerLayers,
      plans,
    );
    const renumber = renumberFollowingSiblings(state, layers[parentItemIndex].node) ?? [];
    return {
      changes: [{ from: context.line.from, to: context.line.to, insert: prefix }, ...renumber],
      selection: EditorSelection.single(context.line.from + prefix.length),
      userEvent: "delete.dedent",
    };
  }

  const outer = layers.slice(0, itemIndex);
  if (outer.length === 0) {
    const previous = context.line.number > 1 ? state.doc.line(context.line.number - 1) : null;
    if (previous === null || previous.text.trim().length === 0) {
      // 前面本来就有空行（或本行是首行）：删掉 marker 即可，不必再补分隔。
      return {
        changes: { from: context.line.from, to: context.line.to, insert: "" },
        selection: EditorSelection.single(context.line.from),
        userEvent: "delete.dedent",
      };
    }
    return exitToOuterLine(state, context);
  }
  const gap = composePrefix(outer, [], { trimTrailing: true });
  const prefix = composePrefix(outer);
  const insert = `${gap}${lineBreak}${prefix}`;
  return {
    changes: { from: context.line.from, to: context.line.to, insert },
    selection: EditorSelection.single(context.line.from + insert.length),
    userEvent: "delete.dedent",
  };
}

// ─────────────────────────────────────────────────────────────────────────────

function clampSplitPos(context: EnterContext): number {
  return Math.min(Math.max(context.pos, context.contentStart), context.line.to);
}
