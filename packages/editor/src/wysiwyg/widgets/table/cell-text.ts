/**
 * @file cell-text.ts
 * @description GFM 管道表格单元格的源码切分与转义映射（纯函数，无 DOM / CM6 依赖）。
 *
 * 为什么单独一层：表格行在源码里是一条物理行，单元格内容靠未转义的 `|` 分隔，
 * 而单元格内又可以出现转义管道 `\|` 与反斜杠对 `\\`。此前 `split` 输出原始源码片段、
 * `serialize` 又无条件给每个 `|` 补反斜杠，导致含 `\|` 的行每提交一次就多一个反斜杠
 * （数据损坏）。这里把三件事拆开：
 *
 * 1. `splitTableRowCellSpans`：按 GFM 语义切出每个单元格的源码跨度（含空白填充区域），
 *    只依赖**该行源码本身**，保留所有原始写法；
 * 2. `decodeTableCellSource`：源码单元文本 → 展示文本。把表格转义管道 `\|`
 *    还原为字面 `|`（GFM 要求 `\|` 在表格内表示 `|`，行内代码内亦同），
 *    其余反斜杠保持字面，避免破坏语义；
 * 3. `encodeTableCellDisplay`：展示文本 → 源码单元文本。保证 `|` 前是奇数个反斜杠，
 *    并在偶数前缀时只补 1 个，与 `decodeTableCellSource` 严格互逆。
 *
 * ## GFM §4.10：切分单元格时只剥离紧贴 `|` 的 **1 个**反斜杠
 *
 * 表格切分是纯词法规则（与行内代码跨度无关）：先按前缀反斜杠的奇偶判定 `|` 是内容
 * 还是分隔符（奇数前缀属内容），再对每个单元格的转义管道做一次“反斜杠 + 竖线 → 竖线”
 * 替换。因此 1 / 3 / 5 个反斜杠接 `|` 解码后分别剩 0 / 2 / 4 个反斜杠，
 * 不是 `(count - 1) / 2` 的折半（那样会多剥一层本属于行内 Markdown 的反斜杠，
 * 如 `` `a\\\|b` `` 应为 `` `a\\|b` `` 而非 `` `a\|b` ``）。
 * 该规则在代码跨度内、外完全一致，无需（也不应该）区分上下文。
 *
 * 由此推论：解码结果里每个 `|` 前的反斜杠数**恒为偶数**。编码端只需处理两种情形：
 *
 * - 偶数 m → 写 m+1（奇数，既保护管道又与解码严格互逆）；
 * - 奇数 m → 保持 m（已是奇数即已受保护）。逐字还原在数学上不可达
 *   （需 n-1=m 且 n 为奇数 ⇒ m 必须为偶数），保持原样可做到不切裂单元格、渲染输出
 *   完全一致，且再保存一次即为稳定 no-op（零漂移）。
 *
 * ## 为什么前导/尾随管道必须逐行判定
 *
 * GFM 表格的“两端管道可选”是**逐行**成立的（`A | B` 与 `| a | b |` 可以混用）。
 * 用表头/分隔行推导出的单一 `hasLeadingPipes` 去切 body 行，会让实际带首管道的
 * 行多出一个幽灵空单元格（列数错乱）。因此切分只看当前行。
 */

/** 单个单元格在表格行内的源码跨度（下标相对行首）。 */
export interface TableCellSourceSpan {
  /** 单元格内容（去掉两侧空白）的起始下标；空白单元格为插入点（= regionFrom）。 */
  readonly from: number;
  /** 单元格内容（去掉两侧空白）的结束下标。 */
  readonly to: number;
  /** `[from, to)` 的源码原文（保留转义写法）。 */
  readonly raw: string;
  /** 单元格原始区域（相邻未转义管道之间，含两侧空白填充）的起始下标。 */
  readonly regionFrom: number;
  /** 单元格原始区域的结束下标。 */
  readonly regionTo: number;
}

const CELL_WHITESPACE = /\s/u;

/** 行内位置 `index` 处的字符是否被奇数个反斜杠转义。 */
function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/** 该行源码是否以未转义的 `|` 结尾（忽略行尾空白；与 `splitTableRowCellSpans` 的尾部管道剥离一致）。 */
export function rowHasTrailingPipe(line: string): boolean {
  let contentStart = 0;
  let contentEnd = line.length;
  while (contentStart < contentEnd && CELL_WHITESPACE.test(line[contentStart] ?? "")) {
    contentStart += 1;
  }
  while (contentEnd > contentStart && CELL_WHITESPACE.test(line[contentEnd - 1] ?? "")) {
    contentEnd -= 1;
  }
  if (contentStart >= contentEnd) {
    return false;
  }
  if (line[contentStart] === "|") {
    contentStart += 1;
  }
  return (
    contentEnd > contentStart && line[contentEnd - 1] === "|" && !isEscapedAt(line, contentEnd - 1)
  );
}

/** 该行源码是否以未转义的 `|` 开头（GFM 两端管道可选，且逐行独立）。 */
export function rowHasLeadingPipe(line: string): boolean {
  let index = 0;
  while (index < line.length && CELL_WHITESPACE.test(line[index] ?? "")) {
    index += 1;
  }
  return line[index] === "|";
}

function spanForRegion(line: string, regionFrom: number, regionTo: number): TableCellSourceSpan {
  let from = regionFrom;
  let to = regionTo;
  let hasContent = false;
  for (let i = regionFrom; i < regionTo; i += 1) {
    if (!CELL_WHITESPACE.test(line[i] ?? "")) {
      hasContent = true;
      break;
    }
  }
  if (!hasContent) {
    return { from: regionFrom, to: regionFrom, raw: "", regionFrom, regionTo };
  }
  while (from < to && CELL_WHITESPACE.test(line[from] ?? "")) {
    from += 1;
  }
  while (to > from && CELL_WHITESPACE.test(line[to - 1] ?? "")) {
    to -= 1;
  }
  return { from, to, raw: line.slice(from, to), regionFrom, regionTo };
}

