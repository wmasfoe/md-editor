/**
 * @file prose-enter.ts
 * @description WYSIWYG 顶层普通正文段的 **Enter 分段**语义与它的 **Backspace 反演**。
 *
 * ## 为什么需要独立于上游默认命令
 *
 * `@codemirror/lang-markdown` 的 `insertNewlineContinueMarkup` 只做「行末续写容器前缀」，
 * 顶层正文里它直接放弃，于是 `defaultKeymap` 的 `insertNewlineAndIndent` 写一个换行 ——
 * 源码变成软换行，CommonMark 仍把两行当**同一段**。本编辑器要的是 Typora 式语义：
 * 一次 Enter 写出**合法 Markdown 段落分隔**（两条换行），显示为一个新增可编辑段。
 *
 * | 场景 | 写入 | 光标 |
 * | --- | --- | --- |
 * | 段末（`123|` / 文末 `123|`） | 两条换行 `123\n\n` | 新空段（文末最后一行） |
 * | 段首（`|456`） | 两条换行 `甲\n\n` + `\n\n456` | 两段之间的空段（新段） |
 * | 段中（`12|3`） | 两条换行 `12\n\n3` | 后段首字符之前 |
 * | 段中但光标处已有一条换行（`12|` + 续行 / `123|` + 换行） | 只补**一条**换行 | 后段首字符之前 |
 *
 * 最后一行是「不写多余空行」的关键：光标正好落在一条已有换行的一侧时，那条换行本身就是
 * 两条分隔换行中的一条，再补两条就会写出 `123\n\n\n456`（多一条可停靠空行）。
 *
 * ## 连续 Enter
 *
 * 在「本次 Enter 新建的空段」上再按 Enter，与 main 一样只写一条空行（字节完全一致），
 * 但同样记下**本次身份** —— 否则连按两次 Enter 只能逐次退格还原一次（第二次退格退回
 * 原生行为，只删一个换行）。身份只认「光标正是我上次留下的落点」，不凭空行形状推测来源。
 *
 * ## 为什么 Backspace 要在这里反演
 *
 * 段落分隔被折叠成段距之后，原生 Backspace 只会删掉一个换行，留下一个半拆开的中间态
 * （两段被并成软换行），用户得按两次才能回到 Enter 之前。这里用 Enter 事务自己记下的
 * **操作身份**（`prose-pending.ts`）把整段换行一次撤掉：一次按键 = 一个事务 = 一次撤销，
 * 字节与光标都回到 Enter 之前。身份不存在或被改动过时返回 `false`，交回 main 的既有退格。
 *
 * ## 明确不接管
 *
 * 源码模式、非空选区（选区替换 / 原子选中）、多光标、组合输入（IME）、引用 / 列表 / 任务 /
 * 标题 / 表格 / 代码 / HTML / MDX / Frontmatter / 分割线、语法树没跟上 —— 一律返回 `false`，
 * 由既有键位按原样处理，`Shift-Enter` 不在本模块的键位里。
 */

import { isolateHistory } from "@codemirror/commands";
import { EditorSelection, Prec, type EditorState } from "@codemirror/state";
import { keymap, type Command, type EditorView } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { proseParagraphAt, type ProseParagraph } from "./prose-block.ts";
import {
  chainBytesIntact,
  firstRunStart,
  newProseEnterChainId,
  proseEnterChains,
  proseEnterChainsField,
  proseEnterChainsInvertedEffects,
  proseEnterChainsTransactionExtender,
  setProseEnterChainsEffect,
  withAppendedChain,
  withExtendedChain,
  withoutChain,
  type ProseEnterChain,
} from "./prose-pending.ts";

/** 一次 Enter 分段的编辑计划：改什么、光标去哪、以及本次写入的操作身份。 */
export interface ProseEnterPlan {
  /** 插入点（Enter 之前的光标位置）。 */
  readonly from: number;
  /** 写入的换行原文（一条或两条）。 */
  readonly insert: string;
  readonly selection: EditorSelection;
  /** 本次写入的换行条数（Backspace 反演按此校验字节）。 */
  readonly breaks: number;
  /** Enter 之后的光标落点。 */
  readonly caret: number;
  /** 本次 Enter 之后应当生效的链集合（与文档同一事务写入）。 */
  readonly chains: readonly ProseEnterChain[];
}

