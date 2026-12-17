import {
  EditorSelection,
  Prec,
  Transaction,
  type EditorState,
  type StateCommand,
} from "@codemirror/state";
import { keymap, type Command, type EditorView, type KeyBinding } from "@codemirror/view";
import { MARKDOWN_FORMATTING_KEYMAPS } from "@md-editor/core";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";

/**
 * 校验是否可在当前状态下执行结构化/格式化命令
 */
function canRunFormattingCommand(state: EditorState): boolean {
  const projection = state.field(wysiwygProjectionField, false);
  return !projection || projection.compositionGuardRanges.length === 0;
}

function guarded(command: StateCommand): StateCommand {
  return (target) => (canRunFormattingCommand(target.state) ? command(target) : false);
}

export function viewFormattingCommand(command: StateCommand): Command {
  return (view: EditorView) => {
    if (view.composing) {
      return false;
    }
    return command({
      state: view.state,
      dispatch: (transaction) => view.dispatch(transaction),
    });
  };
}

/**
 * 切换行内标记包裹（如 **粗体**、*斜体*、~~删除线~~、`行内代码`、==高亮==）
 *
 * @param delimiter 主定界符（包裹时使用）
 * @param options.alternateDelimiters 额外识别的等价写法（仅用于解包 / 外部包裹检测）。
 *   例：GFM 删除线同时接受 `~` 与 `~~`（#491），主写法 `~~` + 等价写法 `~`。
 */
export function toggleInlineMarkup(
  delimiter: string,
  options: {
    readonly closingDelimiter?: string;
    readonly alternateDelimiters?: readonly string[];
  } = {},
): StateCommand {
  const openDelim = delimiter;
  const closeDelim = options.closingDelimiter ?? delimiter;
  const openLen = openDelim.length;
  // 长的定界符在前，避免 `~~` 被当成两个单字符 `~` 部分匹配。
  const delimiterPairs: readonly { readonly open: string; readonly close: string }[] = [
    { open: openDelim, close: closeDelim },
    ...(options.alternateDelimiters ?? []).map((alt) => ({ open: alt, close: alt })),
  ].toSorted((a, b) => b.open.length - a.open.length);

  return ({ state, dispatch }) => {
    const changes: { from: number; to: number; insert: string }[] = [];
    const newRanges: { anchor: number; head: number }[] = [];

    // 从后往前处理各选区以防偏移错乱
    const sortedRanges = state.selection.ranges.toSorted((a, b) => b.from - a.from);

    for (const range of sortedRanges) {
      if (range.empty) {
        const pos = range.from;
        // 检查光标是否正好处于 delimiter 内侧：delim|delim
        const wrappedPair = delimiterPairs.find(
          (pair) =>
            state.sliceDoc(Math.max(0, pos - pair.open.length), pos) === pair.open &&
            state.sliceDoc(pos, Math.min(state.doc.length, pos + pair.close.length)) === pair.close,
        );

        if (wrappedPair) {
          // 解包：删除前后定界符
          changes.push({
            from: pos - wrappedPair.open.length,
            to: pos + wrappedPair.close.length,
            insert: "",
          });
          newRanges.push({
            anchor: pos - wrappedPair.open.length,
            head: pos - wrappedPair.open.length,
          });
        } else {
          // 插入一对定界符，并将光标置于其中
          changes.push({ from: pos, to: pos, insert: `${openDelim}${closeDelim}` });
          newRanges.push({ anchor: pos + openLen, head: pos + openLen });
        }
      } else {
        const from = range.from;
        const to = range.to;
        const selectedText = state.sliceDoc(from, to);

        // 1. 选区本身是否首尾自带有 delimiter（含等价写法，如 `~text~`）
        const selfWrappedPair = delimiterPairs.find(
          (pair) =>
            selectedText.length >= pair.open.length + pair.close.length &&
            selectedText.startsWith(pair.open) &&
            selectedText.endsWith(pair.close),
        );
        if (selfWrappedPair) {
          const unwrapped = selectedText.slice(
            selfWrappedPair.open.length,
            selectedText.length - selfWrappedPair.close.length,
          );
          changes.push({ from, to, insert: unwrapped });
          newRanges.push({ anchor: from, head: from + unwrapped.length });
          continue;
        }

        // 2. 选区外部是否被 delimiter 紧密包裹
        const outerWrappedPair = delimiterPairs.find(
          (pair) =>
            state.sliceDoc(Math.max(0, from - pair.open.length), from) === pair.open &&
            state.sliceDoc(to, Math.min(state.doc.length, to + pair.close.length)) === pair.close,
        );
        if (outerWrappedPair) {
          const outerOpenLength = outerWrappedPair.open.length;
          const outerCloseLength = outerWrappedPair.close.length;
          changes.push({
            from: from - outerOpenLength,
            to: to + outerCloseLength,
            insert: selectedText,
          });
          newRanges.push({
            anchor: from - outerOpenLength,
            head: from - outerOpenLength + selectedText.length,
          });
          continue;
        }

        // 3. 正常包裹
        const wrapped = `${openDelim}${selectedText}${closeDelim}`;
        changes.push({ from, to, insert: wrapped });
        newRanges.push({ anchor: from + openLen, head: from + openLen + selectedText.length });
      }
    }

    const finalRanges = newRanges.toReversed();

    dispatch(
      state.update({
        changes,
        selection: EditorSelection.create(
          finalRanges.map((r) => EditorSelection.range(r.anchor, r.head)),
        ),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.format",
      }),
    );
    return true;
  };
}

