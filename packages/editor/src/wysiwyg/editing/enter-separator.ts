/**
 * @file enter-separator.ts
 * @description 结构命令（Enter）本次新生成的「语法分隔行」的精确标记与显示。
 *
 * ## 为什么不能用文档形状推断
 *
 * 「两个段落之间有一个空行」既可能是本次 Enter 生成的语法分隔，也可能是用户手写的空行、
 * 粘贴带进来的空行，或旧文档里本来就有的排版。按形状猜会压缩/删除用户内容。
 * 因此只有**结构命令在事务里显式声明**的行才被标记：位置来自命令实际写出的字符，
 * 不来自对文档的扫描。
 *
 * ## 生命周期（撤销/重做与历史同步）
 *
 * 标记的增删都是 `StateEffect`，并通过 CodeMirror 的 `invertedEffects`（history 官方
 * 机制）给出逆效应：撤销时历史把 add 反演成 remove、redo 再反演回 add。普通编辑命中
 * 分隔行（写入内容 / 删行 / 覆盖）时，`transactionExtender` 在同事务里补一个 remove
 * 效应（同样可逆），所以撤销这次键入会恢复旧装饰，撤销 Enter 后标记已从字段移除，
 * 手工再输入外观相同的空行不会凭形状复活。没有 dormant marks，也不拷贝整段历史。
 *
 * - 文档变化时按 `ChangeSet` 映射 anchor；没有文档变化的事务原样返回同一个数组，
 *   不触发整页装饰重装。
 * - 粘贴 / 拖入只在确实覆盖了分隔行时移除该行标记；文首/文尾等非邻接粘贴只映射位置。
 * - 整篇替换覆盖每一行 ⇒ 全部移除；重开文档是全新状态，天然无标记。
 * - 源码模式不显示装饰（真实行照常显示）；标记不持久化。
 */

import { invertedEffects } from "@codemirror/commands";
import {
  EditorState,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
} from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import type { ContainerLayer } from "./block-prefix.ts";

export type EnterSeparatorKind = "paragraph" | "quote" | "nested";

/**
 * 结构命令本次实际生成的分隔行：**精确的新文档行首位置** + **稳定身份**。
 *
 * 身份（Symbol）不由坐标推断：全文替换/多标记映射到同一坐标时仍能逐条区分，
 * remove 只携带身份、不依赖位置，避免在空文档（changeset 长度为 0/1）上映射越界。
 * 正常编辑由 `ChangeSet.mapPos(position, 1)` 跟踪（在上一段行末键入时，分隔行跟着
 * 真实行起点右移）；撤销/重做由 add/remove 效应反演。
 */
export interface EnterSeparatorMark {
  readonly id: symbol;
  readonly position: number;
  readonly kind: EnterSeparatorKind;
}

/** 标记在当前文档里的行首位置。 */
export function separatorPosition(mark: EnterSeparatorMark): number {
  return mark.position;
}

/** 分隔行可以挂在哪些容器里：纯引用（保留竖线）或纯正文；其余容器只登记不装饰。 */
export function separatorKindForLayers(layers: readonly ContainerLayer[]): EnterSeparatorKind {
  if (layers.some((layer) => layer.kind !== "quote")) {
    return "nested";
  }
  return layers.length === 0 ? "paragraph" : "quote";
}

/** 构造一条「本次生成的分隔行」标记（position 为**新文档**行首偏移，id 为稳定身份）。 */
export function separatorMark(
  position: number,
  kind: EnterSeparatorKind,
): readonly EnterSeparatorMark[] {
  return [{ id: Symbol("enter-separator"), position, kind }];
}

function mapMark(mark: EnterSeparatorMark, changes: ChangeDesc): EnterSeparatorMark {
  // assoc +1：在上一段行末（插入点）键入时，文本属于前一段，分隔行随真实行起点右移。
  return { id: mark.id, position: changes.mapPos(mark.position, 1), kind: mark.kind };
}

