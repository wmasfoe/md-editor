/**
 * @file prose-hard-break.ts
 * @description 顶层正文段落的 WYSIWYG `Shift+Enter` 硬换行（CommonMark 0.31.2 §6.7 反斜杠换行）。
 *
 * ## 为什么是「先裸换行、后补反斜杠」
 *
 * CommonMark 的硬换行只有两种写法：行尾 `\` + 换行，或行尾两个以上空格 + 换行。反斜杠是**标记**，
 * 不是可见内容；但同一个字符在段落末行也可能是**字面内容**（`路径 D:\` 导出的就是 `D:\`）。
 *
 * 段末 `Shift+Enter` 时我们**不知道用户接下来会不会续写同一段**：若直接写 `\`，用户随后按
 * `Enter` / 另起标题 / 切源码 / 保存，文档里就留下一个多余的字面反斜杠。反过来若先写裸换行，
 * 用户续写后我们又没法把 `\` 补进**已经提交**的那次历史事务。
 *
 * 因此这里分成两步，两步各自都是完整的编辑事务：
 *
 * 1. **段末**（光标之后没有同段内容）：一次事务只写裸换行，并把这条换行的位置记成
 *    「待处理边界」（`pendingHardBreakField`）。此刻 `state.doc` 与改动前完全一致，
 *    保存 / 导出 / 切源码都只看到普通软换行，**不可能出现多余字面反斜杠**。
 * 2. **续行第一次落字**：在**同一个事务**里（`EditorState.transactionFilter` 给同一次事务追加
 *    一段 `changes`，见下）把 `\` 插到前一条换行之前，并按身份登记成「已确认硬换行」
 *    （`trackedProseHardBreakField`）。反斜杠与用户键入的字共处一个历史事件，
 *    撤销一次同时撤回两者。
 *
 * 段中 `Shift+Enter`（光标之后还有同段内容）不需要待处理状态：`\` 立刻就是真硬换行，
 * 一次事务写 `\` + 换行即可。
 *
 * 光标停在**已有软换行**（单个 LF）行末时同样只插裸换行并登记待处理边界（保留原 LF 与后文），
 * 首字确认后再把 `\` 补到**新插入的**换行之前。所有 `Shift+Enter` 换行事务都带
 * `scrollIntoView: true`，由 CodeMirror 自己的测量与 `nearest` 滚动策略在文档变化后露出
 * 新落点，不靠下一次键入或定时器补救。
 *
 * ## 为什么用 transactionFilter 而不是 inputHandler
 *
 * 需求是「键入内容、纯文本粘贴、已提交 IME 都要覆盖，且反斜杠必须与首字**同一历史事务**」。
 * `inputHandler` 只覆盖文本键入，粘贴 / IME 上屏 / 拖放走的是别的路径；而
 * `EditorState.transactionFilter` 能看**每一次**事务（包括 `input.type.compose`），
 * 且可以给这次事务追加 changes —— 追加的 changes 与事务原有的 changes 合成同一个
 * `Transaction`，因此历史、选区映射、滚动都保持「一次输入 = 一步」的语义。
 *
 * 两个必须复述的 CodeMirror 契约（本地实验记录在 `tests/wysiwyg/prose-hard-break.test.ts`）：
 *
 * 1. 过滤器**不能返回 `null`**：`filterTransaction` 会把返回值当作「整条事务的新 spec」
 *    从零解析，`null` 等价于空 spec ⇒ 事务被整条丢弃。要「不改」必须原样返回 `tr`。
 * 2. 追加 changes 要用 `[tr, {...}]`（数组形态）：数组按
 *    `EditorState.update(...specs)` 的规则合并，后一个 spec 的坐标是**原文档坐标**，
 *    原事务的 changes / 选区会被自动映射过去；直接返回单个 spec 会替换掉原事务。
 *
 * ## 标记身份（不能按形状猜）
 *
 * `\` 只由本模块写入，因此每个反斜杠都带一个稳定身份（Symbol）+ 位置记录在
 * `trackedProseHardBreakField` 里：随事务映射、撤销/重做经 `invertedEffects` 反演、
 * 字符被删掉时自发失效。**只有被追踪的**反斜杠会被回收；用户手写的行尾反斜杠
 * （`路径 D:\`、正则 `末尾是 \`）一个字节都不动，也不隐藏。保存 / 导出路径不猜 marker 来源，
 * 也不改写文档。
 *
 * ## 边界失效（不扫描全文）
 *
 * 待处理边界（`pendingBoundaryBecomesHardBreak`）与已确认标记（`trackedMarkerStillFormsHardBreak`）
 * 共用同一个判据：把
 * **该段落起点到续行结尾**这一小段源码拼成 `...\` + 换行 + 续行，交给**文档自己的
 * Markdown 解析器**（`state.facet(language).parser`）解析，要求恰好在该反斜杠位置产出
 * `HardBreak` 节点。这样「续行变成标题 / 列表 / 引用 / 围栏 / HTML / 分隔线 / Setext 下划线」
 * 全部由解析结构决定，不维护第二份块级语法正则。
 *
 * - 待处理边界在续行第一次落字时用该判据**决定要不要补反斜杠**；判据失败就只清掉意图，
 *   绝不留标记。
 * - 已确认标记在**触及该标记所在行的**事务里重跑判据；判据失败时在**同一个事务**里删掉
 *   那个反斜杠（撤销一次就同时恢复）。这样「先落字、后来才变成列表」也不会留下悬空 `<br>`。
 *
 * 判据只解析一个段落片段，① 只在待处理边界落字那一刻跑一次，② 只在被改动触及的标记上跑，
 * 不会随光标移动或全文保存扫文档。
 */

