/**
 * @file prose-pending.ts
 * @description 「Enter 在顶层正文里新建空段」的**本次操作身份**：一条**链**记录一串连续的 Enter。
 *
 * ## 为什么是「链」而不是「每条 Enter 一条记录」
 *
 * CommonMark 只看得到段落，看不到「空段」。`123\n\n456`（光标在 `123` 行末）按 Enter 会写成
 * `123\n\n\n\n456`：中间三条空行属于**同一个**段间隙，解析器只说「`123` 与 `456` 之间有间隔」。
 * 而结构分隔规则（`prose-block.ts` 的 `isProseSeparatorLine`）只把间隙里的第一条空行当分隔，
 * 于是新段下方那条本该是分隔的空行会暂时按整行高渲染 —— 键入首字前后 `456` 的行顶会跳动。
 * Enter 事务自己知道这条空行的来源，所以按身份把它记下来。
 *
 * 记录粒度必须是**链**：同一次连续操作里每按一次 Enter，新换行都紧贴上一次写入的 run 生长，
 * 退出时又必须严格后进先出。若按「每条 Enter 一条记录」记账，条数随按键次数无界增长 ——
 * 要么用固定容量把仍在回退路径上的旧记录挤掉（`N` 次 Enter 只能退回 `N-8` 次），要么每次事务
 * 都线性映射整条链。链记录是**常数大小**的等价表示：
 *
 * | 场景（连续 Enter） | 换行布局 | 退格顺序 |
 * | --- | --- | --- |
 * | 段末（`123|`，含文末） | `[首条 run][1][1]…` | 从**尾部**每次删一条，最后删首条 run |
 * | 段首（`|456`） | `[1][1]…[首条 run]` | 从**尾部**（即最新那条 1）每次删一条，最后删首条 run |
 *
 * 两种布局的退格规则可以统一成：光标所在处往前删一条换行；只剩首条 run 时删整段 run。
 * 两种布局的覆盖区间也同形：`[gapStart, gapStart + firstBreaks + ones)` 全都是换行，差别只在
 * 首条 run 位于区间**前端**（段末 / 文末 / 续行边界）还是**尾端**（段首插段）。
 *
 * ## 字段
 *
 * - `gapStart`：整条链的换行 run 起点（段首插段时不动，后续 Enter 往区间尾端生长）；
 * - `firstBreaks`：首条 Enter 写入的换行条数（1 = 文末复用尾随换行 / 续行边界，2 = 常规分段）；
 * - `firstAtStart`：首条 run 是否位于区间前端（段首插段时为 `false`，首条 run 在尾端）；
 * - `ones`：之后在新建空段上再按 Enter 的次数（每次 1 条换行）；
 * - `caret`：最新那条空行的光标落点（frontier），随事务映射。
 *
 * ## 生效判据（只认身份 + 局部结构，不按空行形状猜）
 *
 * 链的字节**必须仍是** `firstBreaks + ones` 条连续换行，且从一条行末开始 —— 任何真实改写
 * （在链里入力、删换行、外部整篇替换）都会让链退役。退役与变化都走**可逆历史效果**
 * （`setProseEnterChainsEffect` + `invertedEffects`），撤销能把链连同几何一起装回来。
 *
 * 「本次结构分隔」= frontier 那一行紧下面的一行（`caret + 1`），只折这一条，因此用户原来
 * 手写的空行（在它之后）一律保持整行高与可停靠。
 */

import { invertedEffects } from "@codemirror/commands";
import { EditorState, StateEffect, StateField, type ChangeDesc } from "@codemirror/state";
import {
  isBlankLineText,
  nextNonBlankLineNumber,
  syntaxTreeUpTo,
  topLevelBlockAt,
} from "./prose-block.ts";

/** 一条 Enter 链（同一次连续操作的全部 Enter）。坐标都是当前文档坐标，随事务映射。 */
export interface ProseEnterChain {
  readonly id: symbol;
  readonly gapStart: number;
  readonly firstBreaks: number;
  readonly firstAtStart: boolean;
  readonly ones: number;
  readonly caret: number;
}

/** 同时保留的最大链数：链是常数大小，同一次连按只占一条；其余按「最近使用」回收。 */
export const MAX_PROSE_ENTER_CHAINS = 8;

