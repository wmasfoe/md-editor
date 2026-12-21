/**
 * @file hard-break-composition-tag.ts
 * @description 输入法组合收尾时，把本次会话的待定 `<br>` 回写成反斜杠硬换行。
 *
 * 为什么需要这条路径：组合输入（IME）走浏览器 DOM 合成管线，CM6 把它的输入事务标成
 * `input.type.compose`，并且**只在 `compositionend` 之后**才派发一次不携带变更的刷新事务。
 * 键入拦截器在 `view.composing` 期间按 IME 保守边界一律放行原生，于是「标签 + 已上屏正文」
 * 这个形状永远等不到一次普通 `inputHandler` 调用，`<br>` 就永久留在源码里。
 *
 * 这里不改键入期的保守边界，只在组合**确实结束**后补做同一次转换：
 * - 候选必须由 `compositionstart` 的 guard 建立，且 guard 是**单一空选区**、位置正好在
 *   某个会话标签的终点（用户就是在刚按下的硬换行后面开始组合的）；
 * - 组合期间只允许改动「本次组合已经上屏的正文区间」，任何触及标签本身、标签后既有正文或
 *   其它位置的变更都判定为不同一次输入，直接放弃候选；
 * - 转换事务沿用 `input.type.compose` 事件名：CM6 的 history 对该事件**不设时间窗**、
 *   强制与上一条组合事件合并，所以一次 Undo 回到该次上屏前的待定 `<br>`，
 *   一次 Redo 精确恢复反斜杠源码与正文，无需改动全局 history 策略。
 *
 * 转换由 `renderer/controller/composition.ts` 的 `finishComposition` 与既有两项 effects
 * **同事务**发出：候选与语法判定仍属编辑层，但不必重建原事务的注解（`Transaction.annotations`
 * 在 `@codemirror/state` 里是私有字段），也不会被其它单独派发刷新的路径误触发。
 *
 * 语法安全判定与键入路径共用 `planPendingTagSlash`，不另立一套规则。
 */

import {
  type EditorState,
  type Extension,
  type StateEffect,
  StateField,
  Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { LINE_BREAK_TAG } from "../../markdown/line-break-guard.ts";
import { isEffectiveHardBreakRecord } from "../../markdown/line-break-real.ts";
import { markdownRangeIndexField } from "../../markdown/range-index.ts";
import { editorModeField } from "../../mode.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import {
  endWysiwygCompositionGuardEffect,
  startWysiwygCompositionGuardEffect,
} from "../state/types.ts";
import { addHardBreakSessionEntryEffect, hardBreakSessionField } from "./hard-break-commands.ts";
import { planPendingTagSlash } from "./hard-break-tag-slash.ts";

/**
 * 正在跟踪的组合候选。
 *
 * 三个位置都用**当前文档坐标**保存，随每次组合事务映射；`contentEnd` 是本次组合已经上屏
 * 的正文终点，也是唯一允许继续改动的右边界。
 */
interface CompositionTagCandidate {
  /** 会话标签起点（`<br>` 的 `<`） */
  readonly tagFrom: number;
  /** 会话标签终点，同时是组合起点 */
  readonly tagTo: number;
  /** 本次组合已上屏正文的终点 */
  readonly contentEnd: number;
}

/** guard 建立候选：必须是单一空选区，且正好落在某个会话标签的终点。 */
function beginCandidate(
  state: EditorState,
  ranges: readonly SourceRange[],
): CompositionTagCandidate | null {
  if (ranges.length !== 1) {
    return null;
  }
  const range = ranges[0];
  if (range.from !== range.to) {
    return null;
  }
  const entries = state.field(hardBreakSessionField, false) ?? [];
  const tag = entries.find((entry) => entry.kind === "tag" && entry.to === range.from);
  if (!tag) {
    return null;
  }
  return { tagFrom: tag.from, tagTo: tag.to, contentEnd: tag.to };
}

/** 把候选映射过一条组合事务；越界改动、非组合改动都判定为不同一次输入。 */
function extendCandidate(
  previous: CompositionTagCandidate,
  transaction: Transaction,
): CompositionTagCandidate | null {
  const changes = transaction.changes;
  let inside = true;
  changes.iterChangedRanges((fromA, toA) => {
    if (fromA < previous.tagTo || toA > previous.contentEnd) {
      inside = false;
    }
  });
  if (!inside) {
    return null;
  }
  // 标签起点用 -1、终点也用 -1：紧贴标签的插入必须落在标签**之后**，
  // 否则标签区间会被拉长，后续 `expected` 校验就会失配。
  const tagFrom = changes.mapPos(previous.tagFrom, -1);
  const tagTo = changes.mapPos(previous.tagTo, -1);
  const contentEnd = changes.mapPos(previous.contentEnd, 1);
  if (tagTo !== tagFrom + LINE_BREAK_TAG.length) {
    return null;
  }
  if (transaction.newDoc.sliceString(tagFrom, tagTo) !== LINE_BREAK_TAG) {
    return null;
  }
  return { tagFrom, tagTo, contentEnd };
}