import { invertedEffects } from "@codemirror/commands";
import {
  EditorState,
  EditorSelection,
  MapMode,
  Prec,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type Text,
} from "@codemirror/state";
import { keymap, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { editorModeField, setEditorModeEffect } from "../../mode.ts";
import {
  PROSE_LINE_BREAK,
  interiorSplitFormsHardBreak,
  pendingBoundaryBecomesHardBreak,
  topLevelProseParagraphAt,
  trackedMarkerStillFormsHardBreak,
} from "../../markdown/prose-hard-break-syntax.ts";
import { proseHardBreakMarkerBefore } from "../projections/hard-break-projection.ts";
import { authorizeWysiwygProtectedChange } from "../state/change-authorization.ts";
import { wysiwygProjectionField } from "../state/projection-field.ts";

// ─────────────────────────────────────────────────────────────────────────────
// 待处理边界（段末裸换行，尚无反斜杠）
// ─────────────────────────────────────────────────────────────────────────────

/** 「段末写过裸换行、还没确认成硬换行」的边界。 */
export interface PendingProseHardBreak {
  /** 裸换行字符本身的偏移（`\` 若最终写入，将落在同一偏移）。 */
  readonly newline: number;
  /** 所在顶层正文段落的起点（片段解析的起点，同时也是「是否还在该段」的锚）。 */
  readonly paragraphFrom: number;
}

/** 登记一条待处理边界。位置是**结果文档**坐标（effects 不做隐式映射）。 */
export const beginPendingProseHardBreakEffect = StateEffect.define<PendingProseHardBreak>();

/** 清掉待处理边界（已确认 / 失效 / 取消 / 切源码）。 */
export const clearPendingProseHardBreakEffect = StateEffect.define<null>();

/** 待处理边界是否仍然「贴着一条真实换行」。 */
function boundaryStillWrapsLine(state: EditorState, boundary: PendingProseHardBreak): boolean {
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  if (boundary.newline < 0 || boundary.newline >= state.doc.length) {
    return false;
  }
  return state.sliceDoc(boundary.newline, boundary.newline + 1) === PROSE_LINE_BREAK;
}

/** 事务是否来自历史反演（撤销 / 重做）。 */
function isHistoryReversal(transaction: Transaction): boolean {
  return transaction.isUserEvent("undo") || transaction.isUserEvent("redo");
}

/**
 * 历史反演恢复的边界，是否**在结果文档里真的又变回待处理形态**。
 *
 * 待处理边界只会在「顶层段落末行行尾 + 空续行」时存在；撤销「补反斜杠」或「取消意图」那一步
 * 之后正是这个形态，而外部整篇替换之后撤销上一笔键入则不是。用**结果形态**而不是「这次改动是否
 * 覆盖了那条换行」判断，可以同时覆盖两种合法逆转（提交 / 取消），又不会把意图带进别的文档：
 *
 * - 两次输入合并成一条历史事件时，撤销会回到 `A`，那条裸换行根本不存在 ⇒ 形态不成立；
 * - 重做之后文档里已经有真标记（续行非空）⇒ 形态不成立；
 * - 外部替换把位置映射到别处 ⇒ 形态几乎必然不成立。
 *
 * 只用于历史反演给出的值：正向（键入时设置的边界）不要求续行为空 —— 组字期间续行上已经有
 * 上屏文字，那时边界必须继续挂着，等 guard 清除后再补提交。
 */
function historyRestoreIsPendingShaped(
  state: EditorState,
  boundary: PendingProseHardBreak,
): boolean {
  if (!boundaryStillWrapsLine(state, boundary)) {
    return false;
  }
  if (state.doc.lineAt(boundary.newline + 1).text) {
    return false;
  }
  return topLevelProseParagraphAt(state, boundary.newline)?.to === boundary.newline;
}

export const pendingProseHardBreakField = StateField.define<PendingProseHardBreak | null>({
  create() {
    return null;
  },
  update(boundary, transaction) {
    // 本事务显式写的值（结果坐标）优先；否则把旧边界按变更映射后继续跟踪。
    let next: PendingProseHardBreak | null = boundary;
    let replaced = false;
    for (const effect of transaction.effects) {
      if (effect.is(clearPendingProseHardBreakEffect)) {
        next = null;
        replaced = true;
      } else if (effect.is(beginPendingProseHardBreakEffect)) {
        next = effect.value;
        replaced = true;
      }
    }
    if (!replaced && next && transaction.docChanged) {
      // `TrackAfter`：删到边界换行本身（例如新行首 Backspace 取消本次意图）时返回 null，
      // 不能把相邻的原始 LF 误认成刚写下的待处理边界。
      const newline = transaction.changes.mapPos(next.newline, -1, MapMode.TrackAfter);
      next =
        newline === null
          ? null
          : {
              newline,
              paragraphFrom: transaction.changes.mapPos(next.paragraphFrom, -1),
            };
    }
    if (
      next &&
      replaced &&
      isHistoryReversal(transaction) &&
      !historyRestoreIsPendingShaped(transaction.state, next)
    ) {
      // 来自历史反演、但结果文档已经不是待处理形态（例如外部整篇替换之后撤销上一笔键入）：
      // 待处理意图不允许跨文档复活。
      next = null;
    }
    return next && boundaryStillWrapsLine(transaction.state, next) ? next : null;
  },
});

/** 当前待处理边界（无则 `null`）。 */
export function pendingProseHardBreak(state: EditorState): PendingProseHardBreak | null {
  return state.field(pendingProseHardBreakField, false) ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 已确认硬换行（本模块写入的反斜杠）
// ─────────────────────────────────────────────────────────────────────────────

/** 本模块写入的一条硬换行反斜杠：稳定身份 + 当前位置 + 所属段落起点 + 同次创建的换行身份。 */
export interface TrackedProseHardBreak {
  readonly id: symbol;
  readonly position: number;
  readonly paragraphFrom: number;
  /** 同一次操作创建的换行位置；该换行被删除/替换后为 `null`（身份失效，不能当用户换行）。 */
  readonly newline: number | null;
}

/** 登记已确认硬换行。位置 / 段落起点都是**结果文档**坐标。 */
export const markProseHardBreakEffect = StateEffect.define<readonly TrackedProseHardBreak[]>({
  map: (marks, changes) =>
    marks.map((mark) => ({
      id: mark.id,
      position: changes.mapPos(mark.position, 1),
      paragraphFrom: changes.mapPos(mark.paragraphFrom, -1),
      newline: mark.newline === null ? null : changes.mapPos(mark.newline, 1, MapMode.TrackAfter),
    })),
});

/** 只携带身份：删除反斜杠（自愈 / Delete 等）时显式注销，历史才能反演出「恢复标记」。 */
export const unmarkProseHardBreakEffect = StateEffect.define<readonly symbol[]>();

export const trackedProseHardBreakField = StateField.define<readonly TrackedProseHardBreak[]>({
  create() {
    return [];
  },
  update(marks, transaction) {
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(unmarkProseHardBreakEffect)) {
        for (const id of effect.value) {
          removed.add(id);
        }
      }
    }
    const state = transaction.state;
    const isBackslash = (mark: TrackedProseHardBreak): boolean =>
      state.sliceDoc(mark.position, mark.position + 1) === "\\";
    const isLineBreak = (mark: TrackedProseHardBreak): boolean =>
      mark.newline !== null &&
      mark.newline >= 0 &&
      mark.newline < state.doc.length &&
      state.sliceDoc(mark.newline, mark.newline + 1) === PROSE_LINE_BREAK;
    const normalize = (mark: TrackedProseHardBreak): TrackedProseHardBreak =>
      isLineBreak(mark) || mark.newline === null ? mark : { ...mark, newline: null };
    const mapped = transaction.docChanged
      ? marks.map((mark) => ({
          id: mark.id,
          position: transaction.changes.mapPos(mark.position, 1),
          paragraphFrom: transaction.changes.mapPos(mark.paragraphFrom, -1),
          newline:
            mark.newline === null
              ? null
              : transaction.changes.mapPos(mark.newline, 1, MapMode.TrackAfter),
        }))
      : marks;
    let next = mapped.filter((mark) => !removed.has(mark.id) && isBackslash(mark)).map(normalize);
    let changed = next.length !== marks.length || next.some((mark, i) => mark !== marks[i]);
    for (const effect of transaction.effects) {
      if (!effect.is(markProseHardBreakEffect)) {
        continue;
      }
      for (const mark of effect.value) {
        if (next.some((item) => item.id === mark.id) || !isBackslash(mark)) {
          continue;
        }
        next = [...next, normalize(mark)];
        changed = true;
      }
    }
    return changed ? next : marks;
  },
});

