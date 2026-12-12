/**
 * @file prose-pending.ts
 * @description 「Enter 在顶层正文里新建空段」时记下的**本次操作身份**：新段的换行区间与光标落点。
 *
 * ## 为什么需要这一层身份
 *
 * CommonMark 只看得到段落，看不到「空段」。`123\n\n456`（光标在 `123` 行末）按 Enter 会写成
 * `123\n\n\n\n456`：中间三条空行属于**同一个**段间隙，解析器只说「`123` 与 `456` 之间有间隔」。
 * 而结构分隔规则（`prose-block.ts` 的 `isProseSeparatorLine`）只把间隙里的第一条空行当分隔，
 * 于是新段下方那条本该是分隔的空行会暂时按整行高渲染 —— 键入首字前后 `456` 的行顶会跳动。
 *
 * Enter 事务本身**准确知道**这一条空行的来源，所以按身份把它记下来；撤销 / 重做经
 * `invertedEffects` 反演，与 `virtual-trailing-line.ts` 的激活标记是同一模式。
 *
 * ## 身份**不是**显示真相，只补结构规则看不到的那一条
 *
 * 「本次结构分隔」的落点是**新段那一行紧下面的一行**（`caret + 1`）：无论 Enter 落在段末、
 * 段首还是新建的空段上，新段与其下方块之间正好隔着这一条空行。判据全部是身份 + 局部结构：
 *
 * 1. `caret` 必须是**空行的行首**（新段自己那一行，零长度）；
 * 2. `caret + 1` 必须是另一条空行的行首（本次结构分隔）；
 * 3. 该行不是另一条身份的「新段」行（连续 Enter 时前一条的目标已经变成后一条的行）；
 * 4. 该行下方还有一条**顶层正文段**（文末没有下一段，就不折）。
 *
 * 只折这一条，因此**用户原来手写的空行一律不折**（它们在本次结构分隔之后）。新段一旦有内容，
 * `caret` 落到内容行上，身份自然退役，结构规则接手，不会长期把用户手写的空行当分隔。
 *
 * ## 生命周期
 *
 * - 位置随每次事务映射（缩进 / 前文插入 / 撤销都跟着走）；`from` / `to` 用左结合，
 *   所以「光标处再按一次 Enter」「在新段里键入首字」这类**端点相邻**的编辑不会把身份
 *   误判成内容改动（这是 2026-12 修的第二个缺陷：连按 Enter 后逐次退格无法还原）。
 * - 换行字节真的被改写（在区间里入力、删掉换行、外部整篇替换）时条目退役，且退役是
 *   **可逆历史效果**：`proseEnterEntryTransactionExtender` 补一条显式 drop，
 *   `invertedEffects` 才能在撤销时把身份连同几何一起装回来。
 * - 撤销 / 重做经 `invertedEffects` 反演；切源码模式时读取侧一律跳过（见 `prose-enter.ts`）。
 */

import { invertedEffects } from "@codemirror/commands";
import {
  EditorState,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Transaction,
} from "@codemirror/state";
import {
  isBlankLineText,
  nextNonBlankLineNumber,
  syntaxTreeUpTo,
  topLevelBlockAt,
} from "./prose-block.ts";

/**
 * 一条 Enter 遗留身份。
 *
 * 坐标全部是**Enter 之后**的文档坐标，随事务映射：
 * - `from` / `to`：本次写入的换行区间（`breaks` 个换行），Backspace 反演时整段删除；
 * - `caret`：Enter 之后的光标落点（新段那一行）。
 */
export interface ProseEnterEntry {
  readonly id: symbol;
  readonly from: number;
  readonly to: number;
  readonly breaks: number;
  readonly caret: number;
}