/**
 * 按 GFM 管道语义切分一行表格源码，返回每个单元格的源码跨度。
 *
 * - 行首/行尾空白不计入内容；行首管道在该行存在时剥离（逐行判定）；
 * - 行尾管道仅在没有被反斜杠转义时剥离；
 * - 未转义的 `|` 是单元格分隔符；`\|`（奇数个反斜杠前缀）属于单元格内容。
 */
export function splitTableRowCellSpans(line: string): readonly TableCellSourceSpan[] {
  let contentStart = 0;
  let contentEnd = line.length;
  while (contentStart < contentEnd && CELL_WHITESPACE.test(line[contentStart] ?? "")) {
    contentStart += 1;
  }
  while (contentEnd > contentStart && CELL_WHITESPACE.test(line[contentEnd - 1] ?? "")) {
    contentEnd -= 1;
  }
  if (contentStart >= contentEnd) {
    return [];
  }
  if (line[contentStart] === "|") {
    contentStart += 1;
  }
  if (
    contentEnd > contentStart &&
    line[contentEnd - 1] === "|" &&
    !isEscapedAt(line, contentEnd - 1)
  ) {
    contentEnd -= 1;
  }

  const spans: TableCellSourceSpan[] = [];
  let segmentStart = contentStart;
  let backslashes = 0;
  for (let i = contentStart; i < contentEnd; i += 1) {
    const ch = line[i] ?? "";
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    if (ch === "|" && backslashes % 2 === 0) {
      spans.push(spanForRegion(line, segmentStart, i));
      segmentStart = i + 1;
    }
    backslashes = 0;
  }
  spans.push(spanForRegion(line, segmentStart, contentEnd));
  return spans;
}

/** 切分一行表格源码并返回各单元格去除两侧空白后的源码文本。 */
export function splitTableRowCells(line: string): readonly string[] {
  return splitTableRowCellSpans(line).map((span) => span.raw);
}

/**
 * 给源码单元文本里的未转义管道补一个反斜杠（幂等）。
 *
 * 已经带奇数个反斜杠前缀的 `\|` 视为已转义并保持原样；偶数前缀（含 0）补齐为奇数。
 * 用于整行结构操作（`serializeTableRow`）——输入是源码单元文本而不是展示文本。
 */
export function escapeTableCellText(text: string): string {
  return escapeUnescapedPipes(text.replace(/\r\n?/g, " ").replace(/\n/g, " ").trim());
}

function escapeUnescapedPipes(text: string): string {
  let out = "";
  let backslashes = 0;
  for (const ch of text) {
    if (ch === "\\") {
      backslashes += 1;
      out += ch;
      continue;
    }
    if (ch === "|") {
      if (backslashes % 2 === 0) {
        out += "\\";
      }
      out += "|";
      backslashes = 0;
      continue;
    }
    backslashes = 0;
    out += ch;
  }
  return out;
}

/**
 * 解码源码单元文本中的表格转义管道：奇数 n 个反斜杠 + `|` → 少 **1 个**反斜杠 + `|`。
 *
 * 与 GFM §4.10 的表格切分一致（纯词法、与代码跨度无关）：切分器只剥离紧贴 `|` 的
 * 那 1 个反斜杠，其余反斜杠属于单元格内容（由行内 Markdown 规则解释）。
 */
function decodePipeEscapes(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\") {
      let runEnd = i;
      while (text[runEnd] === "\\") {
        runEnd += 1;
      }
      const count = runEnd - i;
      if (text[runEnd] === "|" && count % 2 === 1) {
        out += `${"\\".repeat(count - 1)}|`;
        i = runEnd + 1;
        continue;
      }
      out += text.slice(i, runEnd);
      i = runEnd;
      continue;
    }
    out += text[i] ?? "";
    i += 1;
  }
  return out;
}

/**
 * 源码单元文本 → 展示文本。
 *
 * 只还原表格转义管道（奇数个反斜杠 + `|` → 少 1 个反斜杠 + `|`，与 GFM §4.10 切分器
 * 逐字对应）；其余反斜杠序列保持字面，避免把 `\*`、`\\` 等语义不同的转义错误展开。
 */
export function decodeTableCellSource(raw: string): string {
  return decodePipeEscapes(raw);
}

/**
 * 展示文本 → 源码单元文本（与 `decodeTableCellSource` 互逆）。
 *
 * 展示文本中每个 `|` 前若已有 m 个连续反斜杠：m 为偶数时补到 m+1（奇数，既不切裂
 * 单元格又与解码逐字互逆）；m 为奇数时保持 m（已是奇数即已受保护，不切格、渲染等价、
 * 再保存稳定）——绝不用偶数个反斜杠前置 `|`。其它字符原样保留。
 */
export function encodeTableCellDisplay(display: string): string {
  let out = "";
  let backslashes = 0;
  for (const ch of display) {
    if (ch === "\\") {
      backslashes += 1;
      out += ch;
      continue;
    }
    if (ch === "|") {
      // 偶数前缀补 1 个凑成奇数；奇数前缀直接保留（上面已写进 out）。
      if (backslashes % 2 === 0) {
        out += "\\";
      }
      out += "|";
      backslashes = 0;
      continue;
    }
    backslashes = 0;
    out += ch;
  }
  return out;
}
