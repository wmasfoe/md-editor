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
import { parser } from "@lezer/markdown";
import { isolateHistory } from "@codemirror/commands";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
import {
  ChangeSet,
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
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
  generatedEnterSeparators,
  markEnterSeparatorsEffect,
  separatorKindForLayers,
  separatorMark,
  separatorPosition,
  type EnterSeparatorMark,
} from "./enter-separator.ts";
import { renumberFollowingSiblings } from "./list-renumber.ts";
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
  "reference-definition",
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
  /** 本次命令实际生成的「语法分隔行」（新文档行首位置），供精确显示与回收。 */
  readonly separators?: readonly EnterSeparatorMark[];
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
  const separators = plan.separators ?? [];
  dispatch(
    state.update({
      changes: plan.changes,
      selection: plan.selection,
      effects: separators.length > 0 ? markEnterSeparatorsEffect.of(separators) : undefined,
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
  const kind = separatorKindForLayers(layers);
  if (gap.length > 0) {
    // 引用内新段落：`>` 分隔行是本次生成的，按引用分隔行标记（保留引用竖线）。
    return {
      changes: { from: insertAt, insert: `${lineBreak}${gap}${lineBreak}${prefix}` },
      selection: EditorSelection.single(
        insertAt + lineBreak.length * 2 + gap.length + prefix.length,
      ),
      userEvent: "input.insertLine",
      separators: separatorMark(insertAt + lineBreak.length, kind),
    };
  }
  return {
    changes: { from: insertAt, insert: `${lineBreak}${lineBreak}` },
    selection: EditorSelection.single(insertAt + lineBreak.length * 2),
    userEvent: "input.insertLine",
    separators: separatorMark(insertAt + lineBreak.length, "paragraph"),
  };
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
const followingBlockParser = parser.configure(M1_MARKDOWN_EXTENSIONS);

/** 可在段落行之后**直接中断段落**的块级节点（Setext / Paragraph / 行内节点除外）。 */
const SELF_DELIMITING_BLOCK =
  /^(?:Blockquote|BulletList|OrderedList|ATXHeading[1-6]|FencedCode|CodeBlock|HTMLBlock|Table|HorizontalRule|FootnoteDefinition)$/u;

/**
 * 退出后紧跟的「第一个非空行」是否需要在新正文下面再留一条分隔。
 *
 * 用 `x\n + 后续几行` 交给仓库解析器：若该行能直接开启自己的块（引用 / 列表（有序必须以
 * 1 开始）/ ATX 标题 / 围栏 / HTML / 表格 / 分隔线 / 脚注），它自带结构，只需上方分隔；
 * 其余（普通段落、`| 文本`、`<3 分`、Setext 标题内容、非 1 开始的有序列表、链接定义、
 * `---` 当 Setext 下划线时）都会与上方新段落合并，需要下方分隔。
 */
function followingBlockNeedsSeparator(state: EditorState, lineNumber: number): boolean {
  let first = lineNumber + 1;
  while (first <= state.doc.lines && /^[ \t>]*$/u.test(state.doc.line(first).text)) {
    first += 1;
  }
  if (first > state.doc.lines) {
    return false;
  }
  const lines: string[] = [];
  for (let number = first; number <= Math.min(state.doc.lines, first + 2); number += 1) {
    lines.push(state.doc.line(number).text);
  }
  const probe = `x\n${lines.join("\n")}`;
  const tree = followingBlockParser.parse(probe);
  let selfDelimiting = false;
  tree.iterate({
    enter(node) {
      if (node.from === 2 && SELF_DELIMITING_BLOCK.test(node.name)) {
        selfDelimiting = true;
      }
    },
  });
  return !selfDelimiting;
}

/**
 * 退出一层引用：清掉本次正在退出的空引用段 + 本次 Enter 生成的分隔行，把光标安置到外层。
 *
 * 三个必须同时满足的约束：
 * 1. **不删用户内容**：只有本次正在退出的空段与**已标记为本次 Enter 生成**的分隔行会被清理；
 *    用户手写的 `>` 空行、旧文档里本来就有的空行一律保留（不按形状猜）。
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
  // 1) 本行（正在退出的空段）+ 紧邻其上的「本次 Enter 生成的分隔行」一并回收。
  //    只认状态字段里由结构命令显式声明的行；不按 `>` 形状向前清。
  const marked = new Set(generatedEnterSeparators(state).map(separatorPosition));
  let trimStart = context.line.from;
  for (let number = context.line.number - 1; number >= 1; number -= 1) {
    const previous = state.doc.line(number);
    if (!marked.has(previous.from)) {
      break;
    }
    trimStart = previous.from;
  }
  const hasFollowingLine = context.line.to < state.doc.length;
  const followingLine = hasFollowingLine ? state.doc.line(context.line.number + 1) : null;

  if (outer.length > 0) {
    // 2) 外层仍是引用：只在**原退出行区间**内替换，下一行与它前面的 LF 完整保留。
    //    这样已存在的 marker-only 行 / 裸空行会自然成为下方分隔，不需要跨过去插入，
    //    也不会把光标行落到别的容器里。
    const gap = composePrefix(outer, [], { trimTrailing: true });
    const prefix = composePrefix(outer);
    const hasNextLine = context.line.number < state.doc.lines;
    // 3) 是否需要在光标行下面再补一条外层分隔：从**真正紧邻的下一行**起按外层上下文探测
    //    （不跳过 marker-only / 裸空行）。下一行本身是空行时它已经是分隔，不再叠。
    const needsBelow =
      hasNextLine &&
      outerFollowingNeedsSeparator(state, probePrefix(outer), context.line.number + 1);
    // 插入区间不含原后续 LF：后者由下一行自带的换行收尾，文末也不会多出换行。
    const insert = `${gap}${lineBreak}${prefix}${needsBelow ? `${lineBreak}${gap}` : ""}`;
    return {
      // 保留行尾 LF：插入文本的末行由它收尾。
      changes: { from: trimStart, to: context.line.to, insert },
      selection: EditorSelection.single(trimStart + gap.length + lineBreak.length + prefix.length),
      userEvent: "delete.dedent",
      separators: separatorMark(trimStart, separatorKindForLayers(outer)),
    };
  }

  // 4) 到顶层：bare 文档不写换行；否则至少留一条分隔空行（复用已有空行）。
  //    顶层只看真正的空白行（不含 `>` marker 行）作为可复用的空行，避免拼掉已有引用 marker。
  const followingIsBlank = followingLine !== null && /^[ \t]*$/u.test(followingLine.text);
  const precedingContent = state.sliceDoc(0, trimStart).trim().length > 0;
  const bare = !hasFollowingLine && !precedingContent;
  const removeTo = followingIsBlank ? context.line.to + lineBreak.length : context.line.to;
  const trailingSeparator =
    !bare && followingBlockNeedsSeparator(state, context.line.number) ? lineBreak : "";
  const insert = bare ? "" : `${lineBreak}${trailingSeparator}`;
  const caretOffset = insert.length === 0 ? 0 : lineBreak.length;
  return {
    changes: { from: trimStart, to: removeTo, insert },
    selection: EditorSelection.single(trimStart + caretOffset),
    userEvent: "delete.dedent",
    separators: precedingContent && !bare ? separatorMark(trimStart, "paragraph") : [],
  };
}

/** 解析探针用首行前缀：列表层写真实 marker，避免 4 列缩进把 dummy 段落判成代码块。 */
function probePrefix(layers: readonly ContainerLayer[]): string {
  const plans = layers.flatMap((layer, index) =>
    layer.kind === "quote" ? [] : [{ index, text: `${layer.markerText}${layer.separator}` }],
  );
  return composePrefix(layers, plans);
}

/**
 * 外层容器里，紧邻的下一行是否会继续吞掉光标行的段落。
 *
 * 探针 = `外层首行前缀 + x\n + 紧邻后文最多三行`，交给仓库解析器：若包含 x 的
 * Paragraph / SetextHeading 延展到后文（同一段落继续 / Setext 吸收），光标行下面必须
 * 再留一条外层分隔；后文能自己开块（ATX / 列表 / 围栏 / 内层引用）或本身是空行时不用。
 */
function outerFollowingNeedsSeparator(
  state: EditorState,
  prefix: string,
  fromLine: number,
): boolean {
  // 紧邻下一行起最多三行，足够覆盖 Setext 下划线 / 段落续行。
  const following: string[] = [];
  for (let number = fromLine; number <= Math.min(state.doc.lines, fromLine + 2); number += 1) {
    following.push(state.doc.line(number).text);
  }
  const probe = `${prefix}x${state.lineBreak}${following.join(state.lineBreak)}`;
  const xStart = prefix.length;
  const tree = followingBlockParser.parse(probe);
  let extendsIntoFollowing = false;
  tree.iterate({
    enter(node) {
      if (
        (node.name === "Paragraph" || /^SetextHeading[12]$/u.test(node.name)) &&
        node.from === xStart &&
        node.to > xStart + 1
      ) {
        extendsIntoFollowing = true;
      }
    },
  });
  return extendsIntoFollowing;
}

/** 顶层退出：清空本行 marker，光标落到分隔空行之后的外层正文行。 */
function exitToOuterLine(state: EditorState, context: EnterContext): BlockEnterPlan {
  const lineBreak = state.lineBreak;
  const precedingContent = state.sliceDoc(0, context.line.from).trim().length > 0;
  const hasFollowingLine = context.line.to < state.doc.length;
  const followingLine = hasFollowingLine ? state.doc.line(context.line.number + 1) : null;
  const followingIsBlank = followingLine !== null && /^[ \t>]*$/u.test(followingLine.text.trim());
  if (!hasFollowingLine && !precedingContent) {
    // 整篇只有这一行空容器标记：回到空正文的原行起点，不额外留换行。
    return {
      changes: { from: context.line.from, to: context.line.to, insert: "" },
      selection: EditorSelection.single(context.line.from),
      userEvent: "delete.dedent",
    };
  }
  // 行尾已有空行时：删掉 marker 与空行的换行，让空行成为分隔、光标另起一行；
  // 否则：删掉 marker，用新换行把光标行与后续行隔开。
  const removeTo = followingIsBlank ? context.line.to + lineBreak.length : context.line.to;
  // 紧跟的是普通正文段时，光标行下面也要留一条分隔（否则键入的正文会与后续段落合并）。
  const trailingSeparator = followingBlockNeedsSeparator(state, context.line.number)
    ? lineBreak
    : "";
  return {
    changes: { from: context.line.from, to: removeTo, insert: `${lineBreak}${trailingSeparator}` },
    selection: EditorSelection.single(context.line.from + lineBreak.length),
    userEvent: "delete.dedent",
    separators: precedingContent ? separatorMark(context.line.from, "paragraph") : [],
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
      separators: atDocumentEnd
        ? separatorMark(leaf.to + lineBreak.length, separatorKindForLayers(context.layers))
        : [],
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
    return simplePlan(splitAt, `${lineBreak}${continuationPrefix(layers)}`);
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

function simplePlan(insertAt: number, insert: string): BlockEnterPlan {
  return {
    changes: { from: insertAt, insert },
    selection: EditorSelection.single(insertAt + insert.length),
    userEvent: "input.insertLine",
  };
}
