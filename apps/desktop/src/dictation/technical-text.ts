/**
 * @file technical-text.ts
 * @description 听写格式化共享的字符/标点分类与技术文本保护边界：
 * 识别 URL、邮箱、路径、Markdown 链接/标签、行内代码、版本号、日期/时间、文件名等
 * 不应被自动标点或空格改写的片段，并提供受保护位置/结尾判断。
 * 只做简单的按码点判断与空白切词 + 子串/邻接扫描，不引入正则或完整分词器。
 */

/** 句末标点：命中后不再追加任何句末标点。 */
export const TERMINAL_PUNCTUATION = new Set(["。", "！", "？", "!", "?", ".", "…"]);

/** 边界去重的“可衔接标点”：句末与逗号类，不包含引号/括号（before 的开引号、after 的闭引号不算重复）。 */
export const JOIN_PUNCTUATION = new Set([...TERMINAL_PUNCTUATION, ..."，,、；;：:"]);

/** 所有标点/符号：用于避免在标点旁重复插入或拼接。 */
const PUNCTUATION = new Set([
  ...TERMINAL_PUNCTUATION,
  ..."，,、；;：:·-—~《》「」『』【】（）()[]{}“”‘’\"'*_#|/\\<>@&%+=",
]);

/** 位于片段末尾时表示“被引号包裹”，句末标点要插在它前面。 */
export const CLOSING_QUOTES = new Set(["”", '"', "」", "』"]);

export function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\u3000";
}

/** 中日韩字符（汉字、日文假名、韩文音节），按码点判断，emoji 等代理对不会误判。 */
export function isCjk(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  );
}

export function isAsciiLetter(ch: string): boolean {
  if (ch.length === 0) return false;
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function isAsciiDigit(ch: string): boolean {
  if (ch.length === 0) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

export function isWordChar(ch: string): boolean {
  return isAsciiLetter(ch) || isAsciiDigit(ch);
}

export function isContentChar(ch: string): boolean {
  return isCjk(ch) || isWordChar(ch);
}

export function isPunctuationChar(ch: string): boolean {
  return PUNCTUATION.has(ch);
}

export function countCjk(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (isCjk(ch)) count += 1;
  }
  return count;
}

export function countLatinWords(text: string): number {
  let count = 0;
  let inWord = false;
  for (const ch of text) {
    const wordChar = isWordChar(ch);
    if (wordChar && !inWord) count += 1;
    inWord = wordChar;
  }
  return count;
}

/** 从末尾向前跳过空白与收尾引号，返回最后一个“有意义字符”的下标。 */
export function lastSignificantIndex(text: string): number {
  let index = text.length - 1;
  while (index >= 0) {
    const ch = text[index];
    if (isWhitespace(ch) || CLOSING_QUOTES.has(ch)) {
      index -= 1;
      continue;
    }
    return index;
  }
  return -1;
}

export interface BacktickRun {
  readonly end: number;
  readonly length: number;
}

export function readBacktickRun(text: string, start: number): BacktickRun {
  let end = start + 1;
  while (end < text.length && text[end] === "`") end += 1;
  return { end, length: end - start };
}

/**
 * 按 CommonMark 行内代码契约推进围栏状态：N 个反引号开启的代码跨度只由
 * 恰好 N 个反引号的闭合游程结束；不同长度的游程属于代码内容，且可跨物理行。
 * 未闭合时保守保护到末尾，避免破坏用户正在输入的反引号片段。
 */
export function nextCodeFence(current: number, runLength: number): number {
  if (current === 0) return runLength;
  return runLength === current ? 0 : current;
}

/** 前面是否处于未闭合的行内代码（`code`）内。 */
function insideInlineCode(text: string, offset: number): boolean {
  let fences = 0;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "`") fences += 1;
  }
  return fences % 2 === 1;
}

/** 受保护片段在 text 中的半开区间 [start, end)。 */
interface ProtectedSpan {
  start: number;
  end: number;
}

function addSpan(spans: ProtectedSpan[], start: number, end: number): void {
  if (start < end) spans.push({ start, end });
}

function isCovered(spans: ReadonlyArray<ProtectedSpan>, index: number): boolean {
  return spans.some((span) => index >= span.start && index < span.end);
}

/** 保护成对反引号行内代码；未闭合时保守保护到文末。 */
function addInlineCodeSpans(text: string, spans: ProtectedSpan[]): void {
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    let fenceLength = 1;
    while (text[index + fenceLength] === "`") fenceLength += 1;
    const fence = "`".repeat(fenceLength);
    const close = text.indexOf(fence, index + fenceLength);
    if (close < 0) {
      addSpan(spans, index, text.length);
      break;
    }
    addSpan(spans, index, close + fenceLength);
    index = close + fenceLength;
  }
}

