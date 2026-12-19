/**
 * @file prose-split.ts
 * @description 正文 Enter 刚产生的新段落状态（供分隔投影与「立即 Backspace 原位还原」使用）。
 *
 * 为什么需要独立的会话状态：
 * - 普通段落末尾已有后文时（`甲|\n\n丙`），Enter 在光标处插入两次换行得到 `甲\n\n\n\n丙`，
 *   光标落在中间的新段空行（第 3 行）。若只看文档结构，它和用户刻意保留的多个空行
 *   （`甲\n\n\n\n丙`）无法区分：
 *   * 投影上，新段空行应按「正在输入的段落首行」对待——其上方紧邻空行压为 0.8 行高，
 *     使首字符输入前后光标 y 坐标一致（均保持 1.8 倍基线距离）；而用户本来保留的多空行
 *     仍只有紧邻下一段的那一个空行压紧。
 *   * 立即按一次 Backspace 应把它们回退为 `甲|\n\n丙` 的原位状态；但用户本来保留的多空行
 *     只能是普通退格、一次只删一行。
 * - 任何后续文档改动或选区改动都会清除这里的提示，因此已输入正文后不会误删用户文字；
 *   原有多空行也不会被吞掉。
 */

import {
  type ChangeSpec,
  type EditorSelection,
  type EditorState,
  StateEffect,
  StateField,
} from "@codemirror/state";

export interface ProseSplitRestoreHint {
  /** 在分段落后的文档坐标中撤销本次 Insert 的变更（恢复分段前原文）。 */
  readonly inverseChanges: readonly ChangeSpec[];
  /** 还原时应恢复的选区。 */
  readonly restoreSelection: EditorSelection;
  /** 分段后光标位置，用于确认用户「立即」按了 Backspace 而未移动光标。 */
  readonly exitCursor: number;
}

export interface ProseSplitState {
  /** 刚由正文 Enter 产生、尚未输入文字的新段空行起始偏移（升序）。 */
  readonly freshParagraphStarts: readonly number[];
  /** 最近一次正文 Enter 的立即还原提示；后续任何文档/选区改动都会清除。 */
  readonly restore: ProseSplitRestoreHint | null;
}

export const EMPTY_PROSE_SPLIT_STATE: ProseSplitState = Object.freeze({
  freshParagraphStarts: Object.freeze([]),
  restore: null,
});

export const setProseSplitStateEffect = StateEffect.define<ProseSplitState | null>();

export const proseSplitStateField = StateField.define<ProseSplitState>({
  create() {
    return EMPTY_PROSE_SPLIT_STATE;
  },
  update(previous, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setProseSplitStateEffect)) {
        return effect.value ?? EMPTY_PROSE_SPLIT_STATE;
      }
    }
    if (transaction.docChanged || transaction.selection) {
      return EMPTY_PROSE_SPLIT_STATE;
    }
    return previous;
  },
});

/** 当前刚产生、尚未打字的新段空行起始偏移集合。 */
export function freshProseParagraphStarts(state: EditorState): ReadonlySet<number> {
  const value = state.field(proseSplitStateField, false);
  return value ? new Set(value.freshParagraphStarts) : EMPTY_FRESH_STARTS;
}

const EMPTY_FRESH_STARTS: ReadonlySet<number> = new Set<number>();

/** 读取最近一次正文 Enter 的立即还原提示。 */
export function inspectProseSplitRestore(state: EditorState): ProseSplitRestoreHint | null {
  return state.field(proseSplitStateField, false)?.restore ?? null;
}