/** 一次 Enter 分段的 Backspace 反演计划。 */
export interface ProseBackspacePlan {
  readonly from: number;
  readonly to: number;
  readonly selection: EditorSelection;
  /** 回退之后应当生效的链集合（与文档同一事务写入）。 */
  readonly chains: readonly ProseEnterChain[];
}

/**
 * 计算一次**段落内**分段计划；不在顶层普通正文段里时返回 `null`（调用方交回既有键位）。
 *
 * 全部改动只有一个插入区间，光标与操作身份在同一事务里给出 —— 一次撤销即可整体回退。
 */
export function proseEnterPlan(
  state: EditorState,
  range = state.selection.main,
): ProseEnterPlan | null {
  if (!range.empty) {
    return null;
  }
  const paragraph = proseParagraphAt(state, range.head);
  if (!paragraph) {
    return null;
  }
  const insertAt = range.head;
  const split = splitInsertion(state, paragraph, insertAt, !hasFollowingBlock(paragraph));
  const chain: ProseEnterChain = {
    id: newProseEnterChainId(),
    gapStart: insertAt,
    firstBreaks: split.breaks,
    // 段首插段时新段落在原段之前，首条 run 位于整条链区间的尾端。
    firstAtStart: !split.atParagraphStart,
    ones: 0,
    caret: split.caret,
  };
  return {
    from: insertAt,
    insert: split.insert,
    selection: EditorSelection.single(split.caret),
    breaks: split.breaks,
    caret: split.caret,
    chains: withAppendedChain(proseEnterChains(state), chain),
  };
}

/**
 * 在**本次 Enter 新建的空段**上再按一次 Enter 的计划。
 *
 * 写入与 `insertNewlineAndIndent` 完全相同（零长度空行行首补一条换行，顶层没有缩进可续），
 * 唯一区别是记下本次身份，让「连按 N 次 Enter → 连按 N 次 Backspace」逐次还原。
 * 身份只认「光标正是我上次留下的落点且字节未改」，不凭空行形状推测来源；没有身份时返回
 * `null`（用户手写的空行仍走既有键位）。
 */
export function proseBlankLineEnterPlan(
  state: EditorState,
  range = state.selection.main,
): ProseEnterPlan | null {
  if (!range.empty) {
    return null;
  }
  const doc = state.doc;
  const line = doc.lineAt(range.head);
  if (line.from !== range.head || line.text !== "") {
    return null;
  }
  const lineBreak = state.lineBreak;
  const chains = proseEnterChains(state);
  for (const chain of chains.toReversed()) {
    if (chain.caret !== range.head) {
      continue;
    }
    if (!chainBytesIntact(state, chain)) {
      continue;
    }
    const nextCaret = range.head + lineBreak.length;
    // 两种布局下新换行都落在 frontier，`gapStart` 不动、`ones` 与 frontier 各前进一位。
    const extended: ProseEnterChain = { ...chain, ones: chain.ones + 1, caret: nextCaret };
    return {
      from: range.head,
      insert: lineBreak,
      breaks: 1,
      caret: nextCaret,
      selection: EditorSelection.single(nextCaret),
      chains: withExtendedChain(chains, chain, extended),
    };
  }
  return null;
}

/**
 * 分段要写入的换行与光标落点。
 *
 * 「前半空 / 后半空」都写两条换行：空的那一半必须真的存在（一条零长度行）才能落脚，
 * 否则光标会被推到相邻段的正文里，键入首字就粘进别人家。两者都不是空的时候，光标处
 * 已经有一条换行就只补一条（见文件头的表），避免写出多余的可停靠空行。
 *
 * 唯一的例外是**文末且文档已以换行结尾**（`123\n` 这类最常见的磁盘形态）：那条尾随换行
 * 本身就是两条分隔换行里的第一条，再补两条会多出一条可见空行。此时只补一条，结果与
 * `123` → `123\n\n` 完全一致。间隙之后还有块时不能这样省（那条换行属于**下方**间隙）。
 */
