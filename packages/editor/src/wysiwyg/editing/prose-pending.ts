/**
 * @file prose-pending.ts
 * @description 「Enter 在顶层正文里新建空段」时记下的**本次操作身份**：新段的换行区间、光标落点，
 * 以及它下方紧随的那个顶层块。
 *
 * ## 为什么需要这一层身份
 *
 * CommonMark 只看得到段落，看不到「空段」。`123\n\n456`（光标在 `123` 行末）按 Enter 会写成
 * `123\n\n\n\n456`：中间三条空行属于**同一个**段间隙，解析器只说「`123` 与 `456` 之间有间隔」。
 * 而结构分隔规则（`prose-block.ts` 的 `isProseSeparatorLine`）只把间隙里的第一条空行当分隔，
 * 于是新段下方那条本该是分隔的空行会暂时按整行高渲染 —— 键入首字前后 `456` 的行顶会跳动。
 *
 * Enter 事务本身**准确知道**这一条空行的来源（Enter 之前它就是上一段的段后分隔行），所以按
 * 身份把它记下来；撤销 / 重做经 `invertedEffects` 反演，与 `virtual-trailing-line.ts` 的激活
 * 标记是同一模式。判定与渲染仍然只读这一份身份描述，不按行形状猜。
 *
 * ## 身份**不是**显示真相，只补结构规则看不到的那一段
 *
 * - 只在标记的两行位置都还是空行时才生效（`pendingSeparatorLineFrom`），新段一旦有内容就
 *   自然交回结构规则，不会长期把用户手写的空行当分隔；
 * - 位置随每次事务映射（缩进 / 前文插入 / 撤销都跟着走）；
 * - 换行字节被改动（输入、删除、外部全文替换）或换行区间不再恰好是本次写入的那几个换行时，
 *   条目自动淘汰 —— 外部整篇替换、跨块删除、切模式都不会留下会误删用户字节的陈旧条目。
 */

import { invertedEffects } from "@codemirror/commands";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import {
  isBlankLineText,
  syntaxTreeUpTo,
  topLevelBlockAt,
  type ProseParagraph,
} from "./prose-block.ts";

/**
 * 一条 Enter 遗留身份。
 *
 * 坐标全部是**Enter 之后**的文档坐标，随事务映射：
 * - `from` / `to`：本次写入的换行区间（`breaks` 个换行），Backspace 反演时整段删除；
 * - `caret`：Enter 之后的光标落点（空段的落点）；
 * - `blockBelow`：新段（空段）下方紧随的顶层块起点，`null` 表示文末新段。
 */
export interface ProseEnterEntry {
  readonly id: symbol;
  readonly from: number;
  readonly to: number;
  readonly breaks: number;
  readonly caret: number;
  readonly blockBelow: number | null;
}

/** 新增条目（位置随 ChangeSet 映射；`id` 只用于撤销 / 重做反演）。 */
export const addProseEnterEntryEffect = StateEffect.define<ProseEnterEntry>({
  map: (entry, changes) => ({
    ...entry,
    from: changes.mapPos(entry.from, -1),
    to: changes.mapPos(entry.to, 1),
    caret: changes.mapPos(entry.caret, 1),
    blockBelow: entry.blockBelow === null ? null : changes.mapPos(entry.blockBelow, 1),
  }),
});

/** 移除条目：只携带身份（不定义位置映射，替换整篇时不会越界）。 */
export const dropProseEnterEntryEffect = StateEffect.define<readonly symbol[]>();

/** 同时保留的最大条目数：陈旧身份不参与判定，留少量即可。 */
const MAX_ENTRIES = 4;