/** 当前追踪的硬换行反斜杠（描述文档，源码模式下同样有效）。 */
export function trackedProseHardBreaks(state: EditorState): readonly TrackedProseHardBreak[] {
  return state.field(trackedProseHardBreakField, false) ?? [];
}

/**
 * 官方 `invertedEffects` 机制：`mark` 的逆 = 按身份 `unmark`；`unmark` 的逆 = 从 `startState`
 * 取回原标记（其坐标正是逆事务的目标坐标）再 `mark`。
 *
 * 双向都要有：撤销后被删除的反斜杠会回来（需要重新登记），重做时登记又必须再次撤掉。
 * 只写单向会让重做后的标记集合为空，自愈失效。
 */
export const proseHardBreakInvertedEffects: Extension = invertedEffects.of((transaction) => {
  // 模式切换不是可撤销的编辑：它顺带清掉的待处理边界也不该被反演，否则会在历史里留下
  // 一条「没有任何文档变化」的事件，让用户的第一次撤销看起来失效。
  if (transaction.effects.some((effect) => effect.is(setEditorModeEffect))) {
    return [];
  }
  const inverse: StateEffect<unknown>[] = [];
  const before = transaction.startState.field(trackedProseHardBreakField, false) ?? [];
  const pendingBefore = transaction.startState.field(pendingProseHardBreakField, false) ?? null;
  for (const effect of transaction.effects) {
    if (effect.is(markProseHardBreakEffect)) {
      inverse.push(unmarkProseHardBreakEffect.of(effect.value.map((mark) => mark.id)));
    } else if (effect.is(unmarkProseHardBreakEffect)) {
      const byId = new Map(before.map((mark) => [mark.id, mark] as const));
      const restored = effect.value
        .map((id) => byId.get(id))
        .filter((mark): mark is TrackedProseHardBreak => mark !== undefined);
      if (restored.length > 0) {
        inverse.push(markProseHardBreakEffect.of(restored));
      }
    } else if (effect.is(beginPendingProseHardBreakEffect)) {
      inverse.push(clearPendingProseHardBreakEffect.of(null));
    } else if (effect.is(clearPendingProseHardBreakEffect) && pendingBefore) {
      // 待处理边界被「落实成硬换行」或「取消」时记下反演：撤销回退到那一笔输入之前，
      // 裸换行边界理应重新出现 —— 否则续写首字之后再撤销，光标就停在一条没有意图的
      // 软换行上。字段本身会用 `boundaryStillWrapsLine` + 历史落点校验决定是否接受。
      inverse.push(beginPendingProseHardBreakEffect.of(pendingBefore));
    }
  }
  return inverse;
});