function mapChain(chain: ProseEnterChain, changes: ChangeDesc): ProseEnterChain {
  return {
    ...chain,
    // 区间起点用左结合：链自身往区间尾端生长的插入不该把 `gapStart` 推走；
    // frontier 用右结合，落到新段里的编辑不会把光标吞进链。
    gapStart: changes.mapPos(chain.gapStart, -1),
    caret: changes.mapPos(chain.caret, 1),
  };
}

/**
 * 链的换行字节是否仍是本次写入的那一串（且从一条行末开始）。
 *
 * **常数开销、零分配**：不 `repeat` 出整段换行字符串、也不 `sliceDoc` 整段区间（长链上那等于
 * 每次事务都分配并读一条几百字符的字符串）。CodeMirror 的 `Text` 内部只把 `\n` 当行分隔
 * （`\r\n` / `\r` 在入文档时就已归一，`state.lineBreak` 恒为 `"\n"`），因此
 * 「`[gapStart, end)` 整段都是逻辑换行」等价于：
 *
 * 1. `gapStart` 落在一条行的行末；`end` 落在一条行的行首；
 * 2. 两条行的**行号差**恰好等于换行条数（中间每一行因此都是空行）。
 *
 * 两个条件一起还蕴含区间长度恰好是 `换行条数 × lineBreak.length`，无需比较字符内容。
 */
export function chainBytesIntact(state: EditorState, chain: ProseEnterChain): boolean {
  const doc = state.doc;
  const total = chain.firstBreaks + chain.ones;
  const end = chain.gapStart + total * state.lineBreak.length;
  if (chain.gapStart < 0 || chain.ones < 0 || end > doc.length) {
    return false;
  }
  const startLine = doc.lineAt(chain.gapStart);
  if (startLine.to !== chain.gapStart) {
    return false;
  }
  const endLine = doc.lineAt(end);
  return endLine.from === end && endLine.number - startLine.number === total;
}

/** 首条 run 在区间里的起点：段末布局在前端，段首布局在 1 段之后。 */
export function firstRunStart(chain: ProseEnterChain, lineBreakLength: number): number {
  return chain.firstAtStart ? chain.gapStart : chain.gapStart + chain.ones * lineBreakLength;
}

/**
 * 整条身份集合的**替换**效果（Enter / Backspace 都整集合写回）。
 *
 * 用「写回完整集合」而不是逐条 add/remove：链的每次推进（`ones`+1、`caret` 前移、退格回退）
 * 都是一次整体状态变更，逆操作就是上一份快照 —— 由 `invertedEffects` 统一给。
 */
export const setProseEnterChainsEffect = StateEffect.define<readonly ProseEnterChain[]>({
  map: (chains, changes) => chains.map((chain) => mapChain(chain, changes)),
});

/**
 * 官方 inverted-effects 机制：一次 `set` 的逆 = 用 `startState` 的整份链集合写回。
 *
 * 撤销键入 / 退格 / 外部改动时，链连同几何一起回到上一步；重做再推回去。
 */
export const proseEnterChainsInvertedEffects = invertedEffects.of((transaction) => {
  if (!transaction.effects.some((effect) => effect.is(setProseEnterChainsEffect))) {
    return [];
  }
  const before = transaction.startState.field(proseEnterChainsField, false) ?? [];
  return [setProseEnterChainsEffect.of(before)];
});

/**
 * 链被文档改动自然淘汰时补一条可逆的写回，让撤销能把它连同几何一起恢复。
 *
 * 字段自身的「字节被改写」清理不在历史里，只有显式 effect 才能被 `invertedEffects` 反演 ——
 * 少了这一步，撤销在链里键入的首字之后链不会回来，退格就只能删掉一个换行。
 */
export const proseEnterChainsTransactionExtender = EditorState.transactionExtender.of(
  (transaction) => {
    if (!transaction.docChanged) {
      return null;
    }
    const chains = transaction.startState.field(proseEnterChainsField, false) ?? [];
    if (chains.length === 0) {
      return null;
    }
    // 本次事务自己写回整份集合（Enter / Backspace）时，可逆性已由 invertedEffects 保证，
    // 这里不能再追加一份写回，否则会盖掉本次推进后的集合。
    if (transaction.effects.some((effect) => effect.is(setProseEnterChainsEffect))) {
      return null;
    }
    const mapped = chains.map((chain) => mapChain(chain, transaction.changes));
    const survived = mapped.filter((chain) => chainBytesIntact(transaction.state, chain));
    return survived.length === mapped.length
      ? null
      : { effects: setProseEnterChainsEffect.of(survived) };
  },
);

