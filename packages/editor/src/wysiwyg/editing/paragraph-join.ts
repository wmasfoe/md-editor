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
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { buildLayers, innermostLeaf, lineContentStart } from "./block-prefix.ts";
import { trailingLiteralBackslash } from "./hard-break.ts";
import { LITERAL_BLOCK_RECORD_KINDS } from "./literal-records.ts";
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

/** 行内前缀之后是否只剩空白（引用 `>` 行 / 裸空行）——间隙里的空行判定。 */
function isBlankishLineText(text: string): boolean {
  return /^[ \t>]*$/u.test(text);
}

/** 该行是否落在字面块 / 专有块记录里（代码、表格、HTML、MDX、Frontmatter…）。 */
function insideLiteralBlock(state: EditorState, position: number): boolean {
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return index.at(position).some((record) => LITERAL_BLOCK_RECORD_KINDS.has(record.kind));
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
  const prefix = state.sliceDoc(line.from, contentStart);

  const leaf = innermostLeaf(tree, range.head);
  // 任务项的行内段落由 `Task` 节点承载（`innermostLeaf` 在行尾会解析到它）。
  const leafIsParagraph = leaf?.name === "Paragraph" || leaf?.name === "Task";
  // 当前行内容为空（可见空行 / 容器空段 / 文末空行）。
  // 注意 `>` 单独成行时没有尾随空格，`lineContentStart` 不把它当容器前缀（contentStart 落回行首），
  // 因此这里额外用「整行只有空白与引用 marker」兜底。
  const lineText = state.sliceDoc(line.from, line.to);
  const lineIsBlank = isBlankishLineText(lineText);
  const lineContentEmpty = lineIsBlank || state.sliceDoc(contentStart, line.to).trim().length === 0;
  // 空行的光标落点：内容起点，或（marker 未被识别为前缀时）隐藏 marker 之后的行尾。
  const caretAtLineStart =
    range.head === contentStart || (lineContentEmpty && range.head === line.to);

  if (direction === "backward") {
    if (range.head !== contentStart && !caretAtLineStart) {
      return null;
    }
    if (!lineContentEmpty) {
      // 段首并段（内容行）：上一行必须是折叠分隔行，且两侧同容器前缀。
      if (!leafIsParagraph) {
        return null;
      }
      let number = line.number - 1;
      let skippedSeparators = 0;
      while (number >= 1 && separatorAt(state, state.doc.line(number).from)) {
        number -= 1;
        skippedSeparators += 1;
      }
      const previousContent = number >= 1 ? state.doc.line(number) : null;
      if (!previousContent || skippedSeparators === 0) {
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

    // 空行：一次退格把这条空行与相邻的折叠分隔行收干净，间隙里至少留一条空行
    // （文末没有后续块时不留），光标落到上一段末 —— 与段首并段共用同一段末落点规则。
    if (line.number === state.doc.lines) {
      if (insideLiteralBlock(state, line.from)) {
        return null;
      }
      let number = line.number - 1;
      let skippedSeparators = 0;
      while (number >= 1 && separatorAt(state, state.doc.line(number).from)) {
        number -= 1;
        skippedSeparators += 1;
      }
      const hasMarkers = lineText.trim().length > 0;
      // 单换行尾部（`> text\n`）与原生删除等价：交回原生，不额外吞键。
      if (skippedSeparators === 0 && !hasMarkers) {
        return null;
      }
      const previousContent = number >= 1 ? state.doc.line(number) : null;
      // 跨容器不合并：引用块外的裸空行（虚拟末行）交回原生，保住 VTL 既有语义。
      if (
        !previousContent ||
        !sameLinePrefix(state, prefix, linePrefix(state, tree, previousContent.to - 1))
      ) {
        return null;
      }
      const from = previousContent.to;
      if (from >= line.to) {
        return null;
      }
      return {
        changes: { from, to: line.to },
        selection: EditorSelection.single(from),
        userEvent: "delete.backward",
      };
    }

    const previousLine = state.doc.line(line.number - 1);
    if (!separatorAt(state, previousLine.from)) {
      // 上方不是折叠分隔行：交回原生（手写空行、列表内部空行等既有语义不变）。
      return null;
    }
    const previousContent =
      previousLine.number > 1 ? state.doc.line(previousLine.number - 1) : null;
    if (!previousContent) {
      return null;
    }
    // 间隙里的空行总数（从折叠分隔行往下数）：>=3 时删「分隔行 + 光标空行」仍留 >=1；
    // ==2 时只能删光标这条，绝不把两段合成一段。
    let blanks = 0;
    for (let number = previousLine.number; number <= state.doc.lines; number += 1) {
      if (!isBlankishLineText(state.doc.line(number).text)) {
        break;
      }
      blanks += 1;
    }
    const caret = EditorSelection.single(previousContent.to);
    if (blanks >= 3) {
      // 删「光标这条 + 上方折叠分隔行」两整行（含各自换行与引用 marker）。
      return {
        changes: {
          from: previousLine.from,
          to: line.to + state.lineBreak.length,
          insert: "",
        },
        selection: caret,
        userEvent: "delete.backward",
      };
    }
    return {
      changes: { from: line.from, to: line.to + state.lineBreak.length, insert: "" },
      selection: caret,
      userEvent: "delete.backward",
    };
  }

  // 前向 Delete：可见空行上的对称处理 —— 删「光标这条 + 下方一条空行」，同样保证
  // 间隙里至少留一条空行（绝不把两段合成一段）。折叠分隔行永远是间隙的**第一条**空行，
  // 不会出现在光标下方，所以对称删除作用在下一条空行上；下方已是下一个块时只删光标这条。
  if (lineContentEmpty && line.number < state.doc.lines) {
    if (insideLiteralBlock(state, line.from)) {
      return null;
    }
    let runStart = line.number;
    while (runStart > 1 && isBlankishLineText(state.doc.line(runStart - 1).text)) {
      runStart -= 1;
    }
    let runEnd = line.number;
    while (runEnd < state.doc.lines && isBlankishLineText(state.doc.line(runEnd + 1).text)) {
      runEnd += 1;
    }
    const blanks = runEnd - runStart + 1;
    if (blanks < 2) {
      // 光标就在唯一那条空行上（也就是折叠分隔行本身）：交回原生，绝不并段。
      return null;
    }
    const nextLine = state.doc.line(line.number + 1);
    const caret = EditorSelection.single(line.from);
    if (blanks >= 3 && isBlankishLineText(nextLine.text)) {
      return {
        changes: { from: line.from, to: nextLine.to + state.lineBreak.length, insert: "" },
        selection: caret,
        userEvent: "delete.forward",
      };
    }
    return {
      changes: { from: line.from, to: line.to + state.lineBreak.length, insert: "" },
      selection: caret,
      userEvent: "delete.forward",
    };
  }

  if (!leafIsParagraph || range.head !== line.to) {
    return null;
  }
  // 段末 Delete：光标在段末内容之后，下一行必须是结构分隔行，且再下一行是新段首。
  if (range.head !== line.to) {
    return null;
  }
  const nextLine = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
  // 文末最后一行是空段（引用 / 列表 / 任务的尾部空行）：一次 Delete 把它整行并掉，
  // 不把 `>` / `- ` marker 拼到上一行正文里。判定按**容器前缀之后**的内容，不按整行文本。
  if (
    nextLine &&
    nextLine.number === state.doc.lines &&
    !insideLiteralBlock(state, nextLine.from)
  ) {
    // 解析位置取该行**最后一个字符**：`- [ ] ` 这类行在 `from + 1` 还落在 ListMark 里，
    // 拿不到 Task 层；行尾字符一定在真正的容器链（Item / Task）里。
    const nextProbe = nextLine.to > nextLine.from ? nextLine.to - 1 : nextLine.from;
    const nextLayers = buildLayers(state, tree, nextProbe);
    const nextContentStart = lineContentStart(state, nextLine, nextLayers);
    if (state.sliceDoc(nextContentStart, nextLine.to).trim().length === 0) {
      return {
        changes: { from: line.to, to: nextLine.to },
        selection: EditorSelection.single(line.to),
        userEvent: "delete.forward",
      };
    }
  }
  const separator = nextLine;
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
