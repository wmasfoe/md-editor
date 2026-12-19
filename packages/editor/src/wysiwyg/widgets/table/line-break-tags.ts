/**
 * @file line-break-tags.ts
 * @description 表格单元格内的行内换行标签识别（纯函数，无 DOM 依赖）。
 *
 * ## 为什么表格单元格要用行内换行标签表达换行
 *
 * GFM 表格的一行数据必须是一条物理行：单元格里出现真实换行会把表格截断成两行。
 * 因此单元格内的“视觉换行”只能写成行内 HTML 换行标签：编辑与显示使用同一映射，
 * 有效的 `<br>` 各种写法都渲染成真实换行且不显示标签。
 *
 * ## 为什么不能只做字符串替换
 *
 * 单元格内容里还可能有行内代码、转义尖括号和字面文本：
 *
 * - `` `甲<br>乙` `` 里的 `<br>` 是**代码字面量**，不能换行；
 * - `甲\<br>乙` 的 `<` 被转义，不是标签；
 * - `甲&lt;br&gt;乙` 是实体文本，不是标签。
 *
 * 因此识别必须跳过代码段与反斜杠转义，且**保留每个标签的原始写法**
 * （`<BR />`、`<br title="x">` 都不能被改写成 `<br>`）。
 *
 * ## 保护空格（与正文防转义策略一致）
 *
 * 紧接奇数个连续字面反斜杠后、只有一个 ASCII 空格且紧跟合法换行标签时
 * （`C:\ <br>乙`），该空格 + 标签是**同一个换行的源码跨度**：显示、视觉选区与
 * 普通复制只保留反斜杠和一个真实换行，不暴露保护空格；源码原样保留保护空格及
 * 标签大小写/属性。多空格、Tab、全角空格、偶数反斜杠、`\<br>` 转义、行内代码、
 * 实体及不合法标签都不属于保护空格。
 *
 * ## 为什么不用正则量词
 *
 * 标签语法统一复用 `@md-editor/shared/internals` 的 `matchLineBreakHtmlTagPrefix`，
 * 不在本模块重复维护属性/空白/自闭合判定。
 */

import { matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";

/** 行内换行标签在**新建**换行时写入的形式（已有标签保持原写法）。 */
export const LINE_BREAK_SOURCE = "<br>";

/** 单元格文本中的一个片段：文本段或换行（换行保留原始写法）。 */
export type CellSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "break"; readonly raw: string };

/**
 * 读取从 `start` 起、长度**与开头相同**的反引号串结束位置（CommonMark 代码段）。
 * 未闭合返回 null。
 */
function readCodeSpanEnd(text: string, start: number): number | null {
  let openEnd = start;
  while (text[openEnd] === "`") {
    openEnd += 1;
  }
  const fenceLength = openEnd - start;
  let index = openEnd;
  while (index < text.length) {
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    let runEnd = index;
    while (text[runEnd] === "`") {
      runEnd += 1;
    }
    // 结束串必须与开头等长；更长的 run 属于另一段代码（CommonMark）。
    if (runEnd - index === fenceLength) {
      return runEnd;
    }
    index = runEnd;
  }
  return null;
}

/**
 * 把单元格展示文本切成“文本段 / 换行”序列。
 *
 * 跳过行内代码段（成对且等长反引号内的一切都是字面量）与被反斜杠转义的字符，
 * 因此 `` `甲<br>乙` ``、`甲\<br>乙` 都不会产生换行。
 */
