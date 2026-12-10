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
 * ## 生命周期
 *
 * - 标记以 `StateEffect` 随编辑命令进入 `enterSeparatorMarksField`，随后只通过
 *   `ChangeSet` 映射（撤销/重做、其它编辑都走同一条路径）。
 * - 每次映射后按**当前**文档校验：必须是行首、必须仍是分隔行形态（普通段落为空白行，
 *   引用内为只含 `>` 的标记行）。行被写入内容、删除、被整体替换、或粘贴导致边界失效时，
 *   校验失败或显式清空 ⇒ 标记消失。
 * - 源码模式不显示装饰（真实行照常显示）；标记本身不持久化，重开文档即无。
 */

import {
  StateEffect,
  StateField,
  type ChangeSet,
  type EditorState,
  type Extension,
  type Text,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { editorModeField } from "../../mode.ts";
import type { ContainerLayer } from "./block-prefix.ts";

export type EnterSeparatorKind = "paragraph" | "quote" | "nested";

/**
 * 结构命令本次实际生成的分隔行。
 *
 * `anchor` 是命令插入点的**旧文档坐标**（新文档里分隔行 = anchor + offset）。
 * 存 anchor 而不是绝对位置，是为了让同一标记在撤销/重做里随插入点稳定映射：
 * 撤销后 anchor 仍在插入点，分隔行校验失败而隐藏；重做后 anchor + offset 又落回
 * 新生成的分隔行，装饰恢复。
 */
export interface EnterSeparatorMark {
  readonly anchor: number;
  readonly offset: number;
  readonly kind: EnterSeparatorKind;
}

/** 标记在当前文档里的行首位置。 */
export function separatorPosition(mark: EnterSeparatorMark): number {
  return mark.anchor + mark.offset;
}

/**
 * 分隔行可以挂在哪些容器里：只有纯引用（`>` 标记行，保留引用竖线）和纯正文（无容器）。
 * 列表 / 任务 / 标题 / 代码 / 表格等有自己的几何，不能附加段落间距装饰（`nested` 只登记
 * 用于退出回收）。
 */
export function separatorKindForLayers(layers: readonly ContainerLayer[]): EnterSeparatorKind {
  if (layers.some((layer) => layer.kind !== "quote")) {
    return "nested";
  }
  return layers.length === 0 ? "paragraph" : "quote";
}

/** 构造一条「本次生成的分隔行」标记（anchor 为插入点旧坐标，offset 为行偏移）。 */
export function separatorMark(
  anchor: number,
  offset: number,
  kind: EnterSeparatorKind,
): readonly EnterSeparatorMark[] {
  return [{ anchor, offset, kind }];
}

/** 结构命令在同一个事务里声明本次生成的分隔行。 */
export const markEnterSeparatorsEffect = StateEffect.define<readonly EnterSeparatorMark[]>();

/**
 * 分隔行的显示：只复用宿主已经提供的排版 token。
 *
 * - 宿主提供 `--theme-editor-paragraph-spacing`（Desk/Web/uTools 默认 `1.02em`）时用它；
 * - 未提供时回落到正文既有行高 `--theme-editor-line-height`（unitless），空行的行高
 *   就是旧显示的行高 ⇒ 无 token 宿主与旧版本一致；
 * - `em` 按该行继承的正文字号解析，不额外写字号。
 */
const SEPARATOR_LINE_STYLE =
  "line-height: var(--theme-editor-paragraph-spacing, var(--theme-editor-line-height, 1.62));";

function separatorDecoration(kind: EnterSeparatorKind): Decoration {
  return Decoration.line({
    attributes: {
      style: SEPARATOR_LINE_STYLE,
      "data-md-enter-separator": kind,
    },
  });
}

/** 标记位置在**当前**状态里是否仍是一个可用的分隔行。 */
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
    // 引用内的分隔行：顶层 `>` 标记行（`> ` / `>`），不落在列表缩进里。
    return /^>[ \t>]*$/u.test(line.text);
  }
  if (mark.kind === "nested") {
    // 列表 / 子容器里的生成行：只用于「退出时回收」，不做显示装饰。
    return /^[ \t>]*$/u.test(line.text);
  }
  return /^[ \t]*$/u.test(line.text);
}

