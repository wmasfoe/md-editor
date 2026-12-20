/**
 * @file prose-split.ts
 * @description 正文 Enter 刚产生的新段落状态（供分隔投影与「立即 Backspace 原位还原」使用）。
 *
 * 为什么需要独立的会话状态：
 * - 普通段落末尾已有后文时（`甲|\n\n丙`），Enter 在光标处插入两次换行得到 `甲\n\n\n\n丙`，
 *   光标落在中间的新段空行（第 3 行）。若只看文档结构，它和用户刻意保留的多个空行
 *   （`甲\n\n\n\n丙`）无法区分：
 *   * 投影上，新段空行应按「正在输入的段落首行」对待——其上方紧邻空行压为 0.4 行高，
 *     使首字符输入前后光标 y 坐标一致（均保持 1.4 倍基线距离）；而用户本来保留的多空行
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

/**
 * 容器退出形成的结构分隔上下文（供结构分隔投影复用）。
 *
 * - `upperSeparatorPosition` / `lowerSeparatorPosition`：退出事务直接形成的上下分隔行
 *   行首位置（映射 point 按 assoc=1 随文档改动跟随；下分隔行可能在文末/已有尾随 LF 时不存在）。
 *   记录的是这一次退出产生的结构分隔行本身，而不是「任意紧邻新段的空行」，因此用户在新段
 *   前/后刻意多按 Enter 产生的额外空行不会被一并屏蔽，仍可停靠与编辑。
 * - `containerLineFrom`：已退出容器内容行行首（assoc=-1 映射），用于校验边界仍在。
 * - `paragraphAnchorPosition`：退出后新段锚点（assoc=1 映射），仅用于校验边界结构与
 *   识别触及退出段的破坏性编辑；普通在新段内输入/Enter/立即 Backspace 撤销会映射保留。
 */
export interface ContainerExitParagraphContext {
  readonly upperSeparatorPosition: number;
  readonly lowerSeparatorPosition: number | null;
  readonly containerLineFrom: number;
  readonly paragraphAnchorPosition: number;
}

export const setContainerExitParagraphContextEffect =
  StateEffect.define<ContainerExitParagraphContext>();

function clampDocumentPosition(position: number, docLength: number): number {
  return Math.max(0, Math.min(position, docLength));
}

function isBlankLineText(line: { readonly text: string }): boolean {
  return line.text.trim().length === 0;
}

/**
 * 单条、短生命周期容器退出上下文（不累积编辑历史）：
 * - 选区变化不改变文档结构，保留上下文以支持左右方向键跳过分隔空行；
 * - 每次容器退出写入新上下文覆盖旧条目；
 * - 任意编辑若触及容器行/改删退出段边界范围则清除；普通在锚点行输入文字、
 *   在新段前多按 Enter 或 Prose 的立即 Backspace 撤销在结构仍有效时映射保留；
 * - 映射后校验「容器行后紧跟空白上分隔行；下分隔行（若有）仍为空白且在新段之后；
 *   新段锚点位于上下分隔之间」；一旦删除、全文替换（含同长度另一文件）、合并段落或
 *   撤销重做导致结构不再匹配，立即清除，绝不把旧标识带到新文档内容上。
 */
export const containerExitParagraphField = StateField.define<ContainerExitParagraphContext | null>({
  create() {
    return null;
  },
  update(previous, transaction) {
    let added: ContainerExitParagraphContext | null = null;
    let preserveForProseSplit = false;
    for (const effect of transaction.effects) {
      if (effect.is(setContainerExitParagraphContextEffect)) {
        added = effect.value;
      } else if (effect.is(setProseSplitStateEffect)) {
        preserveForProseSplit = true;
      }
    }
    if (added) {
      return Object.freeze({ ...added });
    }
    if (!previous || !transaction.docChanged) {
      return previous;
    }
    const oldDoc = transaction.startState.doc;
    const oldContainerLine = oldDoc.lineAt(
      clampDocumentPosition(previous.containerLineFrom, oldDoc.length),
    );
    const oldAnchorLine = oldDoc.lineAt(
      clampDocumentPosition(previous.paragraphAnchorPosition, oldDoc.length),
    );
    const oldLowerLine =
      previous.lowerSeparatorPosition === null
        ? null
        : oldDoc.lineAt(clampDocumentPosition(previous.lowerSeparatorPosition, oldDoc.length));
    let touchesContainerLine = false;
    let destructiveBoundaryChange = false;
    const boundaryEnd = oldLowerLine ? oldLowerLine.to : oldAnchorLine.to;
    transaction.changes.iterChanges((fromA, toA) => {
      const isDeletion = toA > fromA;
      if (isDeletion) {
        // 容器内容行/其换行被删改：退出边界不再可靠。
        if (fromA < oldContainerLine.to + 1 && toA > oldContainerLine.from) {
          touchesContainerLine = true;
        }
        // 容器换行之后到退出段下分隔行之间的边界区域发生删除/替换（范围删除等）。
        if (fromA <= boundaryEnd && toA > oldContainerLine.to) {
          destructiveBoundaryChange = true;
        }
      } else if (fromA >= oldContainerLine.from && fromA <= oldContainerLine.to) {
        // 在容器行内（含行尾）插入文字：不再视为原退出边界。
        touchesContainerLine = true;
      }
    });
    if (touchesContainerLine) {
      return null;
    }
    if (destructiveBoundaryChange && !preserveForProseSplit) {
      return null;
    }
    const newDoc = transaction.newDoc;
    const mapped: ContainerExitParagraphContext = {
      upperSeparatorPosition: transaction.changes.mapPos(previous.upperSeparatorPosition, 1),
      lowerSeparatorPosition:
        previous.lowerSeparatorPosition === null
          ? null
          : transaction.changes.mapPos(previous.lowerSeparatorPosition, 1),
      containerLineFrom: transaction.changes.mapPos(previous.containerLineFrom, -1),
      paragraphAnchorPosition: transaction.changes.mapPos(previous.paragraphAnchorPosition, 1),
    };
    const containerLine = newDoc.lineAt(
      clampDocumentPosition(mapped.containerLineFrom, newDoc.length),
    );
    const upperLine = newDoc.lineAt(
      clampDocumentPosition(mapped.upperSeparatorPosition, newDoc.length),
    );
    if (
      upperLine.from !== mapped.upperSeparatorPosition ||
      !isBlankLineText(upperLine) ||
      upperLine.number !== containerLine.number + 1
    ) {
      return null;
    }
    const anchorLine = newDoc.lineAt(
      clampDocumentPosition(mapped.paragraphAnchorPosition, newDoc.length),
    );
    if (anchorLine.number <= upperLine.number) {
      return null;
    }
    if (mapped.lowerSeparatorPosition !== null) {
      const lowerLine = newDoc.lineAt(
        clampDocumentPosition(mapped.lowerSeparatorPosition, newDoc.length),
      );
      if (
        lowerLine.from !== mapped.lowerSeparatorPosition ||
        !isBlankLineText(lowerLine) ||
        lowerLine.number <= anchorLine.number
      ) {
        return null;
      }
    }
    return Object.freeze(mapped);
  },
});

/** 读取当前短期容器退出上下文（未安装字段或已失效时为空）。 */
export function containerExitParagraphContext(
  state: EditorState,
): ContainerExitParagraphContext | null {
  return state.field(containerExitParagraphField, false) ?? null;
}

/** 读取最近一次正文 Enter 的立即还原提示。 */
export function inspectProseSplitRestore(state: EditorState): ProseSplitRestoreHint | null {
  return state.field(proseSplitStateField, false)?.restore ?? null;
}
