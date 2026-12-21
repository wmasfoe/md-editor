/**
 * @file format-dictation.ts
 * @description macOS 听写纯文本后处理的公开入口：只给本次转写补必要的中英空格、标点与断句，
 * 不改写词句、不删口头词、不执行口述命令，也不触碰选区外的 `before` / `after` 原文。
 * 规则拆分见 `technical-text.ts`（受保护技术文本/字符分类）与 `sentence-punctuation.ts`
 * （标点风格、问句、停顿与完整度推断）；本文件负责空格规整、边界拼接与主流程。
 *
 * 约定：
 * 1. 返回值是“要插入选区的片段”，可带首尾各一个拼接空格，由 `before` / `after` 边界决定。
 * 2. `pauses[].offset` 按 `text` 的 UTF-16 下标解释（停顿后首个字，非输出）；格式化为插入式
 *    处理，不重排原字符；空白、标点、词内、URL/版本/日期等处的停顿忽略。
 * 3. 推断保持克制：`code` 只裁剪空白；`heading` / `inline` 不补句末标点也不按停顿补标点；
 *    只有 `prose` 按停顿与句法补标点；短词不硬塞句号。
 */

import {
  CLOSING_QUOTES,
  JOIN_PUNCTUATION,
  TERMINAL_PUNCTUATION,
  endsWithProtectedClosure,
  isAsciiDigit,
  isAsciiLetter,
  isCjk,
  isLinkLikePosition,
  isProtectedPosition,
  isPunctuationChar,
  isWhitespace,
  isWordChar,
  lastSignificantIndex,
} from "./technical-text";
import {
  applyPausePunctuation,
  convertPunctuation,
  isCompleteSentence,
  looksLikeQuestion,
  resolveStyle,
} from "./sentence-punctuation";

export type DictationContext = "prose" | "heading" | "code" | "inline";

export interface DictationPause {
  /** 停顿后首个字在 `text` 中的 UTF-16 起始下标。 */
  offset: number;
  /** 相邻语音片段的停顿毫秒数。 */
  ms: number;
}

export interface FormatDictationInput {
  text: string;
  locale: string;
  before: string;
  after: string;
  context: DictationContext;
  pauses?: ReadonlyArray<DictationPause>;
}

/** ASCII 标点后接英文/数字时需要补空格，避免粘连（如 `Hello.` + `World`）。 */
const ASCII_JOIN_PUNCTUATION = new Set([".", ",", "!", "?", ";", ":", ")", "]", "}"]);

/** 中文标点（含全角句读与括号/引号）两侧不需要 ASCII 空格。 */
const CJK_SPACING_PUNCTUATION = new Set("，。！？；：、…（）《》「」『』");

interface BacktickRun {
  readonly end: number;
  readonly length: number;
}

function readBacktickRun(text: string, start: number): BacktickRun {
  let end = start + 1;
  while (end < text.length && text[end] === "`") end += 1;
  return { end, length: end - start };
}

/**
 * 按 CommonMark 行内代码契约推进围栏状态：N 个反引号开启的代码跨度只由
 * 恰好 N 个反引号的闭合游程结束；不同长度的游程属于代码内容，且可跨物理行。
 * 未闭合时保守保护到末尾，避免破坏用户正在输入的反引号片段。
 */
function nextCodeFence(current: number, runLength: number): number {
  if (current === 0) return runLength;
  return runLength === current ? 0 : current;
}

/**
 * 中英混排空格：在“中日韩字符 ↔ ASCII 字母”直接相邻处补一个空格；
 * 数字默认保持原样（“下午3点”），但 URL/路径/邮箱等链接类片段与中文相邻时也补空格，
 * 防止自动链接吞字。行内代码内的空格不动。
 */
function normalizeCjkLatinSpacing(text: string): string {
  let out = "";
  let prev = "";
  let codeFence = 0;
  let index = 0;
  while (index < text.length) {
    const ch = String.fromCodePoint(text.codePointAt(index) ?? 0);
    if (ch === "`") {
      const run = readBacktickRun(text, index);
      codeFence = nextCodeFence(codeFence, run.length);
      out += text.slice(index, run.end);
      prev = "`";
      index = run.end;
      continue;
    }
    if (codeFence === 0 && prev) {
      const cjkToLetter = isCjk(prev) && isAsciiLetter(ch);
      const letterToCjk = isAsciiLetter(prev) && isCjk(ch);
      const cjkToLinkDigit = isCjk(prev) && isAsciiDigit(ch) && isLinkLikePosition(text, index);
      const linkDigitToCjk =
        isAsciiDigit(prev) && isCjk(ch) && isLinkLikePosition(text, index - prev.length);
      if (cjkToLetter || letterToCjk || cjkToLinkDigit || linkDigitToCjk) out += " ";
    }
    out += ch;
    prev = ch;
    index += ch.length;
  }
  return out;
}