export function findLineBreakSegments(text: string): readonly CellSegment[] {
  const segments: CellSegment[] = [];
  let buffer = "";
  let index = 0;
  const flush = () => {
    if (buffer) {
      segments.push({ kind: "text", text: buffer });
      buffer = "";
    }
  };
  while (index < text.length) {
    const ch = text[index] ?? "";
    if (ch === "\\") {
      // 保护空格：奇数个连续字面反斜杠 + 恰好一个 ASCII 空格 + 紧接合法换行标签。
      // 该空格归入换行标签的源码写法（raw 前导一个空格），文本只保留反斜杠。
      let runEnd = index;
      while (text[runEnd] === "\\") {
        runEnd += 1;
      }
      const runLength = runEnd - index;
      if (runLength % 2 === 1 && text[runEnd] === " " && text[runEnd + 1] === "<") {
        const tagRaw = matchLineBreakHtmlTagPrefix(text.slice(runEnd + 1));
        if (tagRaw !== null) {
          buffer += text.slice(index, runEnd);
          flush();
          segments.push({ kind: "break", raw: ` ${tagRaw}` });
          index = runEnd + 1 + tagRaw.length;
          continue;
        }
      }
      // 反斜杠转义：原样保留反斜杠与下一个字符（语义留给 Markdown）。
      buffer += ch;
      index += 1;
      const escaped = text[index];
      if (escaped !== undefined) {
        buffer += escaped;
        index += 1;
      }
      continue;
    }
    if (ch === "`") {
      const end = readCodeSpanEnd(text, index);
      if (end !== null) {
        buffer += text.slice(index, end);
        index = end;
        continue;
      }
    }
    if (ch === "<") {
      const raw = matchLineBreakHtmlTagPrefix(text.slice(index));
      if (raw !== null) {
        flush();
        segments.push({ kind: "break", raw });
        index += raw.length;
        continue;
      }
    }
    buffer += ch;
    index += 1;
  }
  flush();
  return segments;
}

/**
 * 把单元格展示文本拆成“视觉行”。
 *
 * 有效换行标签即行边界；代码段与转义文本不拆行。每一行都是原始写法的片段，
 * 因此“未修改就保存”可以逐字还原。
 */
export function splitCellVisualLines(text: string): readonly string[] {
  const lines: string[] = [];
  let current = "";
  for (const segment of findLineBreakSegments(text)) {
    if (segment.kind === "break") {
      lines.push(current);
      current = "";
      continue;
    }
    current += segment.text;
  }
  lines.push(current);
  return lines;
}

/**
 * 展示文本 → 单元格源码单元文本。
 *
 * **只**把真实换行字符（浏览器粘贴可能带入）写成 `<br>`；已存在的标签保持原始写法，
 * 因此编辑同格其它文字不会把 `<BR />` 改写成 `<br>`。
 */
export function normalizeCellLineBreaks(text: string): string {
  let out = "";
  for (const segment of findLineBreakSegments(text)) {
    if (segment.kind === "break") {
      // 既有换行（含保护空格与标签原写法）逐字保留。
      out += segment.raw;
      continue;
    }
    out += normalizeTextSegmentLineBreaks(segment.text);
  }
  return out;
}

/**
 * 把文本段中的真实换行字符（浏览器/粘贴带入）写成 `<br>`。
 *
 * 紧接奇数个连续字面反斜杠后的新换行必须补一个保护空格（` <br>`），否则 `<`
 * 会被反斜杠转义成字面文本；行内代码内不补保护空格，其余反斜杠/字符原样保留。
 */
function normalizeTextSegmentLineBreaks(text: string): string {
  let out = "";
  let backslashes = 0;
  let index = 0;
  while (index < text.length) {
    const ch = text[index] ?? "";
    if (ch === "`" && backslashes % 2 === 0) {
      const codeEnd = readCodeSpanEnd(text, index);
      if (codeEnd !== null) {
        // 沿用既有语义：文本段内换行统一成 `<br>`；代码内不算可保护的真实换行。
        out += text.slice(index, codeEnd).replace(/\r\n?|\n/gu, LINE_BREAK_SOURCE);
        backslashes = 0;
        index = codeEnd;
        continue;
      }
    }
    if (ch === "\r" || ch === "\n") {
      const width = ch === "\r" && text[index + 1] === "\n" ? 2 : 1;
      out += backslashes % 2 === 1 ? ` ${LINE_BREAK_SOURCE}` : LINE_BREAK_SOURCE;
      backslashes = 0;
      index += width;
      continue;
    }
    out += ch;
    if (ch === "\\") {
      backslashes += 1;
    } else {
      backslashes = 0;
    }
    index += 1;
  }
  return out;
}