// ─────────────────────────────────────────────────────────────────────────────
// 事务过滤：续行落字时补反斜杠 / 判据失效时回收反斜杠
// ─────────────────────────────────────────────────────────────────────────────

/** 一条待追加的文档变更（原文档坐标；同一次事务内按位次倒序应用）。 */
interface PendingChange {
  readonly from: number;
  readonly to?: number;
  readonly insert?: string;
}

/** 事务里被改动的区间（旧文档坐标 + 新文档坐标）。 */
function changedRanges(transaction: Transaction) {
  const ranges: Array<{ fromA: number; toA: number; fromB: number; toB: number }> = [];
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push({ fromA, toA, fromB, toB });
  });
  return ranges;
}

/** 旧文档里 `position` 是否落在「从 `lineFrom` 开始的那一行」上。 */
function isOnLineFrom(doc: Text, position: number, lineFrom: number): boolean {
  if (position < lineFrom || position > doc.length) {
    return false;
  }
  return doc.lineAt(position).from === lineFrom;
}

/**
 * 待处理边界在这一笔事务里该怎么处置。
 *
 * - `commit`：续行第一次落字，且该字仍构成同一段的续行 ⇒ 补反斜杠。
 * - `clear`：其它一切 docChanged ⇒ 意图失效（边界被改、在别处编辑、续行变成新块…）。
 */
