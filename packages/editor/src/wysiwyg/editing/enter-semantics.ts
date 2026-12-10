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
 * | 普通正文 | 两个段落：光标处写空行分隔 | 同段软换行（一个换行，不追加硬换行标记） |
 * | 引用内段落 | 同引用新段落：`> 甲` / `>` / `> 乙` | 同引用同段软换行：`> 甲` / `> 乙` |
 * | 引用内空行 | 退出一层引用；外层仍是引用时只退一层 | 同 Enter |
 * | 列表 / 任务项 | 同级新项（保留 marker 类型、有序编号、未勾选 task、子块归属） | 同项内软换行（缩进到真正内容起始列） |
 * | 空列表项 | 退出一级（嵌套→父级空项；顶层→空行 + 必要分隔空行） | 同项内软换行 |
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
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
  type Transaction,
} from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import {
  buildLayers,
  composePrefix,
  continuationPrefix,
  headingContentStart,
  innermostLeaf,
  lineContentStart,
  type ContainerLayer,
} from "./block-prefix.ts";

/** 不可被 Enter 切成两段、交给专有命令或原样输入的记录种类。 */
const LITERAL_RECORD_KINDS: ReadonlySet<string> = new Set([
  "frontmatter",
  "deferred-code",
  "deferred-table",
  "deferred-html",
  "html",
  "table",
  "mdx-jsx",
  "directive",
  "block-math",
  "thematic-break",
  "raw-fallback",
  "footnote",
]);

interface EnterContext {
  readonly pos: number;
  readonly line: ReturnType<EditorState["doc"]["lineAt"]>;
  readonly layers: readonly ContainerLayer[];
  readonly leaf: SyntaxNode | null;
  readonly contentStart: number;
}

/** 一次 Enter 的编辑计划，由调用方在同一事务里派发。 */
export interface BlockEnterPlan {
  readonly changes: ChangeSpec | readonly ChangeSpec[];
  readonly selection: EditorSelection;
  readonly userEvent: string;
}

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
  options: { readonly listOnly?: boolean } = {},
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
  if (index.at(pos).some((record) => LITERAL_RECORD_KINDS.has(record.kind))) {
    return null;
  }
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, pos + 1), 250);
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
  return options.listOnly ? null : planParagraphEnter(state, context, mode);
}