/** 保护 Markdown 链接/图片/引用式链接整体（含标签与目标），避免在语法内部插标点。 */
function addMarkdownLinkSpans(text: string, spans: ProtectedSpan[]): void {
  for (let index = 0; index + 1 < text.length; index += 1) {
    const isInline = text[index] === "]" && text[index + 1] === "(";
    const isReference = text[index] === "]" && text[index + 1] === "[";
    if (!isInline && !isReference) continue;

    let open = -1;
    for (let j = index - 1; j >= 0; j -= 1) {
      if (text[j] === "\n") break;
      if (text[j] === "[") {
        open = j;
        break;
      }
    }
    if (open < 0) continue;

    let end = text.length;
    if (isInline) {
      let depth = 1;
      let j = index + 2;
      while (j < text.length) {
        if (text[j] === "(") depth += 1;
        else if (text[j] === ")") {
          depth -= 1;
          if (depth === 0) {
            end = j + 1;
            break;
          }
        }
        j += 1;
      }
    } else {
      const close = text.indexOf("]", index + 2);
      if (close >= 0) end = close + 1;
    }
    const start = open > 0 && text[open - 1] === "!" ? open - 1 : open;
    addSpan(spans, start, end);
  }
}

/** 保护带 scheme 的 URL 本体（含 query 里的逗号等），遇到空白/非 ASCII 即停。 */
function addUrlSpans(text: string, spans: ProtectedSpan[]): void {
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf("://", from);
    if (index < 0) break;
    let start = index - 1;
    while (start >= 0) {
      const ch = text[start];
      const schemeChar = isWordChar(ch) || ch === "+" || ch === "." || ch === "-";
      if (!schemeChar) break;
      start -= 1;
    }
    start += 1;
    let end = index + 3;
    while (end < text.length) {
      const ch = text[end];
      const code = ch.charCodeAt(0);
      if (ch.length !== 1 || code <= 32 || code > 126) break;
      if (ch === "<" || ch === ">" || ch === '"' || ch === "`") break;
      end += 1;
    }
    if (start < index) addSpan(spans, start, end);
    from = end;
  }
}

/** 数字/版本/时间/日期/小数/路径/邮箱等的技术字符集合（不含逗号/分号/感叹号等句读）。 */
const TECHNICAL_RUN_EXTRA = "._-+:/\\@#%=&~?";

function isTechnicalRunChar(ch: string): boolean {
  return ch.length === 1 && (isWordChar(ch) || TECHNICAL_RUN_EXTRA.includes(ch));
}

function isProtectedRunToken(token: string): boolean {
  if (!token) return false;
  if (isLinkLikeToken(token)) return true;
  if (token.includes("#") && token.length > 1) return true;
  if (token.startsWith(".") && token.length > 1 && isWordChar(token[1])) return true;
  if (hasNumericPunctuationToken(token)) return true;
  return hasLetterDotToken(token);
}

/**
 * 扫描技术串本体（URL/路径/邮箱/版本/时间/日期/小数/文件名/标签等）。
 * 只按 ASCII 技术字符切段，不把相邻的汉字一并吞进受保护区间。
 */
function addTechnicalRunSpans(text: string, spans: ProtectedSpan[]): void {
  let index = 0;
  while (index < text.length) {
    if (!isTechnicalRunChar(text[index])) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < text.length && isTechnicalRunChar(text[end])) end += 1;
    if (isProtectedRunToken(text.slice(index, end))) addSpan(spans, index, end);
    index = end;
  }
}

const PAIRED_MARKDOWN_MARKERS = ["**", "~~", "__", "*", "_"];

/** 保护成对的 Markdown 加粗/删除线/斜体/下划线标记整体；跳过已在技术串或代码内的标记。 */
function addPairedMarkerSpans(text: string, spans: ProtectedSpan[]): void {
  for (const marker of PAIRED_MARKDOWN_MARKERS) {
    let from = 0;
    while (from < text.length) {
      const open = text.indexOf(marker, from);
      if (open < 0) break;
      if (isCovered(spans, open) || (open > 0 && isWordChar(text[open - 1]))) {
        from = open + 1;
        continue;
      }
      const close = text.indexOf(marker, open + marker.length);
      if (close < 0) break;
      if (close === open + marker.length || isCovered(spans, close)) {
        from = open + 1;
        continue;
      }
      if (close + marker.length < text.length && isWordChar(text[close + marker.length])) {
        from = close + marker.length;
        continue;
      }
      addSpan(spans, open, close + marker.length);
      from = close + marker.length;
    }
  }
}