/**
 * 插入或包裹链接 [text](url)
 */
export const insertOrWrapLinkCommand: StateCommand = ({ state, dispatch }) => {
  const main = state.selection.main;
  if (main.empty) {
    const pos = main.from;
    dispatch(
      state.update({
        changes: { from: pos, to: pos, insert: "[](url)" },
        selection: EditorSelection.cursor(pos + 1),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.format",
      }),
    );
    return true;
  }

  const selectedText = state.sliceDoc(main.from, main.to);
  // 如果已是 [text](url) 形式，解包为 text
  const linkMatch = /^\[(.*?)\]\((.*?)\)$/.exec(selectedText);
  if (linkMatch) {
    const innerText = linkMatch[1] ?? "";
    dispatch(
      state.update({
        changes: { from: main.from, to: main.to, insert: innerText },
        selection: EditorSelection.range(main.from, main.from + innerText.length),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.format",
      }),
    );
    return true;
  }

  const wrapped = `[${selectedText}](url)`;
  dispatch(
    state.update({
      changes: { from: main.from, to: main.to, insert: wrapped },
      // 选中 "url" 占位符，方便用户直接输入/粘贴链接
      selection: EditorSelection.range(
        main.from + selectedText.length + 3,
        main.from + selectedText.length + 6,
      ),
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

/**
 * 插入独立代码块 ```\n\n```
 */
export const insertCodeBlockCommand: StateCommand = ({ state, dispatch }) => {
  const main = state.selection.main;
  const line = state.doc.lineAt(main.head);
  const selectedText = state.sliceDoc(main.from, main.to);

  let insertText = "";
  let cursorOffset = 0;

  if (main.empty) {
    const prefix = line.text.length > 0 ? "\n" : "";
    insertText = `${prefix}\`\`\`\n\n\`\`\`\n`;
    cursorOffset = prefix.length + 4; // 光标停在代码块内容第一行
  } else {
    insertText = `\`\`\`\n${selectedText}\n\`\`\`\n`;
    cursorOffset = 4;
  }

  dispatch(
    state.update({
      changes: { from: main.from, to: main.to, insert: insertText },
      selection: EditorSelection.cursor(main.from + cursorOffset),
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

/**
 * 切换标题级别（1-6 级）或转为普通段落（0 级）
 */
export function toggleHeadingLevel(level: number): StateCommand {
  return ({ state, dispatch }) => {
    const changes: { from: number; to: number; insert: string }[] = [];
    const linesTouched = new Set<number>();

    for (const range of state.selection.ranges) {
      const startLine = state.doc.lineAt(range.from).number;
      const endLine = state.doc.lineAt(range.to).number;
      for (let ln = startLine; ln <= endLine; ln++) {
        linesTouched.add(ln);
      }
    }

    const sortedLines = [...linesTouched].toSorted((a, b) => b - a);

    for (const lineNum of sortedLines) {
      const line = state.doc.line(lineNum);
      const text = line.text;
      const headingMatch = /^(#{1,6})\s+/.exec(text);

      if (level === 0) {
        // 转为普通段落：移除已有标题标记
        if (headingMatch) {
          changes.push({ from: line.from, to: line.from + headingMatch[0].length, insert: "" });
        }
      } else {
        const targetPrefix = `${"#".repeat(level)} `;
        if (headingMatch) {
          if (headingMatch[1].length === level) {
            // 当前正好是该级别：反转清除标题（转为段落）
            changes.push({ from: line.from, to: line.from + headingMatch[0].length, insert: "" });
          } else {
            // 切换为目标级别
            changes.push({
              from: line.from,
              to: line.from + headingMatch[0].length,
              insert: targetPrefix,
            });
          }
        } else {
          // 当前为普通行：在行首插入标题前缀
          changes.push({ from: line.from, to: line.from, insert: targetPrefix });
        }
      }
    }

    if (changes.length === 0) {
      return false;
    }

    dispatch(
      state.update({
        changes,
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.format",
      }),
    );
    return true;
  };
}

/**
 * 切换引用块（> ）
 */
export const toggleBlockquoteCommand: StateCommand = ({ state, dispatch }) => {
  const linesTouched = new Set<number>();

  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      linesTouched.add(ln);
    }
  }

  const sortedLines = [...linesTouched].toSorted((a, b) => b - a);
  const changes: { from: number; to: number; insert: string }[] = [];

  // 判断是否所有选中行都已经是以 "> " 开头
  const allQuoted = [...linesTouched].every((ln) => /^>\s?/.test(state.doc.line(ln).text));

  for (const lineNum of sortedLines) {
    const line = state.doc.line(lineNum);
    const quoteMatch = /^>\s?/.exec(line.text);
    if (allQuoted && quoteMatch) {
      // 全部已引用 -> 统一解引
      changes.push({ from: line.from, to: line.from + quoteMatch[0].length, insert: "" });
    } else if (!allQuoted && !quoteMatch) {
      // 加引用
      changes.push({ from: line.from, to: line.from, insert: "> " });
    }
  }

  if (changes.length === 0) {
    return false;
  }

  dispatch(
    state.update({
      changes,
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

/**
 * 切换无序列表项（- ）
 */
export const toggleBulletListCommand: StateCommand = ({ state, dispatch }) => {
  const linesTouched = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      linesTouched.add(ln);
    }
  }

  const sortedLines = [...linesTouched].toSorted((a, b) => b - a);
  const allBulleted = [...linesTouched].every((ln) => /^\s*[-*+]\s+/.test(state.doc.line(ln).text));
  const changes: { from: number; to: number; insert: string }[] = [];

  for (const lineNum of sortedLines) {
    const line = state.doc.line(lineNum);
    const bulletMatch = /^(\s*)([-*+]\s+)/.exec(line.text);
    if (allBulleted && bulletMatch) {
      changes.push({
        from: line.from + bulletMatch[1].length,
        to: line.from + bulletMatch[0].length,
        insert: "",
      });
    } else if (!allBulleted) {
      if (bulletMatch) {
        // 已有其他 bullet，保持
      } else {
        const indentMatch = /^(\s*)/.exec(line.text);
        const indentLen = indentMatch ? indentMatch[1].length : 0;
        changes.push({ from: line.from + indentLen, to: line.from + indentLen, insert: "- " });
      }
    }
  }

  if (changes.length === 0) {
    return false;
  }

  dispatch(
    state.update({
      changes,
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

/**
 * 切换有序列表项（1. 2. 3. ）
 */
export const toggleOrderedListCommand: StateCommand = ({ state, dispatch }) => {
  const linesTouched = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      linesTouched.add(ln);
    }
  }

  const sortedLines = [...linesTouched].toSorted((a, b) => a - b);
  const allOrdered = sortedLines.every((ln) => /^\s*\d+\.\s+/.test(state.doc.line(ln).text));
  const changes: { from: number; to: number; insert: string }[] = [];

  let orderIndex = 1;
  // 从后往前构建 changes
  for (const lineNum of sortedLines.toReversed()) {
    const line = state.doc.line(lineNum);
    const orderMatch = /^(\s*)(\d+\.\s+)/.exec(line.text);
    if (allOrdered && orderMatch) {
      changes.push({
        from: line.from + orderMatch[1].length,
        to: line.from + orderMatch[0].length,
        insert: "",
      });
    }
  }

  if (!allOrdered) {
    for (const lineNum of sortedLines) {
      const line = state.doc.line(lineNum);
      const orderMatch = /^(\s*)(\d+\.\s+)/.exec(line.text);
      if (!orderMatch) {
        const indentMatch = /^(\s*)/.exec(line.text);
        const indentLen = indentMatch ? indentMatch[1].length : 0;
        changes.push({
          from: line.from + indentLen,
          to: line.from + indentLen,
          insert: `${orderIndex}. `,
        });
      }
      orderIndex++;
    }
  }

  if (changes.length === 0) {
    return false;
  }

  dispatch(
    state.update({
      changes,
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

/**
 * 切换任务列表项（- [ ] ）
 */
export const toggleTaskListCommand: StateCommand = ({ state, dispatch }) => {
  const linesTouched = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      linesTouched.add(ln);
    }
  }

  const sortedLines = [...linesTouched].toSorted((a, b) => b - a);
  const allTask = [...linesTouched].every((ln) =>
    /^\s*[-*+]\s+\[[ xX]\]\s+/.test(state.doc.line(ln).text),
  );
  const changes: { from: number; to: number; insert: string }[] = [];

  for (const lineNum of sortedLines) {
    const line = state.doc.line(lineNum);
    const taskMatch = /^(\s*)([-*+]\s+\[[ xX]\]\s+)/.exec(line.text);
    if (allTask && taskMatch) {
      changes.push({
        from: line.from + taskMatch[1].length,
        to: line.from + taskMatch[0].length,
        insert: "",
      });
    } else if (!allTask) {
      if (taskMatch) {
        // 已是任务项
      } else {
        const bulletMatch = /^(\s*)([-*+]\s+)/.exec(line.text);
        if (bulletMatch) {
          changes.push({
            from: line.from + bulletMatch[0].length,
            to: line.from + bulletMatch[0].length,
            insert: "[ ] ",
          });
        } else {
          const indentMatch = /^(\s*)/.exec(line.text);
          const indentLen = indentMatch ? indentMatch[1].length : 0;
          changes.push({
            from: line.from + indentLen,
            to: line.from + indentLen,
            insert: "- [ ] ",
          });
        }
      }
    }
  }

  if (changes.length === 0) {
    return false;
  }

  dispatch(
    state.update({
      changes,
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.format",
    }),
  );
  return true;
};

// 导出包装好受保护守卫的标准格式命令
/** @internal */
export const toggleBold: StateCommand = guarded(toggleInlineMarkup("**"));
/** @internal */
export const toggleItalic: StateCommand = guarded(toggleInlineMarkup("*"));
/** @internal */
export const toggleStrikethrough: StateCommand = guarded(
  // GFM 删除线同时接受单 / 双波浪号（§6.5 #491）：解包 / 外部包裹检测必须一并识别 `~`，
  // 否则选中 `~there~` 再按一次会包成 `~~~there~~~`（按 #493 三个以上不转换，删除线直接消失）。
  toggleInlineMarkup("~~", { alternateDelimiters: ["~"] }),
);
/** @internal */
export const toggleInlineCode: StateCommand = guarded(toggleInlineMarkup("`"));
/** @internal */
export const toggleHighlight: StateCommand = guarded(toggleInlineMarkup("=="));
/** @internal */
export const insertOrWrapLink: StateCommand = guarded(insertOrWrapLinkCommand);
/** @internal */
export const insertCodeBlock: StateCommand = guarded(insertCodeBlockCommand);
/** @internal */
export const toggleBlockquote: StateCommand = guarded(toggleBlockquoteCommand);
/** @internal */
export const toggleBulletList: StateCommand = guarded(toggleBulletListCommand);
/** @internal */
export const toggleOrderedList: StateCommand = guarded(toggleOrderedListCommand);
/** @internal */
export const toggleTaskList: StateCommand = guarded(toggleTaskListCommand);
/** @internal */
export const setParagraph: StateCommand = guarded(toggleHeadingLevel(0));
/** @internal */
export const setHeading1: StateCommand = guarded(toggleHeadingLevel(1));
/** @internal */
export const setHeading2: StateCommand = guarded(toggleHeadingLevel(2));
/** @internal */
export const setHeading3: StateCommand = guarded(toggleHeadingLevel(3));
/** @internal */
export const setHeading4: StateCommand = guarded(toggleHeadingLevel(4));
/** @internal */
export const setHeading5: StateCommand = guarded(toggleHeadingLevel(5));
/** @internal */
export const setHeading6: StateCommand = guarded(toggleHeadingLevel(6));

export const FORMATTING_COMMAND_MAP: Record<string, StateCommand> = {
  "format.bold": toggleBold,
  "format.italic": toggleItalic,
  "format.strikethrough": toggleStrikethrough,
  "format.inlineCode": toggleInlineCode,
  "format.highlight": toggleHighlight,
  "format.codeBlock": insertCodeBlock,
  "format.blockquote": toggleBlockquote,
  "format.bulletList": toggleBulletList,
  "format.orderedList": toggleOrderedList,
  "format.taskList": toggleTaskList,
  "format.paragraph": setParagraph,
  "format.heading1": setHeading1,
  "format.heading2": setHeading2,
  "format.heading3": setHeading3,
  "format.heading4": setHeading4,
  "format.heading5": setHeading5,
  "format.heading6": setHeading6,
};

/**
 * 在指定 EditorView 上执行特定的格式化命令
 */
export function executeFormattingCommand(view: EditorView, commandId: string): boolean {
  const cmd = FORMATTING_COMMAND_MAP[commandId];
  if (!cmd) {
    return false;
  }
  return viewFormattingCommand(cmd)(view);
}

/**
 * 规范化 CodeMirror keymap 键位字符串。
 *
 * CodeMirror (@codemirror/view keymap) 对单个大写字母键名的匹配语义是「需要按 Shift」。
 * 例如传入 "Mod-B" 会被解析为 Cmd+Shift+B，从而导致普通的 Cmd+B 无法匹配。
 * 本函数将键位组合中的字母按键（最后一段）规范化为小写，确保无论传入 "Mod-B" 还是 "Mod-b"
 * 均能被正确识别为无需按 Shift 的普通组合键；如需 Shift 则明确带有 Shift 修饰符（如 "Mod-Shift-s"）。
 * @internal
 */
export function normalizeCodeMirrorKey(chord: string): string {
  if (!chord) {
    return chord;
  }
  const parts = chord.split("-");
  const last = parts[parts.length - 1];
  if (/^[A-Za-z]$/.test(last)) {
    parts[parts.length - 1] = last.toLowerCase();
    return parts.join("-");
  }
  return chord;
}

/**
 * 创建 Markdown 常用格式化快捷键的**绑定表**（不含优先级与 `keymap` 包装）。
 *
 * 单独导出的原因是测试需要拿到 binding 对象本身来断言"谁在整栈里先命中"，
 * 而 `createMarkdownFormattingKeymap` 返回的是不透明的 `Extension`。
 * @internal
 */
export function createMarkdownFormattingBindings(
  customKeymaps?: ReadonlyMap<string, string>,
): readonly KeyBinding[] {
  // 默认 chord 的唯一事实来源在 `@md-editor/core`，编辑器不再抄字串。
  const defaults = new Map(MARKDOWN_FORMATTING_KEYMAPS.map((entry) => [entry.id, entry.key]));

  /**
   * 取生效 chord。
   *
   * - `customKeymaps` 缺省 → 全部用默认 chord（裸编辑器开箱可用）；
   * - 传了 `customKeymaps` → 它**是权威表**（宿主用 `resolveKeymaps()` 合并过默认值与用户覆盖），
   *   没列出的 id 视为已解绑，不再回退到默认值 —— 否则“解绑”永远解不掉。
   */
  const getKey = (commandId: string) => {
    const raw =
      customKeymaps === undefined ? defaults.get(commandId) : customKeymaps.get(commandId);
    return raw ? normalizeCodeMirrorKey(raw) : "";
  };

  const primaries = [
    { key: getKey("format.bold"), run: viewFormattingCommand(toggleBold) },
    { key: getKey("format.italic"), run: viewFormattingCommand(toggleItalic) },
    { key: getKey("format.inlineCode"), run: viewFormattingCommand(toggleInlineCode) },
    { key: getKey("format.strikethrough"), run: viewFormattingCommand(toggleStrikethrough) },
    { key: getKey("format.highlight"), run: viewFormattingCommand(toggleHighlight) },
    { key: getKey("format.blockquote"), run: viewFormattingCommand(toggleBlockquote) },
    { key: getKey("format.codeBlock"), run: viewFormattingCommand(insertCodeBlock) },
    { key: getKey("format.bulletList"), run: viewFormattingCommand(toggleBulletList) },
    { key: getKey("format.orderedList"), run: viewFormattingCommand(toggleOrderedList) },
    { key: getKey("format.taskList"), run: viewFormattingCommand(toggleTaskList) },
    { key: getKey("format.paragraph"), run: viewFormattingCommand(setParagraph) },
    { key: getKey("format.heading1"), run: viewFormattingCommand(setHeading1) },
    { key: getKey("format.heading2"), run: viewFormattingCommand(setHeading2) },
    { key: getKey("format.heading3"), run: viewFormattingCommand(setHeading3) },
    { key: getKey("format.heading4"), run: viewFormattingCommand(setHeading4) },
    { key: getKey("format.heading5"), run: viewFormattingCommand(setHeading5) },
    { key: getKey("format.heading6"), run: viewFormattingCommand(setHeading6) },
  ];

  /**
   * 固定别名：不是用户可改写的默认值，因此不进 core 的默认表。
   *
   * `gate` 指“跟哪个主键同生共死”：宿主把该命令解绑后，别名也不能继续生效，
   * 否则“解绑”只解了一半。
   * 插入链接（`Mod-l` / `Mod-Shift-l`）在 core 里没有对应命令条目（它只是行内标记操作），
   * 因此不设 gate，始终生效。
   */
  const aliases: Array<{
    readonly key: string;
    readonly run: Command;
    readonly gate?: string;
  }> = [
    // 注：编辑器侧不再绑 Mod-k —— 全局命令面板拥有该 chord（桌面惯例），
    // 且曾在双层注册时每次唤面板都额外插入 `[](url)`（E2E 探针实证）。
    // 分工决议见 docs/agent/review/ux_interaction_audit_and_bugs.md 问题#4：
    // 编辑器内插链接用 Mod-l / Mod-Shift-l。
    { key: "Mod-l", run: viewFormattingCommand(insertOrWrapLink) },
    { key: "Mod-Shift-l", run: viewFormattingCommand(insertOrWrapLink) },
    { key: "Mod-`", run: viewFormattingCommand(toggleInlineCode), gate: "format.inlineCode" },
    // 兼容传统删除线备用快捷键 Mod-Shift-x
    {
      key: "Mod-Shift-x",
      run: viewFormattingCommand(toggleStrikethrough),
      gate: "format.strikethrough",
    },
    // 兼容传统代码块备用快捷键 Mod-Shift-k
    { key: "Mod-Shift-k", run: viewFormattingCommand(insertCodeBlock), gate: "format.codeBlock" },
  ];

  const enabled = (gate: string | undefined) => gate === undefined || getKey(gate).length > 0;

  return [
    ...primaries,
    ...aliases
      .filter((alias) => enabled(alias.gate))
      .map((alias) => ({
        key: alias.key,
        run: alias.run,
      })),
  ].filter((binding) => Boolean(binding.key));
}

/**
 * 创建 Markdown 常用格式化快捷键扩展，支持传入自定义键位映射。
 *
 * 为什么是 `Prec.high`（而不是默认优先级）：生产根扩展把 CodeMirror `defaultKeymap`
 * 装在前面（`renderer/controller/root-extensions.ts`），而 `keymap` facet 先命中先赢。
 * 不提权的话，`Mod-Shift-k` 会被上游 `deleteLine` 吃掉（实测：整行被删，而不是插代码块），
 * `Mod-i` 会被 `selectParentSyntax` 吃掉。
 *
 * 为什么不是 `Prec.highest`：`highest` 已被本编辑器的 `Tab` 仲裁
 * （`wysiwyg/input/tab-arbiter-command.ts`）与 HTML 源码块键位
 * （`wysiwyg/projections/html-projection.ts`）占用，且库不该占最高层，
 * 要给宿主 / 插件留出 `Prec.highest` 再盖一层的余地。
 *
 * 优先级写在函数内部，因此两处构造点（WYSIWYG 投影装配、`setKeymaps`
 * 运行期 reconfigure）自动一致 —— 否则用户改一次快捷键后特权会掉回默认。
 * @internal
 */
export function createMarkdownFormattingKeymap(customKeymaps?: ReadonlyMap<string, string>) {
  return Prec.high(keymap.of(createMarkdownFormattingBindings(customKeymaps)));
}