/** 正文清理汉字间 ASR 空格（“你 好”→“你好”）；不动行内代码、Markdown 标记、中英空格与行尾双空格。 */
function normalizeCjkIntraSpaces(text: string): string {
  let out = "";
  let codeFence = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "`") {
      const run = readBacktickRun(text, i);
      codeFence = nextCodeFence(codeFence, run.length);
      out += text.slice(i, run.end);
      i = run.end - 1;
      continue;
    }
    if (codeFence === 0 && ch === " ") {
      const prev = out[out.length - 1] ?? "";
      let nextIndex = i + 1;
      while (nextIndex < text.length && text[nextIndex] === " ") nextIndex += 1;
      if (isCjk(prev) && isCjk(text[nextIndex] ?? "")) {
        i = nextIndex - 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * 清理中文标点旁多余的 ASCII 空格（如短停顿后产生的“你好， world”→“你好，world”）；
 * 中英文词之间原有的必要空格不受影响。行内代码内的空格保持原样，标点后的
 * Markdown 硬换行双空格也不得被当作多余空格清理。
 */
function normalizeSpacesAroundCjkPunctuation(text: string): string {
  let out = "";
  let codeFence = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "`") {
      const run = readBacktickRun(text, i);
      codeFence = nextCodeFence(codeFence, run.length);
      out += text.slice(i, run.end);
      i = run.end - 1;
      continue;
    }
    if (ch === " ") {
      let runEnd = i + 1;
      while (runEnd < text.length && text[runEnd] === " ") runEnd += 1;
      const next = text[runEnd] ?? "";
      const isHardBreak = runEnd - i >= 2 && (next === "\n" || next === "\r");
      const prev = out[out.length - 1] ?? "";
      if (
        codeFence === 0 &&
        !isHardBreak &&
        (CJK_SPACING_PUNCTUATION.has(prev) || CJK_SPACING_PUNCTUATION.has(next))
      ) {
        i = runEnd - 1;
        continue;
      }
      out += text.slice(i, runEnd);
      i = runEnd - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * 边界去重只处理“同一句读符号”的重复，不碰引号/括弧/书名号/反引号与 Markdown 结构。
 * 半角→全角仅用于宽度归一比较；“.” 不映射为 “。”，避免误删独立的文件/数字字号开头。
 */
const DUPLICATE_PUNCTUATION_KEY: Record<string, string> = {
  ",": "，",
  ";": "；",
  ":": "：",
  "!": "！",
  "?": "？",
};

function isDuplicateBoundaryPunctuation(left: string, right: string): boolean {
  if (!JOIN_PUNCTUATION.has(left) || !JOIN_PUNCTUATION.has(right)) return false;
  return (DUPLICATE_PUNCTUATION_KEY[left] ?? left) === (DUPLICATE_PUNCTUATION_KEY[right] ?? right);
}

/**
 * 标点与相邻原文重复时只调整插入片段，并且只看片段最外侧的字面字符：
 * - `before` 末尾与片段开头是同一个句读符号 → 去掉片段开头的重复符号；
 * - `after` 开头与片段末尾是同一个句读符号 → 去掉片段末尾的重复符号。
 * 引号/括号/书名号/反引号以及引号内的 ? ! 不算重复标点，一律保留。
 */
function stripBoundaryDuplicates(core: string, before: string, after: string): string {
  let result = core;
  const prev = before.trimEnd().slice(-1);
  const next = after.trimStart()[0] ?? "";

  if (
    prev &&
    result &&
    isDuplicateBoundaryPunctuation(prev, result[0]) &&
    !isProtectedPosition(result, 0)
  ) {
    result = result.slice(1).trimStart();
  }
  if (!result) return result;

  const lastIndex = result.length - 1;
  const last = result.slice(-1);
  const trailingProtected = result.endsWith("..") || isProtectedPosition(result, lastIndex);
  if (next && last && !trailingProtected && isDuplicateBoundaryPunctuation(next, last)) {
    result = result.slice(0, -1).trimEnd();
  }
  return result;
}

/**
 * 句中插入：模型自带的句末标点（“北京。”插到“我在|工作。”之间）会让句子断开，
 * 只去掉本片段字面末尾的句末标点；若末尾是引号/括号等闭合符，不删除其内部标点。
 */
function stripTrailingTerminalForContinuation(core: string, after: string): string {
  const next = after.trimStart()[0] ?? "";
  if (!next || isPunctuationChar(next)) return core;
  const last = core.slice(-1);
  if (!TERMINAL_PUNCTUATION.has(last)) return core;
  return core.slice(0, -1).trimEnd();
}

/** 标题里的模型句点可以去掉；问号、感叹号以及缩写（e.g.）/版本号里的句点保留。 */
function stripHeadingTrailingPeriod(core: string): string {
  const lastIndex = lastSignificantIndex(core);
  if (lastIndex < 0) return core;
  const ch = core[lastIndex];
  if (ch !== "." && ch !== "。") return core;
  const head = core.slice(0, lastIndex);
  if (!head || endsWithProtectedClosure(head)) return core;
  return core.slice(0, lastIndex) + core.slice(lastIndex + 1);
}

/**
 * `after` 是否还有待续写的内容：空白与开头的收尾引号/括号不算。
 * 用于区分“句子已结束（后面只剩闭引号）”与“句中还在继续”。
 */
function hasFollowingContent(after: string): boolean {
  let rest = after.trimStart();
  while (rest.length > 0 && CLOSING_QUOTES.has(rest[0])) rest = rest.slice(1).trimStart();
  return rest.length > 0;
}

/** 句末标点：仅 prose、后面没有同行正文（剩余闭引号不算）、且片段无标点时补。 */
function applyEndPunctuation(
  core: string,
  params: { after: string; style: ReturnType<typeof resolveStyle>; context: DictationContext },
): string {
  const { after, style, context } = params;
  if (context !== "prose") return core;
  if (hasFollowingContent(after)) return core;

  const lastIndex = lastSignificantIndex(core);
  if (lastIndex < 0) return core;
  const significant = core[lastIndex];
  const trailingPercent = significant === "%" || significant === "％";
  if (isPunctuationChar(significant) && !trailingPercent) return core;
  // 独立版本号、URL、邮箱、日期、路径、封闭代码/链接等整体内容不追加句末标点。
  if (endsWithProtectedClosure(core)) return core;

  let mark = "";
  if (looksLikeQuestion(core)) {
    mark = style === "cjk" ? "？" : "?";
  } else if (isCompleteSentence(core, style)) {
    mark = style === "cjk" ? "。" : ".";
  }
  if (!mark) return core;

  // 末尾若是收尾引号（“他说“走吧””），标点插在引号内。
  return `${core.slice(0, lastIndex + 1)}${mark}${core.slice(lastIndex + 1)}`;
}

/** 结合 `before` / `after` 的边界字符决定首尾是否需要拼接空格。 */
function withBoundarySpaces(core: string, before: string, after: string): string {
  const first = core[0] ?? "";
  const last = core[core.length - 1] ?? "";
  const prev = before.slice(-1);
  const next = after[0] ?? "";

  let leading = false;
  if (before.length > 0 && !isWhitespace(prev) && !isPunctuationChar(first)) {
    if (isCjk(prev) && isAsciiLetter(first)) leading = true;
    else if (isWordChar(prev) && isCjk(first)) leading = true;
    else if (isWordChar(prev) && isWordChar(first)) leading = true;
    else if (ASCII_JOIN_PUNCTUATION.has(prev) && isWordChar(first)) leading = true;
  }

  let trailing = false;
  if (after.length > 0 && !isWhitespace(next)) {
    if (isWordChar(last) && isWordChar(next)) trailing = true;
    else if (isCjk(last) && isAsciiLetter(next)) trailing = true;
    else if (isAsciiLetter(last) && isCjk(next)) trailing = true;
    else if (ASCII_JOIN_PUNCTUATION.has(last) && isWordChar(next)) trailing = true;
  }

  return `${leading ? " " : ""}${core}${trailing ? " " : ""}`;
}

/**
 * 格式化一段最终转写。
 *
 * @returns 应插入选区的片段；空白/无语音时返回空字符串。可能带首尾各一个拼接空格。
 */
export function formatDictation(input: FormatDictationInput): string {
  const rawText = typeof input?.text === "string" ? input.text : "";
  const trimmed = rawText.trim();
  // 无语音/空白不写入。
  if (trimmed.length === 0) return "";

  const context: DictationContext = input.context ?? "prose";
  // 代码上下文只裁剪首尾空白：不推断标点、不转换标点、不改空格。
  if (context === "code") return trimmed;

  const locale = typeof input.locale === "string" ? input.locale : "";
  const before = typeof input.before === "string" ? input.before : "";
  const after = typeof input.after === "string" ? input.after : "";

  const style = resolveStyle(locale, trimmed);
  const offsetShift = rawText.length - rawText.trimStart().length;

  let core = convertPunctuation(trimmed, style);
  if (context === "prose") {
    core = applyPausePunctuation(core, input.pauses, style, offsetShift);
    core = normalizeCjkIntraSpaces(core);
  }
  core = normalizeSpacesAroundCjkPunctuation(normalizeCjkLatinSpacing(core)).trim();
  if (core.length === 0) return "";

  core = stripBoundaryDuplicates(core, before, after);
  if (core.length === 0) return "";
  core = stripTrailingTerminalForContinuation(core, after);
  if (core.length === 0) return "";
  if (context === "heading") {
    core = stripHeadingTrailingPeriod(core);
  }

  core = applyEndPunctuation(core, { after, style, context });
  return withBoundarySpaces(core, before, after);
}