function resolvePendingBoundary(
  transaction: Transaction,
  boundary: PendingProseHardBreak,
): "commit" | "clear" {
  if (transaction.startState.selection.ranges.length !== 1) {
    // 多光标 / 多选区：未经设计，沿用旧行为并放弃意图。
    return "clear";
  }
  const ranges = changedRanges(transaction);
  if (ranges.length !== 1) {
    return "clear";
  }
  const [{ fromA }] = ranges;
  if (fromA <= boundary.newline) {
    // 动到换行本身或它前面的内容：这条边界不再代表「新开的一行」。
    return "clear";
  }
  if (!isOnLineFrom(transaction.startState.doc, fromA, boundary.newline + 1)) {
    // 改的是别处的行：意图失效。
    return "clear";
  }
  const paragraphFrom = transaction.changes.mapPos(boundary.paragraphFrom, -1);
  return pendingBoundaryBecomesHardBreak(
    transaction.startState,
    transaction.newDoc,
    paragraphFrom,
    boundary.newline,
  )
    ? "commit"
    : "clear";
}

/**
 * 标记所在两行窗口（新文档坐标），用于把重算限制在被改动的范围上。
 *
 * `position` 是反斜杠本身。**换行还在**（`position + 1` 处真的是 `\n`）时窗口跨
 * 「前一行 + 续行」；换行被删掉时窗口退化成所在的那一行 —— 那时判据必然为假，反斜杠要被回收。
 *
 * 判据必须看**字符**而不是 `lineAt(position).to === position + 1`：反斜杠落在文档最后一行的
 * 末位时（一次事务把「换行 + 续行」全删掉之后就是这样）该行的 `to` 也等于 `position + 1`，
 * 但 `position + 2` 已经越过 `doc.length`，`lineAt` 会直接抛 `RangeError`。
 */
function markerWindow(doc: Text, position: number): { from: number; to: number } {
  const previous = doc.lineAt(position);
  const hasLineBreak =
    position + 1 < doc.length && doc.sliceString(position + 1, position + 2) === PROSE_LINE_BREAK;
  if (!hasLineBreak) {
    return { from: previous.from, to: previous.to };
  }
  return { from: previous.from, to: doc.lineAt(position + 2).to };
}

/** 续行被删空后是否该恢复待输入边界：只认本模块创建的换行身份、空续行与位于行首的单光标。 */
function pendingAfterContinuationCleared(
  transaction: Transaction,
  mark: TrackedProseHardBreak,
  position: number,
  paragraphFrom: number,
  ranges: ReturnType<typeof changedRanges>,
): { readonly newline: number; readonly paragraphFrom: number } | null {
  const startDoc = transaction.startState.doc;
  if (
    mark.newline === null ||
    mark.newline !== mark.position + 1 ||
    startDoc.sliceString(mark.position, mark.newline + 1) !== `\\${PROSE_LINE_BREAK}`
  ) {
    return null;
  }
  const newline = transaction.changes.mapPos(mark.newline, 1, MapMode.TrackAfter);
  const doc = transaction.newDoc;
  if (
    newline === null ||
    newline !== position + 1 ||
    doc.sliceString(newline, newline + 1) !== PROSE_LINE_BREAK
  ) {
    return null;
  }
  const continuation = doc.lineAt(newline + 1);
  const selection = transaction.newSelection;
  const atTarget =
    continuation.from === newline + 1 &&
    continuation.text.length === 0 &&
    selection.ranges.length === 1 &&
    selection.main.empty &&
    selection.main.head === newline + 1;
  const range = ranges[0];
  const singleStart = transaction.startState.selection.ranges.length === 1 && ranges.length === 1;
  if (!atTarget || !singleStart || !range) {
    return null;
  }
  const startContinuation = startDoc.lineAt(mark.newline + 1);
  if (
    range.toA <= range.fromA ||
    range.fromB !== range.toB ||
    range.fromA <= mark.newline ||
    startContinuation.from !== mark.newline + 1 ||
    range.toA > startContinuation.to
  ) {
    return null;
  }
  return { newline, paragraphFrom };
}

