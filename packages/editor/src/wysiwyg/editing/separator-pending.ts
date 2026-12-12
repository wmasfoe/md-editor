/**
 * @file separator-pending.ts
 * @description 「Enter 在两段之间新建空段」时，临时保留**原有段落分隔行**的来源。
 *
 * ## 为什么需要它
 *
 * `甲\n\n乙`（光标在 `甲` 行末）按 Enter 会写出 `甲\n\n\n\n乙`：中间三条空行里，第二条空行
 * 是**新段**，第一条 / 第三条分别是新段前后的段落分隔。CommonMark 只看得到 `甲` / `乙`
 * 两个段落，三条空行是同一段间隙；而分隔行规则（`paragraph-separator.ts`）只把间隙里的
 * **第一条**空行当段落分隔，于是 `乙` 前面那条本该是分隔的空行会暂时按整行高渲染。键入
 * 首字后间隙被拆成两段，它才被压回分隔行 —— `乙` 因此在首字输入时回弹一整个行高差。
 *
 * Enter 事务本身能准确知道这条既有分隔的来源（Enter 前它就是上一段的段后分隔行），所以
 * 这里按**身份**把它记下来：`position` 用本条事务的 `ChangeSet` 映射到 Enter 之后的行首，
 * 撤销 / 重做经 `invertedEffects` 反演（与 `hard-break.ts` 的追踪标记同一模式）。
 *
 * ## 边界（折叠范围不扩大）
 *
 * - 只有 Enter 前紧邻、**同容器前缀**（引用层数相同）的结构分隔行才会被记录；
 * - 文末空段（没有既有分隔）、行中分段（新段非空）、旧文档里手写的第二条空行、
 *   源码模式、代码 / 字面块（Enter 不接管）都不会新增标记；
 * - 标记与结构分隔行共用同一份折叠 / 不可停靠判定（读取时合并、按行首去重），因此
 *   「临时分隔」也走正常分隔装饰，并且不进入上下键 / 点击序列；首字输入后真实分隔行
 *   已经就位，两者自动交接，不会重复折行；
 * - 行被写入内容 / 被删除后标记自动失效（`stillPending`），不会把用户手写的空行
 *   长期当成分隔行。
 */

import { invertedEffects } from "@codemirror/commands";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { isBlankContentLine } from "./block-prefix.ts";

/** 一条「临时分隔」的身份与位置（`position` 是行首偏移，随事务映射）。 */
export interface PendingSeparatorMark {
  readonly id: symbol;
  readonly position: number;
  /** 引用层数：0 = 正文段落之间，≥1 = 同一引用内（与结构分隔行的判定同一口径）。 */
  readonly depth: number;
}

/** Enter 之前记录下的既有分隔行来源（坐标是 Enter 前的行首偏移）。 */
export interface PendingSeparatorSource {
  readonly position: number;
  readonly depth: number;
}

/** 构造一条待接管的分隔行标记（`id` 只用于撤销 / 重做反演，不参与判定）。 */
export function pendingSeparatorMark(position: number, depth: number): PendingSeparatorMark {
  return { id: Symbol("pending-separator"), position, depth };
}

/** 新增临时分隔标记（位置随 ChangeSet 映射）。 */
export const markPendingSeparatorsEffect = StateEffect.define<readonly PendingSeparatorMark[]>({
  map: (marks, changes) =>
    marks.map((mark) => ({ ...mark, position: changes.mapPos(mark.position, 1) })),
});

/** 移除临时分隔标记：只携带身份（不定义位置映射，短文档替换时不会越界）。 */
export const unmarkPendingSeparatorsEffect = StateEffect.define<readonly symbol[]>();

/** 标记是否仍指向一条「同容器前缀的空行」（行首偏移 + 只含容器 marker）。 */
function stillPending(state: EditorState, mark: PendingSeparatorMark): boolean {
  if (mark.position < 0 || mark.position > state.doc.length) {
    return false;
  }
  const line = state.doc.lineAt(mark.position);
  return line.from === mark.position && isBlankContentLine(line.text, mark.depth);
}

/**
 * 官方 inverted-effects 机制：add 的逆 = 按身份 remove；remove 的逆 = 从 startState 取回
 * 原标记（其坐标正是逆事务的目标坐标）再 add。撤销 Enter 会连同「临时分隔」一起回退，
 * 重做再装回来 —— 几何与文档一一对应。
 */
export const pendingSeparatorInvertedEffects = invertedEffects.of((transaction) => {
  const inverse: StateEffect<unknown>[] = [];
  const startMarks = transaction.startState.field(pendingSeparatorField, false) ?? [];
  for (const effect of transaction.effects) {
    if (effect.is(markPendingSeparatorsEffect)) {
      inverse.push(unmarkPendingSeparatorsEffect.of(effect.value.map((mark) => mark.id)));
    } else if (effect.is(unmarkPendingSeparatorsEffect)) {
      const byId = new Map(startMarks.map((mark) => [mark.id, mark] as const));
      const restored = effect.value
        .map((id) => byId.get(id))
        .filter((mark): mark is PendingSeparatorMark => mark !== undefined);
      if (restored.length > 0) {
        inverse.push(markPendingSeparatorsEffect.of(restored));
      }
    }
  }
  return inverse;
});

/** 临时分隔标记集合：随事务映射；行被写入内容 / 被删除后自动失效（自发清理）。 */
export const pendingSeparatorField = StateField.define<readonly PendingSeparatorMark[]>({
  create() {
    return [];
  },
  update(marks, transaction) {
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkPendingSeparatorsEffect)) {
        for (const id of effect.value) {
          removed.add(id);
        }
      }
    }
    const state = transaction.state;
    const mapped = transaction.docChanged
      ? marks.map((mark) => ({
          ...mark,
          position: transaction.changes.mapPos(mark.position, 1),
        }))
      : marks;
    let next = mapped.filter((mark) => !removed.has(mark.id) && stillPending(state, mark));
    let changed = next.length !== marks.length || next.some((mark, index) => mark !== marks[index]);
    for (const effect of transaction.effects) {
      if (!effect.is(markPendingSeparatorsEffect)) {
        continue;
      }
      for (const mark of effect.value) {
        if (!stillPending(state, mark) || next.some((item) => item.id === mark.id)) {
          continue;
        }
        next = [...next, mark];
        changed = true;
      }
    }
    // 未变化时返回原数组：分隔行缓存按数组身份做缓存键（避免每次选区变化都重算）。
    return changed ? next : marks;
  },
});

/**
 * 标记被文档改动自然淘汰时补一个可逆 remove，让撤销能把它连同几何一起恢复。
 *
 * 字段自身的「行不再是空行」清理不在历史里；只有显式 effect 才能被 `invertedEffects` 反演。
 */
export const pendingSeparatorTransactionExtender = EditorState.transactionExtender.of(
  (transaction) => {
    if (!transaction.docChanged) {
      return null;
    }
    const marks = transaction.startState.field(pendingSeparatorField, false) ?? [];
    if (marks.length === 0) {
      return null;
    }
    const dead = marks.filter((mark) => {
      const position = transaction.changes.mapPos(mark.position, 1);
      return !stillPending(transaction.state, { ...mark, position });
    });
    return dead.length > 0
      ? { effects: unmarkPendingSeparatorsEffect.of(dead.map((mark) => mark.id)) }
      : null;
  },
);

/** 当前待接管的临时分隔标记（源码模式同样存在：它们描述文档结构，不是显示）。 */
export function pendingSeparators(state: EditorState): readonly PendingSeparatorMark[] {
  return state.field(pendingSeparatorField, false) ?? [];
}
