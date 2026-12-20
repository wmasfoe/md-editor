/**
 * @file hard-break-typed-marker.ts
 * @description 「最近一次真实键入的换行标记」状态与判定。
 *
 * 为什么需要独立模块：普通 Enter 原本只按文档后缀判断（奇数个反斜杠 / 两个以上空格），
 * 无法区分「刚敲下这个反斜杠」和「打开文档时它就在那里」。结果是旧的字面反斜杠被
 * 升级成硬换行、原字符消失（cde78655 复审的 BLOCK）。这里只记录**真实按键**写入的
 * 标记位置与文本：不依赖时钟、不复制历史、不扫描全文；任何非输入类改动（粘贴、
 * 外部载入、整篇替换、切模式、撤销/重做、移动选区后再回来）都会让记录失效。
 */

import {
  type ChangeSet,
  type EditorState,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";

/** 整篇替换（外部载入/换文档）会让「刚手打」记录失效。 */
function replacesWholeDocument(transaction: {
  readonly changes: ChangeSet;
  readonly startState: EditorState;
}): boolean {
  const length = transaction.startState.doc.length;
  if (length === 0) {
    return false;
  }
  let whole = false;
  transaction.changes.iterChangedRanges((fromA, toA) => {
    if (fromA === 0 && toA === length) {
      whole = true;
    }
  });
  return whole;
}

/**
 * 「最近一次真实键入的换行标记」——用于区分**用户刚手打**的标记与旧文本里本来就有的字面标记。
 *
 * 为什么需要独立状态：普通 Enter 原本只按文档后缀判断（奇数个反斜杠 / 两个以上空格），
 * 无法区分「刚敲下这个反斜杠」和「打开文档时它就在那里」。结果是旧的字面反斜杠被
 * 升级成硬换行、原字符消失。这里只记录**真实按键**写入的标记位置与文本，不依赖时钟、
 * 不复制历史、不扫描全文；任何非输入类改动（粘贴、外部载入、整篇替换、切模式、
 * 撤销/重做、移动选区后再回来）都会让记录失效。
 */
interface RecentTypedMarker {
  /** 标记在文档中的起点 */
  readonly from: number;
  /** 标记文本（`\\` 或若干空格） */
  readonly text: string;
}

export const setRecentTypedMarkerEffect = StateEffect.define<RecentTypedMarker | null>();

export const recentTypedMarkerField = StateField.define<RecentTypedMarker | null>({
  create() {
    return null;
  },
  update(previous, transaction) {
    if ((transaction.state.field(editorModeField, false) ?? "wysiwyg") === "source") {
      return null;
    }
    // 只有显式声明「这是刚键入的标记」的事务才建立记录。
    const declared = transaction.effects.find((effect) => effect.is(setRecentTypedMarkerEffect));
    if (declared) {
      return declared.value;
    }
    if (!transaction.docChanged) {
      // 选区改变、模式切换、撤销重做等都不算「刚手打」。
      return transaction.selection !== transaction.startState.selection ? null : previous;
    }
    if (replacesWholeDocument(transaction)) {
      return null;
    }
    // 只有用户真实键入（input.type）才建立/延续记录；粘贴、外部载入、删除一律失效。
    if (!transaction.isUserEvent("input.type")) {
      return null;
    }
    // 从这次键入本身推断「刚敲下的标记」：纯反斜杠或纯空格的单点插入。
    const typed = typedMarkerFromChange(transaction);
    if (typed) {
      return typed;
    }
    if (previous === null) {
      return null;
    }
    return { from: transaction.changes.mapPos(previous.from, -1), text: previous.text };
  },
});

/**
 * 从一次 `input.type` 事务里读出「刚敲下的标记」：必须是单点插入，且插入内容
 * 全是反斜杠或全是空格。其余情况（普通文字、多字符、替换）返回 null。
 */
export function typedMarkerFromChange(transaction: Transaction): RecentTypedMarker | null {
  let found: RecentTypedMarker | null = null;
  transaction.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    if (found !== null || fromA !== toA || toB <= fromB) {
      return;
    }
    const text = inserted.toString();
    if (!(text.length > 0 && (text === "\\" || /^ +$/u.test(text)))) {
      return;
    }
    // 与紧邻左侧的同类字符合并成一段（逐字键入两个空格时算同一处标记）。
    const before = transaction.startState.doc.toString();
    let start = fromB;
    if (text[0] === "\\") {
      while (start > 0 && before[start - 1] === "\\") {
        start -= 1;
      }
    } else {
      while (start > 0 && before[start - 1] === " ") {
        start -= 1;
      }
    }
    const mergedLength = fromB - start + text.length;
    found = {
      from: start,
      text: text[0] === "\\" ? "\\".repeat(mergedLength) : " ".repeat(mergedLength),
    };
  });
  return found;
}