/**
 * 端点**两侧收缩**映射：插在 `from` 上的编辑把区间整体右移，插在 `to` 上的编辑留在区间之外。
 *
 * 这是 2026-12 修复的缺陷根因之一。之前 `to` 用右结合：在新段里键入首字、或在新段上再按一次
 * Enter，插入都落在 `to` 上，右结合会把插入吞进区间，让身份立刻失效（撤销首字后再退格还原不了）。
 * `from` 同理用右结合：段首插段时新段落在 `from` 上，再按一次 Enter 会把新行插进旧区间里，
 * 于是「连按两次 Enter」只能还原一次。
 */
function mapEntry(entry: ProseEnterEntry, changes: ChangeDesc): ProseEnterEntry {
  return {
    ...entry,
    from: changes.mapPos(entry.from, 1),
    to: changes.mapPos(entry.to, -1),
    caret: changes.mapPos(entry.caret, 1),
  };
}

/** 新增条目（位置随 ChangeSet 映射；`id` 只用于撤销 / 重做反演）。 */
export const addProseEnterEntryEffect = StateEffect.define<ProseEnterEntry>({
  map: (entry, changes) => mapEntry(entry, changes),
});

/** 移除条目：只携带身份（不定义位置映射，替换整篇时不会越界）。 */
export const dropProseEnterEntryEffect = StateEffect.define<readonly symbol[]>();

/** 同时保留的最大条目数：连续 Enter 的每一次都要能逐次退格还原，留够即可。 */
const MAX_ENTRIES = 8;

/** 条目的换行区间是否仍是本次写入的那几个换行。 */
export function entryBytesIntact(state: EditorState, entry: ProseEnterEntry): boolean {
  if (entry.from < 0 || entry.to > state.doc.length || entry.from > entry.to) {
    return false;
  }
  return state.sliceDoc(entry.from, entry.to) === state.lineBreak.repeat(entry.breaks);
}

/** 映射之后是否会退役（字节被改写 / 区间不再恰好是本次写入的换行）。 */
function retiresAfter(state: EditorState, entry: ProseEnterEntry, changes: ChangeDesc): boolean {
  return !entryBytesIntact(state, mapEntry(entry, changes));
}

/**
 * 官方 inverted-effects 机制：add 的逆 = 按身份 remove；remove 的逆 = 从 `startState` 取回原
 * 条目（其坐标正是逆事务的目标坐标）再 add。撤销 Enter 会连同身份一起回退，重做再装回来，
 * 几何与文档一一对应。
 */
export const proseEnterEntryInvertedEffects = invertedEffects.of((transaction) => {
  const inverse: StateEffect<unknown>[] = [];
  const startEntries = transaction.startState.field(proseEnterEntryField, false) ?? [];
  for (const effect of transaction.effects) {
    if (effect.is(addProseEnterEntryEffect)) {
      inverse.push(dropProseEnterEntryEffect.of([effect.value.id]));
      continue;
    }
    if (!effect.is(dropProseEnterEntryEffect)) {
      continue;
    }
    const byId = new Map(startEntries.map((entry) => [entry.id, entry] as const));
    for (const id of effect.value) {
      const restored = byId.get(id);
      if (restored) {
        inverse.push(addProseEnterEntryEffect.of(restored));
      }
    }
  }
  return inverse;
});

/**
 * 身份被文档改动自然淘汰时补一个可逆 remove，让撤销能把它连同几何一起恢复。
 *
 * 字段自身的「字节被改写」清理不在历史里，只有显式 effect 才能被 `invertedEffects` 反演 ——
 * 少了这一步，撤销在新区间里键入的首字之后身份不会回来，退格就只能删掉一个换行。
 */
export const proseEnterEntryTransactionExtender = EditorState.transactionExtender.of(
  (transaction: Transaction) => {
    if (!transaction.docChanged) {
      return null;
    }
    const entries = transaction.startState.field(proseEnterEntryField, false) ?? [];
    if (entries.length === 0) {
      return null;
    }
    const retired = entries.filter((entry) =>
      retiresAfter(transaction.state, entry, transaction.changes),
    );
    return retired.length > 0
      ? { effects: dropProseEnterEntryEffect.of(retired.map((entry) => entry.id)) }
      : null;
  },
);

