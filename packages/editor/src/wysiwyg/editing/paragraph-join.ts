/**
 * @file paragraph-join.ts
 * @description 段落边界上的「段首 Backspace / 段末 Delete」：跨过结构分隔行直接合并两段。
 *
 * ## 为什么必须绕过分隔行
 *
 * 段落之间的空行现在被折叠成段落间距（`paragraph-separator.ts`），它不在光标序列里。
 * 若仍交给原生 Backspace，第一次按键只会删掉空行里的一个换行（中间态：两段被并成一段
 * 软换行文本），用户要按两次才能删掉字符，且中间态可能改变解析结构。这里把整条分隔
 * 与两侧换行一次删掉，得到一段连续文本 —— **一次操作一个事务**。
 *
 * ## 只合并「同容器」的正文段落
 *
 * 两侧行首容器前缀必须完全一致（同为顶层正文、或同一层引用）。跨容器（例如引用后的
 * 正文段、列表后的正文段）不做合并：那会改变容器结构，交回既有命令的既有语义。
 */

import { ensureSyntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state";
import { editorModeField } from "../../mode.ts";
import { buildLayers, innermostLeaf, lineContentStart } from "./block-prefix.ts";
import { trailingLiteralBackslash } from "./hard-break.ts";
import { separatorAt } from "./paragraph-separator.ts";

/** 段落合并计划（与 Enter 计划同形：单事务派发）。 */
export interface ParagraphJoinPlan {
  readonly changes: ChangeSpec | readonly ChangeSpec[];
  readonly selection: EditorSelection;
  readonly userEvent: string;
}

function sameLinePrefix(state: EditorState, left: string, right: string): boolean {
  return left === right;
}

/** 光标所在行的容器前缀原文（引用 marker / 列表缩进），用于判断两侧是否同容器。 */
function linePrefix(
  state: EditorState,
  tree: NonNullable<ReturnType<typeof ensureSyntaxTree>>,
  from: number,
): string {
  const line = state.doc.lineAt(from);
  const layers = buildLayers(state, tree, Math.min(line.to, Math.max(line.from, from)));
  const start = lineContentStart(state, line, layers);
  return state.sliceDoc(line.from, start);
}

export function paragraphJoinPlan(
  state: EditorState,
  range: SelectionRange,
  direction: "backward" | "forward",
): ParagraphJoinPlan | null {
  if (!range.empty || state.field(editorModeField, false) === "source") {
    return null;
  }
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, range.head + 1), 0);
  if (!tree) {
    return null;
  }
  const line = state.doc.lineAt(range.head);
  const layers = buildLayers(state, tree, range.head);
  const contentStart = lineContentStart(state, line, layers);
  const leaf = innermostLeaf(tree, range.head);
  if (!leaf || leaf.name !== "Paragraph") {
    return null;
  }
  const prefix = state.sliceDoc(line.from, contentStart);

  if (direction === "backward") {
    if (range.head !== contentStart) {
      return null;
    }
    const separator = line.number > 1 ? state.doc.line(line.number - 1) : null;
    if (!separator || !separatorAt(state, separator.from)) {
      return null;
    }
    const previousContent = separator.number > 1 ? state.doc.line(separator.number - 1) : null;
    if (!previousContent) {
      return null;
    }
    if (!sameLinePrefix(state, prefix, linePrefix(state, tree, previousContent.to - 1))) {
      return null;
    }
    // 上一段末行本身带硬换行时，换行里的反斜杠要保留：只删分隔行的换行，
    // 两段以硬换行相连（不把反斜杠的换行也删掉，否则反斜杠会去转义下一段首字符）。
    // 此时保留当前行的容器前缀（引用 `> ` 不能被吃掉，否则引用竖线在续行断开）。
    // 只用形状判断（不删字节）：保留换行后该反斜杠会成为真正的硬换行。
    const hardBreak = trailingLiteralBackslash(state, previousContent.number);
    const from = hardBreak === null ? previousContent.to : previousContent.to + 1;
    const to = hardBreak ? line.from : contentStart;
    const removed = to - from;
    if (removed <= 0) {
      return null;
    }
    return {
      changes: { from, to, insert: "" },
      selection: EditorSelection.single(contentStart - removed),
      userEvent: "delete.backward",
    };
  }

  // 段末 Delete：光标在段末内容之后，下一行必须是结构分隔行，且再下一行是新段首。
  if (range.head !== line.to) {
    return null;
  }
  const separator = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  if (!separator || !separatorAt(state, separator.from)) {
    return null;
  }
  const nextContent =
    separator.number < state.doc.lines ? state.doc.line(separator.number + 1) : null;
  if (!nextContent) {
    return null;
  }
  const nextLayers = buildLayers(state, tree, Math.min(nextContent.to, nextContent.from + 1));
  const nextContentStart = lineContentStart(state, nextContent, nextLayers);
  if (!sameLinePrefix(state, prefix, state.sliceDoc(nextContent.from, nextContentStart))) {
    return null;
  }
  return {
    changes: { from: line.to, to: nextContentStart, insert: "" },
    selection: EditorSelection.single(line.to),
    userEvent: "delete.forward",
  };
}