/** 记录一次真实键入的标记字符（供普通 Enter 判定「刚手打」）。 */
export function recordTypedMarker(view: EditorView, from: number, text: string): void {
  const state = view.state;
  const before = state.doc.sliceString(Math.max(0, from - text.length), from);
  const merged = before + text;
  // 连续的同类标记合并成一段（例如逐字敲出两个空格）。
  let start = from;
  if (text === "\\") {
    while (start > 0 && state.doc.sliceString(start - 1, start) === "\\") {
      start -= 1;
    }
  } else {
    while (start > 0 && state.doc.sliceString(start - 1, start) === " ") {
      start -= 1;
    }
  }
  view.dispatch({
    effects: setRecentTypedMarkerEffect.of({ from: start, text: merged }),
    annotations: [Transaction.addToHistory.of(false)],
  });
}

/** 该位置的标记是否是用户刚刚真实键入的那一个（文本与起点都要吻合）。 */
export function isRecentlyTypedMarker(state: EditorState, from: number, text: string): boolean {
  const recent = state.field(recentTypedMarkerField, false);
  if (!recent) {
    return false;
  }
  return recent.from === from && recent.text === text;
}

/** 光标前的硬换行标记文本（至少两个 ASCII 行尾空格，或奇数个反斜杠中的最后一个）。 */
export interface TrailingHardBreakMarker {
  readonly text: string;
}

/** 读取行内光标前的硬换行标记；只回答「文档后缀长什么样」，不代表是刚手打的。 */
export function trailingHardBreakMarker(before: string): TrailingHardBreakMarker | null {
  const spaces = / {2,}$/u.exec(before)?.[0];
  if (spaces) {
    return { text: spaces };
  }
  let count = 0;
  for (let index = before.length - 1; index >= 0 && before[index] === "\\"; index -= 1) {
    count += 1;
  }
  return count % 2 === 1 ? { text: "\\" } : null;
}

/**
 * 光标前的反斜杠是否处于**真实路径上下文**（盘符绝对路径或 UNC 路径）的尾部。
 *
 * 只认两种精确形状，不泛化成「含反斜杠都是路径」：
 * - 盘符绝对路径：`C:\`、`C:\notes\`（单个 ASCII 字母 + 冒号 + 反斜杠起头）；
 * - UNC 路径：`\\host\folder\`（两个反斜杠起头）。
 *
 * 命中时即使标记是刚手打的，也必须保持字面——否则 Windows 路径会被升级成硬换行。
 */
export function endsWithPathTail(source: string, position: number): boolean {
  const before = source.slice(0, position);
  if (!before.endsWith("\\")) {
    return false;
  }
  // 取当前行内、光标之前的文本（路径不会跨行）。
  const lineStart = before.lastIndexOf("\n") + 1;
  const line = before.slice(lineStart);
  // 光标前若存在**成对行内代码**，说明路径在代码跨度里、正文仍在继续：
  // `打开 \`C:\\work\\file\` 后面写甲\\` 的尾部反斜杠是普通手打标记，不是路径。
  if (line.includes("`")) {
    return false;
  }
  // 盘符绝对路径：`C:\...`，目录名可含空格（`C:\Program Files\Project A`）。
  // 允许前缀文字（`路径 C:\work\`、`路径：D:\文档\`），但盘符前紧贴字母数字时
  // 不算路径起点（`abcC:\` 仍按普通正文）。
  if (/(?:^|[^\\A-Za-z0-9])[A-Za-z]:\\/u.test(line)) {
    return true;
  }
  // UNC 路径：`\\host\...`，同样允许目录名含空格与前缀文字。
  return /(?:^|[^\\])\\\\[^\\]+\\/u.test(line);
}

/**
 * 引用续行前是否需要补一个 ASCII 保护空格。
 *
 * 只处理一种精确形状：光标前是**奇数个连续字面反斜杠**且它们不是刚手打的标记。
 * 这种情况下 `反斜杠 + LF + 前缀` 会被 cmark 解析成真正的硬换行并吞掉反斜杠，
 * 补一个空格后实测为「字面反斜杠 + 软换行」，原文与撤销都精确还原。
 * 刚手打的标记（用户明确要换行）与偶数个反斜杠（自行配成转义）都不补。
 */
export function quoteContinuationGuard(state: EditorState, head: number): string {
  let count = 0;
  for (let index = head - 1; index >= 0; index -= 1) {
    if (state.doc.sliceString(index, index + 1) !== "\\") {
      break;
    }
    count += 1;
  }
  if (count === 0 || count % 2 === 0) {
    return "";
  }
  if (isRecentlyTypedMarker(state, head - 1, "\\")) {
    return "";
  }
  return " ";
}