function splitInsertion(
  state: EditorState,
  paragraph: ProseParagraph,
  insertAt: number,
  atDocumentEnd: boolean,
): { insert: string; caret: number; breaks: number; atParagraphStart: boolean } {
  const lineBreak = state.lineBreak;
  const before = state.sliceDoc(paragraph.from, insertAt);
  const after = state.sliceDoc(insertAt, Math.min(paragraph.to, state.doc.length));
  // 段首：前半为空 —— 光标停在**新段本身**（插入点），两条换行都落在它下方。
  if (before.trim().length === 0) {
    return {
      insert: `${lineBreak}${lineBreak}`,
      caret: insertAt,
      breaks: 2,
      atParagraphStart: true,
    };
  }
  // 段末：后半为空 —— 新段是光标下方那条空行，两条换行都必需。
  if (after.trim().length === 0) {
    const trailingBreak =
      atDocumentEnd && state.sliceDoc(insertAt, insertAt + lineBreak.length) === lineBreak;
    return {
      insert: trailingBreak ? lineBreak : `${lineBreak}${lineBreak}`,
      caret: insertAt + lineBreak.length * 2,
      breaks: trailingBreak ? 1 : 2,
      atParagraphStart: false,
    };
  }
  // 后半从一条已有换行开始（光标在行末、下一行仍是同段续行 / 硬换行的换行前）：它充当第二条换行。
  if (after.startsWith(lineBreak)) {
    return {
      insert: lineBreak,
      caret: insertAt + lineBreak.length * 2,
      breaks: 1,
      atParagraphStart: false,
    };
  }
  // 前半以一条已有换行结束（光标在续行行首）：它充当第一条换行。
  if (before.endsWith(lineBreak)) {
    return {
      insert: lineBreak,
      caret: insertAt + lineBreak.length,
      breaks: 1,
      atParagraphStart: false,
    };
  }
  return {
    insert: `${lineBreak}${lineBreak}`,
    caret: insertAt + lineBreak.length * 2,
    breaks: 2,
    atParagraphStart: false,
  };
}

/** 该段之后是否还有下一个顶层块（`Document` 的直接子块）。 */
function hasFollowingBlock(paragraph: ProseParagraph): boolean {
  for (let node = paragraph.node.nextSibling; node; node = node.nextSibling) {
    if (node.name !== "QuoteMark" && node.name !== "ListMark" && node.name !== "HeaderMark") {
      return true;
    }
  }
  return false;
}

/**
 * 计算一次 Backspace 的反演计划：只在「Enter 把我留在一个空段里、且这次写入的换行字节
 * 都还在」时成立。任何一条不满足都返回 `null`，交回 main 的既有退格 —— 绝不按空行形状
 * 去删用户原先就有的可编辑空行或相邻正文。
 */
export function proseBackspacePlan(state: EditorState): ProseBackspacePlan | null {
  if (state.field(editorModeField, false) === "source") {
    return null;
  }
  if (state.selection.ranges.length !== 1) {
    return null;
  }
  const range = state.selection.main;
  if (!range.empty) {
    return null;
  }
  const doc = state.doc;
  const lineBreak = state.lineBreak;
  const chains = proseEnterChains(state);
  // 由新到旧：连续 Enter 时先撤最近那一次（每次只回退链的一位）。
  for (const chain of chains.toReversed()) {
    // 光标必须仍在 Enter 留下的 frontier 上：用户一旦移动，交回原生退格。
    if (chain.caret !== range.head) {
      continue;
    }
    if (!chainBytesIntact(state, chain)) {
      continue;
    }
    // 光标必须停在一条行的行首：段中的分段落在后段首字符之前，段末 / 段首落在空段上，
    // 两种落点都是行首。行首之外意味着位置被别的操作挪动过，交回原生退格。
    if (doc.lineAt(chain.caret).from !== chain.caret) {
      continue;
    }
    if (chain.ones > 0) {
      // 还有「之后按的 Enter」：退掉最新那一条换行（它紧在 frontier 之前）。
      const from = chain.caret - lineBreak.length;
      if (from < chain.gapStart || state.sliceDoc(from, chain.caret) !== lineBreak) {
        continue;
      }
      if (doc.lineAt(from).to !== from) {
        continue;
      }
      return {
        from,
        to: chain.caret,
        selection: EditorSelection.single(from),
        chains: withExtendedChain(chains, chain, {
          ...chain,
          ones: chain.ones - 1,
          caret: from,
        }),
      };
    }
    // 只剩首条 run：整段删掉，光标回到首条 Enter 的插入点（= run 起点）。
    const from = firstRunStart(chain, lineBreak.length);
    const to = from + lineBreak.length * chain.firstBreaks;
    if (to > doc.length || state.sliceDoc(from, to) !== lineBreak.repeat(chain.firstBreaks)) {
      continue;
    }
    if (doc.lineAt(from).to !== from || doc.lineAt(to).from !== to) {
      continue;
    }
    return {
      from,
      to,
      selection: EditorSelection.single(from),
      chains: withoutChain(chains, chain),
    };
  }
  return null;
}