/**
 * 新增分隔行标记：携带目标文档坐标（需要在历史事件映射时跟随 ChangeSet）。
 *
 * 历史重映射边界：待 undo 的 add effect 会被当前（可能已被宿主 non-history 替换成更短）
 * 文档的 mapping 映射；长度短于恢复坐标时**丢弃这条临时显示标记**（不夹取到错误行，
 * 文档历史本身不受影响），其余合法标记继续映射。
 */
export const markEnterSeparatorsEffect = StateEffect.define<readonly EnterSeparatorMark[]>({
  map: (value, changes) =>
    value.flatMap((mark) => {
      if (mark.position < 0 || mark.position > changes.length) {
        return [];
      }
      return [mapMark(mark, changes)];
    }),
});

/**
 * 移除分隔行标记：**只携带稳定身份，不定义位置映射**。
 *
 * 事务扩展（transactionExtender）在空/短全文替换里会以「新文档长度」的空 changeset
 * 映射 effects；若 remove 也带坐标映射，坐标可能越界抛 RangeError。按身份移除不依赖坐标。
 */
export const unmarkEnterSeparatorsEffect = StateEffect.define<readonly symbol[]>();

/**
 * 官方 inverted-effects 机制：为历史提供增删互逆的效应。
 *
 * - add 的逆 = 按这些身份 remove（不携带坐标）；
 * - remove 的逆 = 从 `transaction.startState` 的字段按身份取回原 mark（其坐标正是逆事务的
 *   目标文档坐标），再以 add 追加。
 */
export const enterSeparatorInvertedEffects = invertedEffects.of((transaction) => {
  const inverse: StateEffect<unknown>[] = [];
  const startMarks = transaction.startState.field(enterSeparatorMarksField, false) ?? [];
  for (const effect of transaction.effects) {
    if (effect.is(markEnterSeparatorsEffect)) {
      inverse.push(unmarkEnterSeparatorsEffect.of(effect.value.map((mark) => mark.id)));
    } else if (effect.is(unmarkEnterSeparatorsEffect)) {
      const byId = new Map(startMarks.map((mark) => [mark.id, mark] as const));
      const restored = effect.value
        .map((id) => byId.get(id))
        .filter((mark): mark is EnterSeparatorMark => mark !== undefined);
      if (restored.length > 0) {
        inverse.push(markEnterSeparatorsEffect.of(restored));
      }
    }
  }
  return inverse;
});

/** 标记位置在**当前**状态里是否仍是一个可用的分隔行（渲染/新增时校验）。 */
function isStillSeparator(state: EditorState, mark: EnterSeparatorMark): boolean {
  const position = separatorPosition(mark);
  if (position < 0 || position > state.doc.length) {
    return false;
  }
  const line = state.doc.lineAt(position);
  if (line.from !== position) {
    return false;
  }
  if (mark.kind === "quote") {
    return /^>[ \t>]*$/u.test(line.text);
  }
  if (mark.kind === "nested") {
    return /^[ \t>]*$/u.test(line.text);
  }
  return /^[ \t]*$/u.test(line.text);
}

/**
 * 精确标记集合：随 ChangeSet 映射；add/remove 效应由历史反演，渲染时按当前文档校验。
 */
export const enterSeparatorMarksField = StateField.define<readonly EnterSeparatorMark[]>({
  create() {
    return [];
  },
  update(marks, transaction) {
    // remove 只按身份移除（不带坐标），先移除再映射其余标记，避免空/短文档上的坐标越界。
    const removeIds = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkEnterSeparatorsEffect)) {
        for (const id of effect.value) {
          removeIds.add(id);
        }
      }
    }
    const kept = removeIds.size > 0 ? marks.filter((mark) => !removeIds.has(mark.id)) : marks;
    let next = transaction.docChanged
      ? kept.map((mark) => mapMark(mark, transaction.changes))
      : kept;
    let changed = next !== marks;
    const state = transaction.state;
    for (const effect of transaction.effects) {
      if (!effect.is(markEnterSeparatorsEffect)) {
        continue;
      }
      for (const mark of effect.value) {
        if (!isStillSeparator(state, mark) || next.some((item) => item.id === mark.id)) {
          continue;
        }
        next = [...next, mark];
        changed = true;
      }
    }
    return changed ? next : marks;
  },
});