/** 回收失效标记（续行删空 / 变新块 / 反斜杠失位）：同一事务删掉反斜杠并显式注销；若确属本模块
 * 创建的硬换行被删空且光标在空续行行首，同一事务恢复待输入边界。只在改动触及标记两行时重算。 */
function collectInvalidMarkerChanges(
  transaction: Transaction,
  marks: readonly TrackedProseHardBreak[],
  allowPendingRestore: boolean,
): {
  readonly changes: readonly PendingChange[];
  readonly unmarked: readonly symbol[];
  readonly pending: PendingProseHardBreak | null;
} {
  const doc = transaction.newDoc;
  const ranges = changedRanges(transaction);
  const changes: PendingChange[] = [];
  const unmarked: symbol[] = [];
  const healedPositions: number[] = [];
  const pendingCandidates: Array<{ readonly newline: number; readonly paragraphFrom: number }> = [];
  for (const mark of marks) {
    const position = transaction.changes.mapPos(mark.position, 1, MapMode.TrackAfter);
    if (position === null || doc.sliceString(position, position + 1) !== "\\") {
      continue; // 反斜杠已被本次改动删掉：字段会自发失联，无需再删字符。
    }
    const window = markerWindow(doc, position);
    const touched = ranges.some((range) => range.toB >= window.from && range.fromB <= window.to);
    if (!touched) {
      continue;
    }
    const paragraphFrom = transaction.changes.mapPos(mark.paragraphFrom, -1);
    if (!trackedMarkerStillFormsHardBreak(transaction.startState, doc, paragraphFrom, position)) {
      // 追加 changes 是原文档坐标；原标记字符仍在该偏移，由合并事务映射到当前位置。
      changes.push({ from: mark.position, to: mark.position + 1 });
      unmarked.push(mark.id);
      healedPositions.push(position);
      if (allowPendingRestore) {
        const candidate = pendingAfterContinuationCleared(
          transaction,
          mark,
          position,
          paragraphFrom,
          ranges,
        );
        if (candidate) {
          pendingCandidates.push(candidate);
        }
      }
    }
  }
  let pending: PendingProseHardBreak | null = null;
  if (pendingCandidates.length === 1) {
    const candidate = pendingCandidates[0]!;
    const deletedBefore = (position: number): number =>
      healedPositions.filter((marker) => marker < position).length;
    pending = {
      newline: candidate.newline - deletedBefore(candidate.newline),
      paragraphFrom: candidate.paragraphFrom - deletedBefore(candidate.paragraphFrom),
    };
  }
  return { changes, unmarked, pending };
}

/**
 * 硬换行事务过滤：给「续行落字」这一次事务追加反斜杠，给「判据失效」这一次事务追加回收。
 *
 * 返回 `[transaction, extra]`：`extra` 的坐标是原文档坐标，原有 changes / 选区会被自动映射。
 * 没有要追加的内容时**必须原样返回** `transaction`（返回 `null` 会把整条事务清空）。
 *
 * 撤销 / 重做事务带 `filter: false`，本来就不会进到这里；因此「撤销恢复反斜杠」永远不会
 * 被本过滤器再次回收。
 */
