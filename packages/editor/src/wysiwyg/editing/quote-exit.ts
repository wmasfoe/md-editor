/**
 * @file quote-exit.ts
 * @description 引用退出的结构语义：清掉正在退出的空引用段、按外层上下文补齐分隔。
 *
 * 从 `enter-semantics.ts` 拆出（该文件触及 800 行上限）：这里只回答「空引用行上按 Enter
 * 之后文档该长什么样」，不负责段落 / 列表 / 标题的分段决策。
 *
 * 三个必须同时满足的约束：
 * 1. **不删内容字节**：只清本层正在退出的空引用行与紧邻其上、**只含引用 marker** 的空行
 *    （这些行没有任何内容字节，是段落分隔的载体）；带内容的行一律不动。
 * 2. **复用已有分隔**：引用后面本来就有空行时，不再叠一行 —— 空行本身就是分隔。
 * 3. **安全落点**：`> 甲` 后直接写正文会被解析成引用的 lazy continuation（CommonMark
 *    #block-quotes 的惰性续行），所以外层空行必须在光标行**之前**；有后续正文时，
 *    光标行另起一行，后续正文仍是独立段落。
 */

import { parser } from "@lezer/markdown";
import { EditorSelection, type EditorState } from "@codemirror/state";
import { M1_MARKDOWN_EXTENSIONS } from "../../markdown/extensions.ts";
import { composePrefix, type ContainerLayer } from "./block-prefix.ts";
import { trailingHardBreakBackslash } from "./hard-break.ts";
import { withExtraDeletions, type BlockEnterPlan, type EnterContext } from "./enter-plan.ts";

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
 * 退出一层引用：清掉正在退出的空引用段（含其上连续的纯 marker 空行），把光标安置到外层。
 *
 * 三个必须同时满足的约束：
 * 1. **不删内容字节**：只清本层正在退出的空引用行与紧邻其上、**只含引用 marker** 的空行
 *    （这些行没有任何内容字节，是段落分隔的载体）；带内容的行一律不动。
 * 2. **复用已有分隔**：引用后面本来就有空行时，不再叠一行 —— 空行本身就是分隔。
 * 3. **安全落点**：`> 甲` 后直接写正文会被解析成引用的 lazy continuation（CommonMark
 *    #block-quotes 的惰性续行），所以外层空行必须在光标行**之前**；有后续正文时，
 *    光标行另起一行，后续正文仍是独立段落。
 */
export function planQuoteExit(
  state: EditorState,
  context: EnterContext,
  quote: ContainerLayer,
): BlockEnterPlan {
  const lineBreak = state.lineBreak;
  const layers = context.layers;
  const outer = layers.filter((layer) => layer !== quote);
  const quoteDepth = layers.filter((layer) => layer.kind === "quote").length;
  // 1) 本行（正在退出的空段）+ 紧邻其上的纯 marker 空行一并回收。
  //    这层空行只有 `>` 与空白，没有任何内容字节；带内容的行一律不动。
  let trimStart = context.line.from;
  for (let number = context.line.number - 1; number >= 1; number -= 1) {
    const previous = state.doc.line(number);
    if (!isMarkerOnlyLine(previous.text, quoteDepth)) {
      break;
    }
    trimStart = previous.from;
  }
  // 上一段末行带硬换行时，反斜杠在退出后已无意义，一并回收（不留下字面 `\`）。
  const previousContent = trimStart > 0 ? state.doc.lineAt(trimStart - 1) : null;
  const dangling =
    previousContent && previousContent.to === trimStart - 1
      ? trailingHardBreakBackslash(state, previousContent.number)
      : null;
  const plan = planQuoteExitBody(state, context, outer, trimStart, lineBreak);
  return withExtraDeletions(state, plan, dangling === null ? [] : [dangling]);
}

/** 引用空行（含 `depth` 层 marker 后只剩空白）——没有任何内容字节。 */
function isMarkerOnlyLine(text: string, depth: number): boolean {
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

function planQuoteExitBody(
  state: EditorState,
  context: EnterContext,
  outer: readonly ContainerLayer[],
  trimStart: number,
  lineBreak: string,
): BlockEnterPlan {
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
export function exitToOuterLine(state: EditorState, context: EnterContext): BlockEnterPlan {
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
  // 上一行若以硬换行结束，退出后反斜杠已无意义（段落就此结束），一并回收。
  const previousLine = context.line.number > 1 ? state.doc.line(context.line.number - 1) : null;
  const dangling = previousLine ? trailingHardBreakBackslash(state, previousLine.number) : null;
  return withExtraDeletions(
    state,
    {
      changes: {
        from: context.line.from,
        to: removeTo,
        insert: `${lineBreak}${trailingSeparator}`,
      },
      selection: EditorSelection.single(context.line.from + lineBreak.length),
      userEvent: "delete.dedent",
    },
    dangling === null ? [] : [dangling],
  );
}
