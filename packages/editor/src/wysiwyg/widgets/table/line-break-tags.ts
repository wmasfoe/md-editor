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
 * ## 配对反斜杠（换行源码跨度的一部分）
 *
 * `<br>` 的 `<` 会被紧邻的奇数个字面反斜杠转义成普通字符（`C:\<br>` 里的 `<` 不再
 * 是标签）。因此源码里紧贴换行标签、且**数量为偶数（≥2）**的连续反斜杠中，末尾那 1 个
 * 是给标签做配对转义的：`C:\\<br>乙` 渲染为 `C:\` + 换行。
 *
 * 奇偶判定统一复用 `markdown/line-break-paired-backslash.ts` 的 `pairedBackslashStart`，
 * 与正文硬换行的投影（`line-break-projection.ts`）和纯文本复制（`line-break-plain.ts`）
 * 保持同一口径，不在本模块重复维护奇偶规则。
 *
 * 这条配对规则只影响展示/源码跨度划分，不吞任何用户字符：
 *
 * - 读（`findLineBreakSegments`）：偶数个反斜杠紧贴合法标签时，末尾 1 个归入 `break.raw`
 *   （`\<br>`），其余留在文本里 —— 显示 `C:\` + 换行，与用户键入一致（`C:\` 只显示
 *   一个反斜杠），未修改保存逐字还原；
 * - 写（`normalizeTextSegmentLineBreaks`）：真实换行紧接奇数个反斜杠时补 1 个配对反斜杠
 *   （`\\<br>`），使反斜杠成偶数对，GFM 渲染为字面 `\` + 换行，**零多余空格**。
 *
 * 为什么不做“保护空格”：`C:\ <br>` 的保护空格是真实 U+0020，会漏进导出产物，也会把
 * 用户本来就输入的合法空格吞掉；配对反斜杠在源码与渲染产物里都不引入多余字符。
 *
 * 多空格、Tab、全角空格、奇数个反斜杠、`\<br>` 转义、行内代码、实体及不合法标签
 * 都不属于换行源码跨度（行内代码内的换行按 CommonMark §6.1 折成单个空格）。
 *
 * ## 为什么不用正则量词
 *
 * 标签语法统一复用 `@md-editor/shared/internals` 的 `matchLineBreakHtmlTagPrefix`，
 * 不在本模块重复维护属性/空白/自闭合判定。
 */

import { matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";
import { pairedBackslashStart } from "../../../markdown/line-break-paired-backslash.ts";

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
      // 配对反斜杠：偶数个（≥2）连续字面反斜杠紧贴合法换行标签时，末尾 1 个反斜杠
      // 属于换行源码跨度（`\\<br>` 中它是给 `<br>` 做配对转义的），文本保留其余反斜杠。
      // 奇数个反斜杠后的 `<` 已被转义（不是标签），走下面的逐字符转义分支。
      // 奇偶与配对位置统一由 `line-break-paired-backslash.ts` 回答，本模块只负责切段。
      let runEnd = index;
      while (text[runEnd] === "\\") {
        runEnd += 1;
      }
      const pairStart = pairedBackslashStart(text, runEnd);
      if (pairStart !== null && text[runEnd] === "<") {
        const tagRaw = matchLineBreakHtmlTagPrefix(text.slice(runEnd));
        if (tagRaw !== null) {
          buffer += text.slice(index, pairStart);
          flush();
          segments.push({ kind: "break", raw: `\\${tagRaw}` });
          index = runEnd + tagRaw.length;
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
 * **只**把真实换行字符（浏览器粘贴可能带入）写成 `<br>`；已存在的标签保持原始写法
 * （含配对反斜杠归属），因此编辑同格其它文字不会把 `<BR />`/`C:\\<br>` 改写成另一种写法。
 */
export function normalizeCellLineBreaks(text: string): string {
  let out = "";
  for (const segment of findLineBreakSegments(text)) {
    if (segment.kind === "break") {
      // 既有换行（含配对反斜杠与标签原写法）逐字保留。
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
 * 紧接奇数个连续字面反斜杠后的新换行必须补 1 个**配对反斜杠**（`\\<br>`）：
 * 否则 `\` 会把 `<` 转义成字面文本，换行丢失；配对后反斜杠成偶数对，GFM 渲染为
 * 字面 `\` + 换行，源码里不出现任何多余空格。行内代码跨度内按 CommonMark §6.1 把
 * 行尾折成单个 ASCII 空格，绝不写入 `<br>`（那会成为代码字面量）。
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
        // CommonMark §6.1：代码跨度内的行尾（CRLF / CR / LF）替换为单个 ASCII 空格。
        out += text.slice(index, codeEnd).replace(/\r\n?|\n/gu, " ");
        backslashes = 0;
        index = codeEnd;
        continue;
      }
    }
    if (ch === "\r" || ch === "\n") {
      const width = ch === "\r" && text[index + 1] === "\n" ? 2 : 1;
      out += backslashes % 2 === 1 ? `\\${LINE_BREAK_SOURCE}` : LINE_BREAK_SOURCE;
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
