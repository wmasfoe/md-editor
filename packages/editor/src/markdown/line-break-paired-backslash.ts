/**
 * @file line-break-paired-backslash.ts
 * @description 换行标记左侧「配对反斜杠」的纯几何判定（投影 / 纯文本 / 剪贴板共用的唯一口径）。
 *
 * ## 为什么需要配对反斜杠
 *
 * Markdown 里紧贴换行标记的**奇数个**字面反斜杠会转义标记自身：
 *
 * - `C:\<br>` 的 `<` 被转义，`<br>` 不是标签（只是字面文本）；
 * - `C:\` + LF 的 LF 被转义，不构成硬换行。
 *
 * 因此要让「字面反斜杠 + 换行」共存，源码必须写成**偶数个**反斜杠：
 * `C:\\<br>`、`C:\\` + LF。此时末尾那 1 个反斜杠是为标记配对的转义反斜杠，
 * 它属于换行源码跨度的一部分 —— 展示与纯文本复制都必须把它一起隐藏，
 * 否则用户会看到 `C:\\` + 换行，比键入时的 `C:\` + 换行多出一个反斜杠（视觉跳变）。
 *
 * 本模块只回答「标记起点左侧有几个连续反斜杠、是否偶数、配对反斜杠在哪」，
 * 不做任何字符串改写；展示（`line-break-projection.ts`）、纯文本
 * （`line-break-plain.ts`）与表格单元格（`line-break-tags.ts`）共用同一判据。
 *
 * ## 与「保护空格」旧口径的区别
 *
 * 旧方案在标记前补一个真实 U+0020，那个空格会漏进导出产物、也会吞掉用户输入的合法空格。
 * 配对反斜杠在源码与渲染产物里都不引入多余字符，因此本项目统一采用配对反斜杠。
 */

/** 反斜杠字符（避免在字面量里反复转义）。 */
export const BACKSLASH = "\\";

/**
 * 反斜杠连续段的几何信息。
 *
 * 用「数量 + 起点」而不是返回字符串，是因为调用方需要的是**范围**：
 * 投影要把它并进替换区间，纯文本要把它并进替换跨度。
 */
export interface BackslashRun {
  /** 连续反斜杠段的起点（第一个反斜杠的位置） */
  readonly from: number;
  /** 连续反斜杠段的终点（最后一个反斜杠之后，即 `to - from` 为数量） */
  readonly to: number;
  /** 反斜杠数量 */
  readonly length: number;
}

/**
 * 读取 `text` 中 `index` 之前紧邻的连续反斜杠段。
 *
 * 只回看**同一行内**的字符：调用方传入的 `text` 通常是所在行文本，
 * 因此不会跨越物理换行把上一行的反斜杠算进来。
 *
 * @param text - 需要回看的文本（通常是标记所在行的完整文本）
 * @param index - 回看起点（在 `text` 中的下标，通常是标记在行内的起点）
 */
export function backslashRunBefore(text: string, index: number): BackslashRun {
  let start = index;
  while (start > 0 && text[start - 1] === BACKSLASH) {
    start -= 1;
  }
  return { from: start, to: index, length: index - start };
}

/**
 * 标记左侧紧邻的**配对反斜杠**起点；没有配对反斜杠时返回 `null`。
 *
 * 判定：左侧连续反斜杠数量为**偶数且 ≥ 2** 时，末尾那 1 个反斜杠是为标记做配对转义的，
 * 它属于换行源码跨度（`C:\\<br>` → 显示 `C:\` + 换行）。
 * 奇数个反斜杠说明标记已被转义（不是换行标记），调用方本来就不该走到这里；
 * 0 个反斜杠则没有配对反斜杠可隐藏。
 *
 * @param text - 标记所在行的完整文本
 * @param markerFrom - 标记在 `text` 中的起点（`<br>` 的 `<`，或硬换行反斜杠的位置）
 * @returns 配对反斜杠在 `text` 中的下标；无配对反斜杠时为 `null`
 */
export function pairedBackslashStart(text: string, markerFrom: number): number | null {
  const run = backslashRunBefore(text, markerFrom);
  if (run.length < 2 || run.length % 2 !== 0) {
    return null;
  }
  return markerFrom - 1;
}

/**
 * 把标记起点向左扩展到配对反斜杠之前（含配对反斜杠）。
 *
 * 用于「投影 / 纯文本替换范围」的起点：把配对反斜杠一并纳入隐藏范围。
 * 没有配对反斜杠时原样返回 `markerFrom`。
 */
export function extendWithPairedBackslash(text: string, markerFrom: number): number {
  return pairedBackslashStart(text, markerFrom) ?? markerFrom;
}