/** 把 Enter 计划落成一个事务（分段 + 操作身份 + 独立撤销项）。 */
export function dispatchProseEnterPlan(view: EditorView, plan: ProseEnterPlan): void {
  view.dispatch(
    view.state.update({
      changes: { from: plan.from, insert: plan.insert },
      selection: plan.selection,
      effects: setProseEnterChainsEffect.of(plan.chains),
      annotations: [
        // 结构改动显式授权：正文不在受保护区间里，但按仓库惯例（dispatch 注解护栏）
        // 落地为显式授权，避免将来受保护范围扩张时被静默拦截。
        authorizeWysiwygProtectedChange.of(true),
        // 每次结构 Enter 是独立的撤销项：连续 Enter 不会被 history 合并，
        // 撤销一次就完整回到 Enter 之前（身份与几何一起回退）。
        isolateHistory.of("full"),
      ],
      userEvent: "input.insertLine",
      scrollIntoView: true,
    }),
  );
}

/** Backspace 反演：整段换行一次撤掉，并显式移除本次身份（撤销可整体装回）。 */
export function dispatchProseBackspacePlan(view: EditorView, plan: ProseBackspacePlan): void {
  view.dispatch(
    view.state.update({
      changes: { from: plan.from, to: plan.to, insert: "" },
      selection: plan.selection,
      effects: setProseEnterChainsEffect.of(plan.chains),
      annotations: [authorizeWysiwygProtectedChange.of(true), isolateHistory.of("full")],
      userEvent: "delete.backward",
      scrollIntoView: true,
    }),
  );
}

/** Enter：段落内写段落分隔 / 在新段空行上续一条空行；其余场景交回既有键位。 */
export const proseEnterCommand: Command = (view) => {
  if (view.composing) {
    return false;
  }
  // 多光标 / 多选区是既有入口（每段分别处理），不在这里只给主选区开刀。
  if (view.state.selection.ranges.length !== 1) {
    return false;
  }
  const plan = proseEnterPlan(view.state) ?? proseBlankLineEnterPlan(view.state);
  if (!plan) {
    return false;
  }
  dispatchProseEnterPlan(view, plan);
  return true;
};

/** Backspace：紧跟新分段的一次退格完整回到 Enter 之前；其余场景交回既有键位。 */
export const proseBackspaceCommand: Command = (view) => {
  if (view.composing) {
    return false;
  }
  const plan = proseBackspacePlan(view.state);
  if (!plan) {
    return false;
  }
  dispatchProseBackspacePlan(view, plan);
  return true;
};

/**
 * 键位只挂 `Enter` / `Backspace`。
 *
 * `Prec.highest` 与既有结构键位同级，装配顺序决定派发顺序：本扩展排在
 * `createMarkdownStructuredCommandExtensions()`（列表 / 引用 / 表格 / 原子）与
 * `virtualTrailingLineKeymap`（文末虚拟行）之间，命中其一即终止；本模块不再接管时返回
 * `false`，让 `defaultKeymap` 与宿主快捷键照旧生效。`Shift-Enter` 由独立工位负责，
 * 这里不绑。
 */
export const proseEnterKeymap = Prec.highest(
  keymap.of([
    { key: "Enter", run: proseEnterCommand },
    { key: "Backspace", run: proseBackspaceCommand },
  ]),
);

/** Enter 分段完整扩展包（身份字段 + 撤销反演 + 键位）。 */
export const proseEnterExtension = [
  proseEnterChainsField,
  proseEnterChainsTransactionExtender,
  proseEnterChainsInvertedEffects,
  proseEnterKeymap,
];