function collectProtectedSpans(text: string): ProtectedSpan[] {
  const spans: ProtectedSpan[] = [];
  addInlineCodeSpans(text, spans);
  addMarkdownLinkSpans(text, spans);
  addUrlSpans(text, spans);
  addTechnicalRunSpans(text, spans);
  addPairedMarkerSpans(text, spans);
  return spans;
}

/** 词内是否含“数字旁的点/冒号/逗号/斜杠/连字符”（小数、版本、时间、日期、路径）。 */
function hasNumericPunctuationToken(token: string): boolean {
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch !== "." && ch !== ":" && ch !== "," && ch !== "/" && ch !== "-") continue;
    if (isAsciiDigit(token[i - 1] ?? "") || isAsciiDigit(token[i + 1] ?? "")) return true;
  }
  return false;
}

/** 词内是否含“字母.字母”（文件名、域名、缩写）。 */
function hasLetterDotToken(token: string): boolean {
  for (let i = 0; i < token.length; i += 1) {
    if (token[i] !== ".") continue;
    if (isAsciiLetter(token[i - 1] ?? "") && isAsciiLetter(token[i + 1] ?? "")) return true;
  }
  return false;
}

/** 链接类片段标记：URL scheme、路径、邮箱、Markdown 链接。 */
const LINK_MARKERS = ["://", "@", "/", "\\", "]("];

function isLinkLikeToken(token: string): boolean {
  return LINK_MARKERS.some((marker) => token.includes(marker));
}

/** 取 `offset` 所在的空白分隔 token。 */
function tokenAround(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && !isWhitespace(text[start - 1])) start -= 1;
  let end = offset;
  while (end < text.length && !isWhitespace(text[end])) end += 1;
  return text.slice(start, end);
}

/** `offset` 是否位于 URL/路径/邮箱/Markdown 链接等链接类片段内。 */
export function isLinkLikePosition(text: string, offset: number): boolean {
  if (offset < 0 || offset >= text.length) return false;
  return isLinkLikeToken(tokenAround(text, offset));
}

/**
 * 整个 token 是否属于受保护片段：URL、邮箱、路径、Markdown 链接/标签、行内代码、
 * 数字/版本/时间、文件名等。
 */
function isProtectedToken(token: string): boolean {
  if (!token) return false;
  if (isLinkLikeToken(token)) return true;
  // 点号开头的隐藏文件/相对路径（.gitignore、.env）同样不当作句号。
  if (token.startsWith(".") && token.length > 1 && isWordChar(token[1])) return true;
  if (token.includes("![") || token.includes("#") || token.includes("`")) return true;
  if (hasNumericPunctuationToken(token)) return true;
  return hasLetterDotToken(token);
}

/**
 * 字符位置 `offset` 是否落在受保护片段（URL、邮箱、路径、Markdown 链接/标签/强调、
 * 行内代码、数字时间、版本、小数、文件名）内。
 */
export function isProtectedPosition(text: string, offset: number): boolean {
  if (offset < 0 || offset >= text.length) return false;
  return isCovered(collectProtectedSpans(text), offset);
}

/**
 * 在 `text[index - 1]` 与 `text[index]` 之间插入停顿标点时，是否落在受保护片段内部。
 * 只看区间严格内部：技术串/加粗/链接/代码结束后的边界（如“3:30|我们”）允许断句。
 */
export function isProtectedBoundary(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  return collectProtectedSpans(text).some((span) => index > span.start && index < span.end);
}

/**
 * 片段是否以封闭的受保护内容（版本号、URL、邮箱、Markdown 链接、行内代码、文件名）收尾。
 * 这类整体内容不追加句末标点；若受保护片段后面还有中文（如“访问URL然后回来”）则照常判断。
 */
export function endsWithProtectedClosure(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  // Markdown 链接/图片：以 `](...)` 收尾；行内代码：以配对的收尾反引号结束。
  if (trimmed.endsWith(")") && trimmed.includes("](")) return true;
  if (trimmed.endsWith("`") && insideInlineCode(trimmed, trimmed.length)) return true;

  const lastToken = tokenAround(trimmed, trimmed.length - 1);
  const lastChar = lastToken[lastToken.length - 1] ?? "";
  // 最后一个空白词以中文/标点结尾时，不把它前面的受保护片段当整体（如“...了”）。
  if (!lastChar || isCjk(lastChar) || isPunctuationChar(lastChar)) return false;
  return isProtectedToken(lastToken);
}