/**
 * Enter 遗留身份集合：随事务映射；换行字节被改动后自动淘汰（自发清理）。
 *
 * 未变化时返回原数组：装饰 / 导航按数组身份做缓存键（避免每次选区变化都重算）。
 */
export const proseEnterEntryField = StateField.define<readonly ProseEnterEntry[]>({
  create() {
    return [];
  },
  update(entries, transaction) {
    const removed = new Set<symbol>();
    for (const effect of transaction.effects) {
      if (effect.is(dropProseEnterEntryEffect)) {
        for (const id of effect.value) {
          removed.add(id);
        }
      }
    }
    const mapped = transaction.docChanged
      ? entries.map((entry) => mapEntry(entry, transaction.changes))
      : entries;
    let next = mapped.filter(
      (entry) => !removed.has(entry.id) && entryBytesIntact(transaction.state, entry),
    );
    let changed =
      next.length !== entries.length || next.some((entry, index) => entry !== entries[index]);
    for (const effect of transaction.effects) {
      if (!effect.is(addProseEnterEntryEffect)) {
        continue;
      }
      const entry = effect.value;
      if (next.some((item) => item.id === entry.id)) {
        continue;
      }
      if (!entryBytesIntact(transaction.state, entry)) {
        continue;
      }
      next = [...next, entry].slice(-MAX_ENTRIES);
      changed = true;
    }
    return changed ? next : entries;
  },
});

/** 当前仍有效的 Enter 遗留身份（源码模式下同样存在：它们描述文档结构，不是显示）。 */
export function proseEnterEntries(state: EditorState): readonly ProseEnterEntry[] {
  return state.field(proseEnterEntryField, false) ?? [];
}

/**
 * 该身份要求折叠的**本次结构分隔行**行首（新段那一行紧下面的一行）；不成立时返回 `null`。
 *
 * 判据见文件头：新段是空行行首、紧下面那行也是空行、该行不是另一条身份的新段、且该行下方
 * 还有顶层正文段。只返回这一条 —— 用户手写的空行在它之后，一律保持整行高与可停靠。
 */
export function pendingSeparatorLine(state: EditorState, entry: ProseEnterEntry): number | null {
  const doc = state.doc;
  const caretLine = doc.lineAt(entry.caret);
  if (caretLine.from !== entry.caret || !isBlankLineText(caretLine.text)) {
    return null;
  }
  const target = entry.caret + 1;
  if (target >= doc.length) {
    return null;
  }
  const targetLine = doc.lineAt(target);
  if (targetLine.from !== target || !isBlankLineText(targetLine.text)) {
    return null;
  }
  // 连续 Enter：前一条身份的目标已经变成后一条身份的新段行，那条属于「新段」而不是分隔。
  if (proseEnterEntries(state).some((other) => other.id !== entry.id && other.caret === target)) {
    return null;
  }
  const nextNumber = nextNonBlankLineNumber(state, targetLine.number + 1);
  if (nextNumber === null) {
    return null;
  }
  const nextFrom = doc.line(nextNumber).from;
  const tree = syntaxTreeUpTo(state, nextFrom);
  if (!tree) {
    return null;
  }
  return topLevelBlockAt(tree, nextFrom)?.name === "Paragraph" ? target : null;
}

/** 当前所有需要按「本次结构分隔」折叠的行首偏移（按文档顺序去重）。 */
export function pendingSeparatorLines(state: EditorState): readonly number[] {
  const lines: number[] = [];
  for (const entry of proseEnterEntries(state)) {
    const position = pendingSeparatorLine(state, entry);
    if (position !== null && !lines.includes(position)) {
      lines.push(position);
    }
  }
  return lines;
}
