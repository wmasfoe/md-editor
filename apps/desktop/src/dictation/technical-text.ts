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

/** 前面是否处于未闭合的行内代码（`code`）内。 */
function insideInlineCode(text: string, offset: number): boolean {
  let fences = 0;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === "`") fences += 1;
  }
  return fences % 2 === 1;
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
 * 停顿位置是否落在受保护片段（URL、邮箱、路径、Markdown 链接/标签、行内代码、数字时间、
 * 文件名）内。
 */
export function isProtectedPosition(text: string, offset: number): boolean {
  return insideInlineCode(text, offset) || isProtectedToken(tokenAround(text, offset));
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