/**
 * 普通编辑命中分隔行（写入内容 / 删行 / 粘贴覆盖）时，在本事务里补一个可逆的 remove。
 *
 * 撤销/重做事务跳过：历史已经带着互逆效应，不能重复删除。整篇替换会覆盖每一行，
 * 因此自然全部移除；非邻接的粘贴/输入不命中该行，只做位置映射（不重装、不清空）。
 */
export const enterSeparatorTransactionExtender = EditorState.transactionExtender.of(
  (transaction) => {
    if (
      !transaction.docChanged ||
      transaction.isUserEvent("undo") ||
      transaction.isUserEvent("redo")
    ) {
      return null;
    }
    const marks = transaction.startState.field(enterSeparatorMarksField, false) ?? [];
    if (marks.length === 0) {
      return null;
    }
    const removed = marks.filter((mark) => {
      const position = separatorPosition(mark);
      if (position > transaction.startState.doc.length) {
        return true;
      }
      const line = transaction.startState.doc.lineAt(position);
      return Boolean(transaction.changes.touchesRange(line.from, line.to));
    });
    return removed.length > 0
      ? { effects: unmarkEnterSeparatorsEffect.of(removed.map((mark) => mark.id)) }
      : null;
  },
);

/**
 * 分隔行的显示：只复用宿主已经提供的排版 token。
 *
 * - 宿主提供 `--theme-editor-paragraph-spacing`（Desk/Web/uTools 默认 `1.02em`）时用它；
 * - 未提供时回落到正文既有行高 `--theme-editor-line-height`（unitless），空行的行高
 *   就是旧显示的行高 ⇒ 无 token 宿主与旧版本一致；
 * - `em` 按该行继承的正文字号解析，不额外写字号。
 */
export const ENTER_SEPARATOR_LINE_STYLE =
  "line-height: var(--theme-editor-paragraph-spacing, var(--theme-editor-line-height, 1.62));";

function separatorDecoration(kind: EnterSeparatorKind): Decoration {
  return Decoration.line({
    attributes: {
      style: ENTER_SEPARATOR_LINE_STYLE,
      "data-md-enter-separator": kind,
    },
  });
}

/** 本次由 Enter 生成、且当前仍有效的分隔行（含 nested，供退出回收）。 */
export function generatedEnterSeparators(state: EditorState): readonly EnterSeparatorMark[] {
  return state.field(enterSeparatorMarksField, false) ?? [];
}

/** 用状态字段直接提供 line decoration；源码模式返回空集（显示真实行）。 */
export const enterSeparatorDecorations: Extension = EditorView.decorations.compute(
  [enterSeparatorMarksField, editorModeField],
  (state): DecorationSet => {
    if (state.field(editorModeField, false) === "source") {
      return Decoration.none;
    }
    const ranges = state
      .field(enterSeparatorMarksField)
      .filter((mark) => mark.kind !== "nested" && isStillSeparator(state, mark))
      .map((mark) =>
        separatorDecoration(mark.kind as "paragraph" | "quote").range(separatorPosition(mark)),
      );
    return ranges.length > 0 ? Decoration.set(ranges, true) : Decoration.none;
  },
);

/** 完整扩展：标记字段 + 可逆编辑清理 + 历史反演 + decoration 提供者。 */
export const enterSeparatorExtension: Extension = [
  enterSeparatorMarksField,
  enterSeparatorTransactionExtender,
  enterSeparatorInvertedEffects,
  enterSeparatorDecorations,
];