/**
 * 当前 Enter 链集合：随事务映射；换行字节被改写后自动淘汰（自发清理）。
 *
 * 未变化时返回原数组：装饰 / 导航按数组身份做缓存键（避免每次选区变化都重算）。
 */
export const proseEnterChainsField = StateField.define<readonly ProseEnterChain[]>({
  create() {
    return [];
  },
  update(chains, transaction) {
    // 本次命令写回的整份集合（Enter / Backspace）：坐标已是新文档坐标，直接以它为准，
    // 不再映射旧集合（省掉一次与按键次数无关、但完全可以避免的遍历）。
    let replacement: readonly ProseEnterChain[] | null = null;
    for (const effect of transaction.effects) {
      if (effect.is(setProseEnterChainsEffect)) {
        replacement = effect.value;
      }
    }
    // 只移动光标 / 与链无关的事务：**一个字节都不核对**，直接返回旧字段
    // （长连按之后仅移动光标不该再触碰整条链）。
    if (replacement === null && !transaction.docChanged) {
      return chains;
    }
    const mapped = replacement ?? chains.map((chain) => mapChain(chain, transaction.changes));
    const next = mapped.filter((chain) => chainBytesIntact(transaction.state, chain));
    const changed =
      next.length !== chains.length || next.some((chain, index) => chain !== chains[index]);
    return changed ? next : chains;
  },
});

/** 当前仍然有效的 Enter 链（源码模式下同样存在：它们描述文档结构，不是显示）。 */
export function proseEnterChains(state: EditorState): readonly ProseEnterChain[] {
  return state.field(proseEnterChainsField, false) ?? [];
}

/**
 * 该链要求折叠的**本次结构分隔行**行首（frontier 那一行紧下面的一行）；不成立时返回 `null`。
 *
 * 判据：frontier 是零长度空行的行首 → 下一行也是空行的行首 → 该行不是另一条链的 frontier
 * → 该行下方还有顶层正文段。只返回这一条 —— 用户手写的空行在它之后，一律保持整行高与可停靠。
 */
export function pendingSeparatorLine(state: EditorState, chain: ProseEnterChain): number | null {
  const doc = state.doc;
  const caretLine = doc.lineAt(chain.caret);
  if (caretLine.from !== chain.caret || !isBlankLineText(caretLine.text)) {
    return null;
  }
  const target = chain.caret + 1;
  if (target >= doc.length) {
    return null;
  }
  const targetLine = doc.lineAt(target);
  if (targetLine.from !== target || !isBlankLineText(targetLine.text)) {
    return null;
  }
  // 连续 Enter：前一条链的 frontier 变成后一条链的新段行时，那条属于「新段」而不是分隔。
  if (proseEnterChains(state).some((other) => other.id !== chain.id && other.caret === target)) {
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
  for (const chain of proseEnterChains(state)) {
    const position = pendingSeparatorLine(state, chain);
    if (position !== null && !lines.includes(position)) {
      lines.push(position);
    }
  }
  return lines;
}

/** 把一条链推进一位（`ones`+1、frontier 前移），并把集合写回用的数组拼好。 */
export function withExtendedChain(
  chains: readonly ProseEnterChain[],
  chain: ProseEnterChain,
  next: ProseEnterChain,
): readonly ProseEnterChain[] {
  return chains.map((item) => (item.id === chain.id ? next : item));
}

/** 追加一条新链（超出容量时按最旧的先回收：同一次连按只占一条）。 */
export function withAppendedChain(
  chains: readonly ProseEnterChain[],
  chain: ProseEnterChain,
): readonly ProseEnterChain[] {
  const kept = chains.filter((item) => item.id !== chain.id);
  return [...kept, chain].slice(-MAX_PROSE_ENTER_CHAINS);
}

/** 移除一条链（首条 run 已整体回退）。 */
export function withoutChain(
  chains: readonly ProseEnterChain[],
  chain: ProseEnterChain,
): readonly ProseEnterChain[] {
  return chains.filter((item) => item.id !== chain.id);
}

/** 新建一条链的 id（只用于逆操作定位，不参与判定）。 */
export function newProseEnterChainId(): symbol {
  return Symbol("prose-enter-chain");
}