/** 条目的换行区间是否仍是本次写入的那几个换行。 */
export function entryBytesIntact(state: EditorState, entry: ProseEnterEntry): boolean {
  if (entry.from < 0 || entry.to > state.doc.length || entry.from > entry.to) {
    return false;
  }
  return state.sliceDoc(entry.from, entry.to) === state.lineBreak.repeat(entry.breaks);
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

/** Enter 遗留身份集合：随事务映射；换行字节被改动后自动淘汰（自发清理）。 */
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
    // 改动**触及**本次写入的换行区间（含两端，纯插入也算）时条目立刻退役：用户在空段里
    // 键入 / 删除 / 外部替换都意味着「紧跟新分段」的前提已经过去，退格必须交回原生。
    // 只按区间判定（不看行形状），因此用户自己写下的空行永远不会被误认成这次分段。
    const alive = transaction.docChanged
      ? entries.filter(
          (entry) =>
            !removed.has(entry.id) && !transaction.changes.touchesRange(entry.from, entry.to),
        )
      : entries;
    const mapped = transaction.docChanged
      ? alive.map((entry) => ({
          ...entry,
          from: transaction.changes.mapPos(entry.from, -1),
          to: transaction.changes.mapPos(entry.to, 1),
          caret: transaction.changes.mapPos(entry.caret, 1),
          blockBelow:
            entry.blockBelow === null ? null : transaction.changes.mapPos(entry.blockBelow, 1),
        }))
      : alive;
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
    // 未变化时返回原数组：装饰 / 导航按数组身份做缓存键（避免每次选区变化都重算）。
    return changed ? next : entries;
  },
});

/** 当前仍有效的 Enter 遗留身份（源码模式下同样存在：它们描述文档结构，不是显示）。 */
export function proseEnterEntries(state: EditorState): readonly ProseEnterEntry[] {
  return state.field(proseEnterEntryField, false) ?? [];
}

/**
 * 条目要求折叠的**段后分隔行**（新段下方那条本该是分隔的空行）：返回该行行首偏移。
 *
 * 只有同时满足下面几条才生效 —— 这正是「新段是空段，且它前后各有一条结构分隔」的形状：
 * 1. `blockBelow` 仍落在一条非空行的行首（新段下方确实还有一个块）；
 * 2. 该块上方的一行是空行（新段的段后分隔）；
 * 3. 再上方的一行也是空行（新段本身）。
 *
 * 第 3 条是关键：一旦这条空行已经是间隙里的第一条，结构规则自己会折（`isProseSeparatorLine`），
 * 这里必须返回 `null`，绝不越权多折一条 —— 用户手写的多空行因此不会被长期压掉。
 */
export function pendingSeparatorLineFrom(
  state: EditorState,
  entry: ProseEnterEntry,
): number | null {
  if (entry.blockBelow === null) {
    return null;
  }
  const doc = state.doc;
  if (entry.blockBelow <= 0 || entry.blockBelow >= doc.length) {
    return null;
  }
  const belowLine = doc.lineAt(entry.blockBelow);
  if (belowLine.from !== entry.blockBelow || isBlankLineText(belowLine.text)) {
    return null;
  }
  if (belowLine.number < 3) {
    return null;
  }
  const separator = doc.line(belowLine.number - 1);
  if (!isBlankLineText(separator.text)) {
    return null;
  }
  if (!isBlankLineText(doc.line(belowLine.number - 2).text)) {
    return null;
  }
  return separator.from;
}

/**
 * 新段下方那个块是否仍是顶层普通正文段。
 *
 * 段距只在正文段之间成立：标题有自己的段前留白、列表 / 引用有自己的几何，都不能借用段落
 * 分隔。语法树没跟上时按 `false` 处理（不折，安全侧）。
 */
export function pendingSeparatorTargetIsProse(state: EditorState, entry: ProseEnterEntry): boolean {
  if (entry.blockBelow === null) {
    return false;
  }
  const tree = syntaxTreeUpTo(state, entry.blockBelow);
  if (!tree) {
    return false;
  }
  return topLevelBlockAt(tree, entry.blockBelow)?.name === "Paragraph";
}

/** 当前所有需要按「临时段后分隔」折叠的行首偏移。 */
export function pendingSeparatorLines(state: EditorState): readonly number[] {
  const lines: number[] = [];
  for (const entry of proseEnterEntries(state)) {
    const position = pendingSeparatorLineFrom(state, entry);
    if (position === null || !pendingSeparatorTargetIsProse(state, entry)) {
      continue;
    }
    lines.push(position);
  }
  return lines;
}

/** 该段的下一个顶层块起点（跳过容器 marker 子节点）；没有下一个块时返回 `null`。 */
export function nextBlockStart(paragraph: ProseParagraph): number | null {
  for (let node: SyntaxNode | null = paragraph.node.nextSibling; node; node = node.nextSibling) {
    if (node.name !== "QuoteMark" && node.name !== "ListMark" && node.name !== "HeaderMark") {
      return node.from;
    }
  }
  return null;
}