const compositionTagCandidateField = StateField.define<CompositionTagCandidate | null>({
  create() {
    return null;
  },
  update(previous, transaction) {
    if ((transaction.state.field(editorModeField, false) ?? "wysiwyg") === "source") {
      return null;
    }
    for (const effect of transaction.effects) {
      if (effect.is(startWysiwygCompositionGuardEffect)) {
        return beginCandidate(transaction.startState, effect.value);
      }
    }
    // 护栏结束即失效：候选只服务一次组合，不跨到下一次。
    if (transaction.effects.some((effect) => effect.is(endWysiwygCompositionGuardEffect))) {
      return null;
    }
    if (previous === null) {
      return null;
    }
    if (!transaction.docChanged) {
      return previous;
    }
    // 只有本次组合的输入事务能延续候选；粘贴、外部载入、撤销等一律失效。
    if (!transaction.isUserEvent("input.type.compose")) {
      return null;
    }
    // 不进历史的组合变更（例如被并入某次刻意不留痕的流程）同样不接受：
    // 收尾回写会进历史，若它接在一段没有历史项的输入后面，撤销就会跳到更早的状态。
    if (transaction.annotation(Transaction.addToHistory) === false) {
      return null;
    }
    return extendCandidate(previous, transaction);
  },
});

/**
 * 标签前面是否**紧邻**另一个换行标记（本次会话的 `<br>` 或既有真实硬换行）。
 *
 * 连续空视觉行（`甲<br><br>` 这类）必须保留安全的 `<br>` 写法：两条相邻换行之间没有正文，
 * 反斜杠写法会在视觉上塌成一条，属于既有保守边界。
 *
 * 判定只看两处**紧贴**标签起点结束的记录，不做全文扫描：
 * - 会话条目里另一个以 `tagFrom` 结尾的 `<br>`（连续按两次 Shift+Enter 的形状，
 *   此时前一个标签在 Markdown 里解析成 `HTMLTag` 而非 `HardBreak`，只能靠会话记录认）；
 * - 范围索引里以 `tagFrom` 结尾的真实 `HardBreak`（既有反斜杠/两空格写法）。
 */
function precededByAdjacentBreak(state: EditorState, tagFrom: number): boolean {
  const entries = state.field(hardBreakSessionField, false) ?? [];
  if (entries.some((entry) => entry.kind === "tag" && entry.to === tagFrom)) {
    return true;
  }
  const index = state.field(markdownRangeIndexField, false);
  if (!index) {
    return false;
  }
  return index
    .touching(tagFrom, tagFrom)
    .some(
      (record) =>
        record.nodeName === "HardBreak" &&
        record.parserCoverage === "complete" &&
        record.fullRange.to === tagFrom &&
        isEffectiveHardBreakRecord(state, record),
    );
}

/**
 * 组合收尾时把待定 `<br>` 换成反斜杠硬换行的转换事务规格；不满足条件时返回 `null`。
 *
 * 只接受「组合确实上屏了同一行内的可见正文」：用户取消组合、空提交、组合正文跨行
 * （块结构已变）都交回原有的安全路径，不在收尾里猜。
 *
 * 调用方必须把返回值与收尾事务的既有 effects **同事务**派发；返回值自带选区、
 * 会话条目 effect 与授权注解，`userEvent` 固定为 `input.type.compose`。
 */
export function getCompositionTagConversionSpec(state: EditorState): {
  readonly changes: ReturnType<EditorState["changes"]>;
  readonly selection: TransactionSpec["selection"];
  readonly userEvent: string;
  /** 至少包含会话条目 effect；调用方直接与收尾 effects 拼接。 */
  readonly effects: readonly StateEffect<unknown>[];
  readonly annotations: readonly ReturnType<typeof authorizeWysiwygProtectedChange.of>[];
} | null {
  const candidate = state.field(compositionTagCandidateField, false);
  if (!candidate) {
    return null;
  }
  const doc = state.doc;
  if (candidate.contentEnd <= candidate.tagTo) {
    return null;
  }
  const line = doc.lineAt(candidate.tagTo);
  if (candidate.contentEnd > line.to) {
    return null;
  }
  if (doc.sliceString(candidate.tagTo, candidate.contentEnd).trim().length === 0) {
    return null;
  }
  if (precededByAdjacentBreak(state, candidate.tagFrom)) {
    return null;
  }
  const entries = state.field(hardBreakSessionField, false) ?? [];
  const tag = entries.find(
    (entry) =>
      entry.kind === "tag" && entry.from === candidate.tagFrom && entry.to === candidate.tagTo,
  );
  if (!tag) {
    return null;
  }
  // 上屏正文已经在文档里，`additionalInsert` 必须为空，否则同一段正文会被计两次。
  const plan = planPendingTagSlash(state, tag, "");
  if (!plan) {
    return null;
  }
  const changes = state.changes({
    from: tag.from,
    to: tag.to,
    insert: plan.slashText,
  });
  return {
    changes,
    // 选区跟着同一次变更映射：用户若在组合期间把光标移开，也停在它自己的位置上，
    // 而不是被强制拽回正文末尾。
    selection: state.selection.map(changes),
    userEvent: "input.type.compose",
    effects: [
      addHardBreakSessionEntryEffect.of({
        from: tag.from,
        to: tag.from + plan.slashText.length,
        kind: "slash",
        expected: plan.slashText,
        markerText: plan.markerText,
        ...(plan.guard > 0 ? { guard: plan.guard } : {}),
      }),
    ],
    annotations: [authorizeWysiwygProtectedChange.of(true)],
  };
}

export const compositionTagSlashExtension: Extension = compositionTagCandidateField;
