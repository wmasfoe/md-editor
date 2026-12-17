/**
 * @file strikethrough-toggle.ts
 * @description 移动端原生工具栏的删除线切换（GFM §6.5：单 / 双波浪号）。
 *
 * 语义与 `@md-editor/editor` 的 `toggleStrikethrough`
 * （`toggleInlineMarkup("~~", { alternateDelimiters: ["~"] })`）保持一致：
 * 识别 `~~…~~` 与 `~…~` 两种包裹（长的定界符优先），选中全文或只选中内部文本时解包；
 * 否则用主写法 `~~` 包裹。若不识别单波浪号，选中 `~there~` 再按一次会变成 `~~~there~~~`
 * （按 GFM #493 三个及以上波浪号不转换 ⇒ 删除线直接消失）。
 */

/** 删除线定界符候选：长的在前，避免 `~~` 被当成两个 `~` 部分匹配。 */
const STRIKETHROUGH_DELIMITERS: readonly { readonly open: string; readonly close: string }[] =
  Object.freeze([
    Object.freeze({ open: "~~", close: "~~" }),
    Object.freeze({ open: "~", close: "~" }),
  ]);

/** 空选区时的原生命令行为：插入 `~~~~` 并把光标置于中间。 */
const EMPTY_TOGGLE_INSERTION = "~~~~";
const EMPTY_TOGGLE_CURSOR_OFFSET = 2;

export interface StrikethroughToggleResult {
  readonly nextMarkdown: string;
  readonly newCursor: number;
}

/**
 * 对 `currentMarkdown` 的 `[from, to)` 选区应用删除线切换。
 *
 * 光标置于结果内容之后（与工具栏其余命令的 `newCursor` 口径一致）。
 */
export function toggleStrikethroughMarkdown(
  currentMarkdown: string,
  from: number,
  to: number,
): StrikethroughToggleResult {
  const before = currentMarkdown.slice(0, from);
  const selectedText = currentMarkdown.slice(from, to);
  const after = currentMarkdown.slice(to);

  if (!selectedText) {
    return {
      nextMarkdown: `${before}${EMPTY_TOGGLE_INSERTION}${after}`,
      newCursor: from + EMPTY_TOGGLE_CURSOR_OFFSET,
    };
  }

  // 1. 选区自身首尾带定界符（`~~x~~` / `~x~`）⇒ 解包
  for (const { open, close } of STRIKETHROUGH_DELIMITERS) {
    if (
      selectedText.length >= open.length + close.length &&
      selectedText.startsWith(open) &&
      selectedText.endsWith(close)
    ) {
      const inner = selectedText.slice(open.length, selectedText.length - close.length);
      return { nextMarkdown: `${before}${inner}${after}`, newCursor: from + inner.length };
    }
  }

  // 2. 选区外部被定界符紧密包裹（只选中内部文本）⇒ 解包
  for (const { open, close } of STRIKETHROUGH_DELIMITERS) {
    if (before.endsWith(open) && after.startsWith(close)) {
      const trimmedBefore = before.slice(0, -open.length);
      const trimmedAfter = after.slice(close.length);
      return {
        nextMarkdown: `${trimmedBefore}${selectedText}${trimmedAfter}`,
        newCursor: from - open.length + selectedText.length,
      };
    }
  }

  // 3. 包裹：主写法 `~~`
  const wrapped = `~~${selectedText}~~`;
  return { nextMarkdown: `${before}${wrapped}${after}`, newCursor: from + wrapped.length };
}