/** 在同一个事务里应用计划（授权 WYSIWYG 结构改动 + 单次撤销单位）。 */
export function dispatchBlockEnterPlan(
  state: EditorState,
  dispatch: (transaction: Transaction) => void,
  plan: BlockEnterPlan,
): void {
  dispatch(
    state.update({
      changes: plan.changes,
      selection: plan.selection,
      annotations: authorizeWysiwygProtectedChange.of(true),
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

  if (mode === "soft") {
    return simplePlan(insertAt, `${lineBreak}${continuationPrefix(layers)}`);
  }

  const content = state.sliceDoc(contentStart, line.to);
  if (content.trim().length === 0) {
    const quote = lastQuoteAtEmptyLineEnd(state, context);
    if (quote) {
      return planQuoteExit(state, context, quote);
    }
    return simplePlan(insertAt, `${lineBreak}${continuationPrefix(layers)}`);
  }

  const gap = composePrefix(layers, [], { trimTrailing: true });
  const prefix = continuationPrefix(layers);
  const gapLine =
    gap.length > 0 ? `${lineBreak}${gap}${lineBreak}${prefix}` : `${lineBreak}${lineBreak}`;
  return simplePlan(insertAt, gapLine);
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

/**
 * 退出一层引用：清掉本层尾部由本次 Enter 生成的空引用行，把光标安置到外层。
 *
 * 三个必须同时满足的约束：
 * 1. **不留悬空空引用行**：`> 甲` + Enter + Enter 的最终源码是 `> 甲\n`（不是 `> 甲\n>\n`）；
 *    `>` 空行只是「引用内新段落」的过渡，退出时属于本层的空引用行一并回收。
 * 2. **复用已有分隔**：引用后面本来就有空行时，不再叠一行 —— 空行本身就是分隔。
 * 3. **安全落点**：`> 甲` 后直接写正文会被解析成引用的 lazy continuation（CommonMark
 *    #block-quotes 的惰性续行），所以外层空行必须在光标行**之前**；有后续正文时，
 *    光标行另起一行，后续正文仍是独立段落。
 */
function planQuoteExit(
  state: EditorState,
  context: EnterContext,
  quote: ContainerLayer,
): BlockEnterPlan {
  const lineBreak = state.lineBreak;
  const layers = context.layers;
  const outer = layers.filter((layer) => layer !== quote);
  // 1) 本层尾部连续的空引用行（`>` / `> ` / `> >` …）一并回收。
  let trimStart = context.line.from;
  for (let number = context.line.number - 1; number >= 1; number -= 1) {
    const text = state.doc.line(number).text;
    if (!/^[ \t>]*$/u.test(text) || !/^[ \t]*>/u.test(text)) {
      break;
    }
    trimStart = state.doc.line(number).from;
  }
  // 2) 后续行：已有空行（仅标记行/空白）时复用它的换行，不叠分隔。
  const hasFollowingLine = context.line.to < state.doc.length;
  const followingLine = hasFollowingLine ? state.doc.line(context.line.number + 1) : null;
  const followingIsBlank = followingLine !== null && /^[ \t>]*$/u.test(followingLine.text.trim());
  const removeTo =
    followingIsBlank && hasFollowingLine ? context.line.to + lineBreak.length : context.line.to;
  // 3) 外层落点：
  // - 外层是引用：光标行自带 `>`，天然与内层引用分开，直接写外层前缀；
  // - 外层是列表项：光标行是缩进空白，上方引用会 lazy continuation 吞掉键入的正文，
  //   必须先留一个空行再写外层前缀；
  // - 到顶层：必须留一个空行 —— `> 甲` 后直接键入正文会被 CommonMark 当作引用的
  //   lazy continuation；空行是「退出引用后正文合法分隔」的最小语法保证（任务要求的
  //   `> 甲\n\n乙`）。已有空行时复用它（只删本层空引用行 + 本行换行）。
  // 外层非空时还需要一行 gap：外层是引用时写 `>`，是列表项时是空行 —— 否则光标行上
  // 键入的正文会被内层引用的段落 lazy continuation 吞掉（`> > 甲\n> 乙` 解析为同一段）。
  const insert =
    outer.length > 0
      ? `${composePrefix(outer, [], { trimTrailing: true })}${lineBreak}${composePrefix(outer)}`
      : lineBreak;
  return {
    changes: { from: trimStart, to: removeTo, insert },
    selection: EditorSelection.single(trimStart + insert.length),
    userEvent: "delete.dedent",
  };
}

/** 顶层退出：清空本行 marker，光标落到分隔空行之后的外层正文行。 */
function exitToOuterLine(state: EditorState, context: EnterContext): BlockEnterPlan {
  const hasFollowingLine = context.line.to < state.doc.length;
  const insert = hasFollowingLine ? "" : state.lineBreak;
  return {
    changes: { from: context.line.from, to: context.line.to, insert },
    // 行尾已有换行时：清空后的本行就是分隔空行，光标落到下一行行首；
    // 本行是最后一行时：插入的换行制造出「分隔空行 + 新正文行」，光标在最后。
    selection: EditorSelection.single(context.line.from + (hasFollowingLine ? 1 : insert.length)),
    userEvent: "delete.dedent",
  };
}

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
    const splitAt = Math.min(Math.max(context.pos, context.contentStart), context.line.to);
    return insertParagraphBreak(splitAt);
  }

  // Setext：内容行在前，下划线（末尾 HeaderMark）在最后。
  const underline = lastChildNamed(leaf, "HeaderMark");
  const contentEnd = underline ? contentLineEnd(state, underline) : leaf.to;
  const splitAt = Math.min(Math.max(context.pos, context.contentStart), contentEnd);
  const tail = state.sliceDoc(splitAt, contentEnd);
  if (mode === "soft" && tail.length > 0) {
    return simplePlan(splitAt, lineBreak);
  }
  if (tail.length === 0) {
    // 标题已到文档末尾：先补出「分隔空行 + 新段落行」，避免键入首字时虚拟末行再补换行
    // 把光标整体下移一行（Enter 与首字位置必须稳定）。后面已有行时只加新段落行，
    // 由已有换行承担分隔（不额外改写后续内容）。
    const gap = composePrefix(context.layers, [], { trimTrailing: true });
    const insert =
      leaf.to >= state.doc.length
        ? `${lineBreak}${gap}${lineBreak}${prefix}`
        : `${lineBreak}${prefix}`;
    return simplePlan(leaf.to, insert);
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
): BlockEnterPlan {
  const { line, layers, contentStart, leaf } = context;
  const lineBreak = state.lineBreak;
  const itemIndex = layers.findLastIndex((layer) => layer.kind === "item");
  const item = layers[itemIndex];
  const splitAt = clampSplitPos(context);

  if (mode === "soft") {
    return simplePlan(splitAt, `${lineBreak}${continuationPrefix(layers)}`);
  }

  const content = state.sliceDoc(contentStart, line.to);
  if (content.trim().length === 0) {
    return planEmptyItemExit(state, context);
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
  changes.push(...renumberFollowingSiblings(state, item.node));
  // 光标落在新项内容的起点（prefix 之后、被移动的尾文本之前）。
  const newItemStart = tail.to === itemEnd ? splitAt : itemEnd;
  return {
    changes,
    selection: EditorSelection.single(newItemStart + lineBreak.length + prefix.length),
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
    const renumber = renumberFollowingSiblings(state, layers[parentItemIndex].node);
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

/** 有序列表：仅当原编号严格连续时把后续同级编号 +1（与上游 `renumberList` 同语义）。 */
function renumberFollowingSiblings(
  state: EditorState,
  itemNode: SyntaxNode,
): readonly ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  let previous = -1;
  for (let node: SyntaxNode | null = itemNode; node; node = node.nextSibling) {
    if (node.name !== "ListItem" || node.parent?.name !== "OrderedList") {
      continue;
    }
    const match = /^([ \t]*)(\d{1,9})(?=[.)])/u.exec(
      state.sliceDoc(node.from, Math.min(state.doc.length, node.from + 12)),
    );
    if (!match) {
      continue;
    }
    const number = Number(match[2]);
    if (previous >= 0) {
      if (number !== previous + 1) {
        return changes;
      }
      changes.push({
        from: node.from + match[1].length,
        to: node.from + match[0].length,
        insert: String(previous + 2),
      });
    }
    previous = number;
  }
  return changes;
}

// ─────────────────────────────────────────────────────────────────────────────

function clampSplitPos(context: EnterContext): number {
  return Math.min(Math.max(context.pos, context.contentStart), context.line.to);
}

function simplePlan(insertAt: number, insert: string): BlockEnterPlan {
  return {
    changes: { from: insertAt, insert },
    selection: EditorSelection.single(insertAt + insert.length),
    userEvent: "input.insertLine",
  };
}
