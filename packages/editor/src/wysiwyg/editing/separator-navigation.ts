/**
 * @file separator-navigation.ts
 * @description 结构分隔行的**纵向导航**：原生纵向落点（像素目标列）+ 段边界落点 + 折叠行两侧的
 * 段边界换算。
 *
 * ## 为什么必须用原生落点
 *
 * `SelectionRange.goalColumn` 是「光标与 contentDOM 左边缘的**像素**距离」，与源码字符列是两
 * 个单位。跨折叠行的纵向移动只该改**落点行**：列号一律沿用 CodeMirror `view.moveVertically`
 * 的连续原生移动结果（像素 `goalColumn` + `assoc` + 软折行断点）。一旦把像素列与源码字符列
 * 相减 / 把字符长度写回像素列，落点就会漂移：宽字符段（M）接窄字符段（i）时无法落在同一条
 * 视觉竖线上，反向按键也回不到原字符位。
 *
 * 结构分隔行集合由调用方传入（`separatorLineSet(state)`）：折叠显示与不可停靠判定共用同一份
 * 集合，本模块只做几何 / 落点计算，不重复判定结构。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { buildLayers, isBlankishLineText, lineContentStart } from "./block-prefix.ts";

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

/** 一次纵向导航的原生结果（第一步 + 连续跨过折叠行之后）。 */
export interface NativeVerticalMove {
  /** 第一次 `moveVertically` 的落点（可能停在折叠行上，用于判定是否跨过分隔行）。 */
  readonly stepped: SelectionRange;
  /**
   * 连续 `moveVertically` 跨过折叠行之后的落点：像素目标列（`goalColumn`）、`assoc`、
   * 软件折行落点全部保留 —— 这是「保持原生视觉目标列」的唯一来源。
   */
  readonly landing: SelectionRange;
}

/**
 * 原生纵向移动：`view.moveVertically` 落在折叠行上时，按同方向**继续原生移动**，直到落在
 * 可停靠的行上（等价于用户过去按的第二次方向键）。
 *
 * 连续的原生移动保留 `goalColumn`（与 contentDOM 左边缘的**像素**距离）、`assoc` 与软折行
 * 落点，因此跨过分隔行之后目标列不会变成「另一个字符列」：宽字符段（M）接窄字符段（i）时
 * 落点像素 x 与原位置一致，反向按键也能回到原字符位。这里不重新计算列号 —— 一旦把像素列
 * 与源码字符列混用，无法从任何一侧还原用户视觉上的目标列。
 */
export function nativeVerticalMove(
  view: EditorView,
  range: SelectionRange,
  direction: "backward" | "forward",
  separatorLines: ReadonlySet<number>,
): NativeVerticalMove {
  const forward = direction === "forward";
  const stepped = view.moveVertically(range, forward);
  let landing = stepped;
  while (separatorLines.has(view.state.doc.lineAt(landing.head).from)) {
    const next = view.moveVertically(landing, forward);
    if (next.head === landing.head) {
      break;
    }
    landing = next;
  }
  return { stepped, landing };
}

/**
 * 上下键跨过结构分隔行后的落点。
 *
 * `move` 是 {@link nativeVerticalMove} 的原生结果（第一步 `stepped` + 跳过折叠行后的 `landing`）。
 * 非边界落点**直接沿用 `landing`**（像素目标列 / assoc / 软折行都保留），不再用源码字符列
 * 重算落点。已经定稿的「段首 ↑ → 前段末 / 段末 ↓ → 后段首」只在同时满足以下条件时改写落点：
 *
 * - 原生命令确实跨过了逻辑行 —— 长段软折行内部的上下移动必须交回原生（旁有分隔行也不能
 *   把光标弹出段落）；
 * - 这次移动跨过的是折叠的结构分隔行：原生第一步落在分隔行上，或分隔行就在移动方向的
 *   相邻行（行高很小时原生会直接跳过它）。分隔行在反方向时不算 —— 那是块自身跳跃；
 * - 光标所在行是**真正非空的正文行** —— 手写可停靠的空行、只有引用 marker 的空行都不是
 *   段落边界，不能让它们重置目标列；
 * - 边界落点用**字符位置**表达（行末 / 内容起点），不复用原生落点的字符长度当像素列；
 *   它是刻意的字符锚点，因此不带像素目标列（下一次纵向移动从落点自身的视觉 x 重新起算）。
 *
 * 返回 null 表示「不是分隔行导航」，调用方交回原生键位（含行内 ← / → 与块自身落点）。
 */
export function separatorVerticalTarget(
  state: EditorState,
  range: SelectionRange,
  move: NativeVerticalMove,
  direction: "backward" | "forward",
  separatorLines: ReadonlySet<number>,
): SelectionRange | null {
  if (!range.empty || separatorLines.size === 0) {
    return null;
  }
  const forward = direction === "forward";
  const step = forward ? 1 : -1;
  const line = state.doc.lineAt(range.head);
  const steppedLine = state.doc.lineAt(move.stepped.head);
  // 原生命令停在同一个逻辑行：软折行内部的上下移动不是分隔行跳跃，交回原生。
  if (steppedLine.number === line.number) {
    return null;
  }
  const adjacentNumber = line.number + step;
  const adjacentLine =
    adjacentNumber >= 1 && adjacentNumber <= state.doc.lines
      ? state.doc.line(adjacentNumber)
      : null;
  const crossesFold =
    separatorLines.has(steppedLine.from) ||
    (adjacentLine !== null && separatorLines.has(adjacentLine.from));
  if (!crossesFold) {
    return null;
  }
  const landingLine = state.doc.lineAt(move.landing.head);
  // 落点仍在折叠行上（同方向已无可停靠行）：交回原生，由选区守卫兜底吸附。
  if (separatorLines.has(landingLine.from)) {
    return null;
  }
  const tree = separatorTree(state);
  const atBoundary =
    !isBlankishLineText(line.text) &&
    (forward ? range.head === line.to : range.head === contentStartOfLine(state, tree, line));
  if (!atBoundary) {
    // 非边界：沿用原生落点（像素目标列 / assoc / 软折行全部保留，手写空行也不重置目标列）。
    return move.landing;
  }
  // 段首按 ↑ 落到上一段末行行末；段末按 ↓ 落到下一段首行行首（Typora 口径）。
  // 边界落点只给字符位置（assoc 沿用原生），不带像素目标列：下一次纵向移动从落点自身的
  // 视觉 x 重新起算，不会把上一段的宽列「复活」到下一行中间。
  const target = forward ? contentStartOfLine(state, tree, landingLine) : landingLine.to;
  return EditorSelection.cursor(target, move.landing.assoc);
}