function mapMarks(
  state: EditorState,
  marks: readonly EnterSeparatorMark[],
  changes: ChangeSet,
  validate: boolean,
): EnterSeparatorMark[] {
  const mapped: EnterSeparatorMark[] = [];
  for (const mark of marks) {
    // anchor 在插入点用 -1：撤销/重做时都稳定停在插入起点，剩下的偏移由 offset 承担。
    const anchor = changes.mapPos(mark.anchor, -1);
    const candidate = { anchor, offset: mark.offset, kind: mark.kind };
    if (!validate || isStillSeparator(state, candidate)) {
      mapped.push(candidate);
    }
  }
  return mapped;
}

/** 遍历该行在旧文档里的区间，判断本次改动是否碰过这一行（写入内容 / 删行 / 粘贴覆盖）。 */
function markLineTouched(
  transaction: Transaction,
  mark: EnterSeparatorMark,
  oldDoc: Text,
): boolean {
  const position = separatorPosition(mark);
  if (position > oldDoc.length) {
    return false;
  }
  const line = oldDoc.lineAt(position);
  return Boolean(transaction.changes.touchesRange(line.from, line.to));
}

function replacedWholeDocument(transaction: Transaction): boolean {
  let whole = false;
  transaction.changes.iterChangedRanges((from, to) => {
    if (from === 0 && to === transaction.startState.doc.length) {
      whole = true;
    }
  });
  return whole;
}

/**
 * 本次由 Enter 生成、且当前仍有效的分隔行。
 *
 * 供结构命令（如引用退出）判断「哪些空行可以随本次退出一起回收」——只有这些位置是
 * 命令自己生成的；用户手写的空行不在其中，因此不会被按形状清掉。
 */
export function generatedEnterSeparators(state: EditorState): readonly EnterSeparatorMark[] {
  return state.field(enterSeparatorMarksField, false) ?? [];
}

/**
 * 精确标记集合：随 ChangeSet 映射、逐行校验、粘贴/整体替换时清空。
 *
 * - 普通编辑：改动碰过分隔行（写入内容 / 删行 / 覆盖）⇒ 丢弃该标记；
 * - 撤销/重做：只做坐标映射、不做内容校验，让同一个标记随文档一起回退/恢复
 *   （渲染时再按当前文档校验，撤销后自然隐藏）；
 * - 粘贴 / 整篇替换：全部清空（边界不可信）。
 */
export const enterSeparatorMarksField = StateField.define<readonly EnterSeparatorMark[]>({
  create() {
    return [];
  },
  update(marks, transaction) {
    const state = transaction.state;
    const pasted = Boolean(
      transaction.isUserEvent("input.paste") || transaction.isUserEvent("input.drop"),
    );
    const wholeReplaced = transaction.docChanged && replacedWholeDocument(transaction);
    const undoRedo = Boolean(transaction.isUserEvent("undo") || transaction.isUserEvent("redo"));
    // 普通编辑：改动碰过分隔行（写入内容 / 删行 / 覆盖）⇒ 在映射前按旧文档丢弃该标记。
    // 撤销/重做只映射不移除，让标记随插入点回退/恢复（渲染时再按当前文档校验）。
    const base =
      transaction.docChanged && !undoRedo && !pasted && !wholeReplaced
        ? marks.filter((mark) => {
            return !markLineTouched(transaction, mark, transaction.startState.doc);
          })
        : marks;
    const surviving =
      pasted || wholeReplaced
        ? []
        : mapMarks(state, base, transaction.changes, !undoRedo && transaction.docChanged);
    const additions: EnterSeparatorMark[] = [];
    for (const effect of transaction.effects) {
      if (!effect.is(markEnterSeparatorsEffect)) {
        continue;
      }
      for (const mark of effect.value) {
        if (isStillSeparator(state, mark)) {
          additions.push(mark);
        }
      }
    }
    return additions.length > 0 ? [...surviving, ...additions] : surviving;
  },
});

/** 用状态字段直接提供 line decoration；源码模式返回空集（显示真实行）。 */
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

/** 完整扩展：标记字段 + decoration 提供者。 */
export const enterSeparatorExtension: Extension = [
  enterSeparatorMarksField,
  enterSeparatorDecorations,
];