export const proseHardBreakTransactionFilter: Extension = EditorState.transactionFilter.of(
  (transaction) => {
    if (!transaction.docChanged) {
      return transaction;
    }
    const state = transaction.startState;
    if (state.field(editorModeField, false) === "source") {
      return transaction;
    }
    const boundary = pendingProseHardBreak(state);
    const marks = trackedProseHardBreaks(state);
    if (!boundary && marks.length === 0) {
      return transaction;
    }

    // 组字期间既不改文档也不回收：CM6 在 `view.composing` 期间照样派发带 changes 的
    // `input.type.compose` 事务，此时插字符 / 重建装饰都可能取消输入法。待处理边界推迟到
    // 组字结束（`proseHardBreakCompositionCommitPlugin`）再提交。
    const composing =
      (state.field(wysiwygProjectionField, false)?.compositionGuardRanges.length ?? 0) > 0;

    const effects: StateEffect<unknown>[] = [];
    const changes: PendingChange[] = [];
    if (boundary) {
      if (!composing && resolvePendingBoundary(transaction, boundary) === "commit") {
        changes.push({ from: boundary.newline, insert: "\\" });
        effects.push(
          markProseHardBreakEffect.of([
            {
              id: Symbol("prose-hard-break"),
              position: boundary.newline,
              paragraphFrom: transaction.changes.mapPos(boundary.paragraphFrom, -1),
              newline: boundary.newline + 1,
            },
          ]),
          clearPendingProseHardBreakEffect.of(null),
        );
      } else if (!composing) {
        effects.push(clearPendingProseHardBreakEffect.of(null));
      }
    }

    if (!composing && marks.length > 0) {
      const healed = collectInvalidMarkerChanges(transaction, marks, boundary === null);
      changes.push(...healed.changes);
      if (healed.unmarked.length > 0) {
        effects.push(unmarkProseHardBreakEffect.of(healed.unmarked));
      }
      if (healed.pending) {
        effects.push(beginPendingProseHardBreakEffect.of(healed.pending));
      }
    }

    if (changes.length === 0 && effects.length === 0) {
      return transaction;
    }
    // 倒序排列：ChangeSet.of 逐条应用，位置更高的先做，后续（更靠前）的坐标就不需要位移。
    const ordered = changes.toSorted((left, right) => right.from - left.from);
    return [transaction, { changes: ordered, effects }];
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// 命令：Shift+Enter
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `Shift+Enter`：正文段落里写硬换行。
 *
 * 只接管**单选区、无选区、非组字、顶层正文段落内**的这一种情况；列表 / 引用 / 表格 / 代码块 /
 * 标题（含 Setext 内容行）/ MDX / HTML / 源码模式 / 空文档 / 无法确认分类的位置一律返回 `false`，
 * 保持既有入口（浏览器默认换行）不变。
 */
export function insertProseHardBreak(view: EditorView): boolean {
  const { state } = view;
  if (view.composing) {
    return false;
  }
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  const selection = state.selection;
  if (selection.ranges.length !== 1) {
    return false;
  }
  const main = selection.main;
  if (!main.empty) {
    return false;
  }
  // `End` / `Cmd+→` 会把光标停在「视觉行尾 = 隐藏反斜杠之后、行末换行之前」，那里键入会被
  // 反斜杠转义（键入路径有 inputHandler 兜底，键位命令没有）。这里先把落点归一到反斜杠之前。
  const marker = proseHardBreakMarkerBefore(state, main.head);
  const caret = marker ? marker.from : main.head;
  const paragraph = topLevelProseParagraphAt(state, caret);
  if (!paragraph || caret > paragraph.to) {
    return false;
  }

  // 光标正贴在一条已有换行之前（段内软换行）：`\` + 换行会先制造空行让 `\` 退化成
  // 字面字符，因此与段末同路 —— 只插一条裸换行并登记待处理边界，原有 LF 与被它
  // 分隔的后文一个字节都不动；首字确认后只在新插入的换行前补 `\`。
  const beforeExistingLineBreak = state.sliceDoc(caret, caret + 1) === PROSE_LINE_BREAK;
  if (caret < paragraph.to && !beforeExistingLineBreak) {
    if (!interiorSplitFormsHardBreak(state, paragraph.from, caret, paragraph.to)) {
      // 保守回退：切分之后接不住硬换行（后半段会变成新块，或无法证明构成硬换行）。
      // 只写裸换行 —— 与默认入口的落点、历史与光标一致，且**绝不**写下会变成字面字符的
      // 反斜杠。没有标记、没有待处理边界：这里连「同一段」都不再成立。
      view.dispatch({
        changes: { from: caret, insert: PROSE_LINE_BREAK },
        selection: EditorSelection.cursor(caret + 1),
        annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
        userEvent: "input.type",
        scrollIntoView: true,
      });
      return true;
    }
    // 段中：切分后仍是同段续行 ⇒ 反斜杠立刻就是真硬换行，一次事务写完。
    // 它和段末延迟落实的标记同权：登记身份，后续判据失效时在同一条事务里回收。
    view.dispatch({
      changes: { from: caret, insert: `\\${PROSE_LINE_BREAK}` },
      selection: EditorSelection.cursor(caret + 2),
      effects: markProseHardBreakEffect.of([
        {
          id: Symbol("prose-hard-break"),
          position: caret,
          paragraphFrom: paragraph.from,
          newline: caret + 1,
        },
      ]),
      // 与其它 WYSIWYG 结构写入一致：显式进历史 + 显式授权保护层。
      // 注解必须写在这里（`dispatch-annotation-convention.test.ts` 静态扫描字面量）。
      annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
      userEvent: "input.type",
      scrollIntoView: true,
    });
    return true;
  }

  // 段末或已有软换行前：只写裸换行，并登记待处理边界。文档此刻与「普通换行」完全一致。
  view.dispatch({
    changes: { from: caret, insert: PROSE_LINE_BREAK },
    selection: EditorSelection.cursor(caret + 1),
    effects: beginPendingProseHardBreakEffect.of({
      newline: caret,
      paragraphFrom: paragraph.from,
    }),
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent: "input.type",
    scrollIntoView: true,
  });
  return true;
}

/**
 * 切到源码模式时丢弃待处理边界：源码模式不接管键入，留着它会在切回后
 * 用一段「源码模式里编辑过」的内容去补反斜杠。
 */
export const proseHardBreakModeExtender: Extension = EditorState.transactionExtender.of(
  (transaction) => {
    if (!transaction.startState.field(pendingProseHardBreakField, false)) {
      return null;
    }
    const toSource = transaction.effects.some(
      (effect) => effect.is(setEditorModeEffect) && effect.value === "source",
    );
    return toSource ? { effects: clearPendingProseHardBreakEffect.of(null) } : null;
  },
);

export const proseHardBreakKeymap: Extension = Prec.highest(
  keymap.of([{ key: "Shift-Enter", run: insertProseHardBreak }]),
);

/**
 * 把待处理边界补成硬换行（组字结束后的补提交也走这里，保证写出的字节只有一处定义）。
 *
 * 判据不成立时只清掉意图，绝不写标记 —— 与过滤器里的提交分支同一条规则。
 */
function commitPendingBoundary(view: EditorView, userEvent: string): boolean {
  const { state } = view;
  if (state.field(editorModeField, false) === "source") {
    return false;
  }
  const boundary = pendingProseHardBreak(state);
  if (!boundary) {
    return false;
  }
  const fits = pendingBoundaryBecomesHardBreak(
    state,
    state.doc,
    boundary.paragraphFrom,
    boundary.newline,
  );
  if (!fits) {
    view.dispatch({
      effects: clearPendingProseHardBreakEffect.of(null),
      annotations: Transaction.addToHistory.of(false),
      userEvent,
    });
    return false;
  }
  view.dispatch({
    changes: { from: boundary.newline, insert: "\\" },
    effects: [
      markProseHardBreakEffect.of([
        {
          id: Symbol("prose-hard-break"),
          position: boundary.newline,
          paragraphFrom: boundary.paragraphFrom,
          newline: boundary.newline + 1,
        },
      ]),
      clearPendingProseHardBreakEffect.of(null),
    ],
    annotations: [Transaction.addToHistory.of(true), authorizeWysiwygProtectedChange.of(true)],
    userEvent,
  });
  return true;
}

/**
 * 组字结束后的补提交。
 *
 * 组字期间过滤器不改文档（见 `proseHardBreakTransactionFilter`），真实 IME 上屏的那次
 * `input.type.compose` 事务因此只会留下待处理边界；这里在 `compositionGuardRanges`
 * 由「非空 → 空」的那一帧把边界补上。`userEvent` 仍写 `input.type.compose`
 * —— CodeMirror 的历史合并规则会把连写的 `input.type.compose` 永远并进上一条事件，
 * 于是「IME 上屏 + 反斜杠」依旧是一次撤销。
 */
class ProseHardBreakCompositionCommit {
  #scheduled = false;

  update(update: ViewUpdate): void {
    const before = update.startState.field(wysiwygProjectionField, false);
    const after = update.state.field(wysiwygProjectionField, false);
    if ((before?.compositionGuardRanges.length ?? 0) === 0) {
      return;
    }
    if ((after?.compositionGuardRanges.length ?? 0) > 0) {
      return;
    }
    if (!pendingProseHardBreak(update.state)) {
      return;
    }
    // `EditorView.update` 在插件 update 期间是被禁止的；推到微任务里再派发。
    // `commitPendingBoundary` 重新读当前 state，因此这段时间里的其它编辑不会被覆盖。
    if (this.#scheduled) {
      return;
    }
    this.#scheduled = true;
    const view = update.view;
    queueMicrotask(() => {
      this.#scheduled = false;
      if (!view.dom.isConnected) {
        return;
      }
      commitPendingBoundary(view, "input.type.compose");
    });
  }
}

export const proseHardBreakCompositionCommitPlugin: Extension = ViewPlugin.fromClass(
  ProseHardBreakCompositionCommit,
);
