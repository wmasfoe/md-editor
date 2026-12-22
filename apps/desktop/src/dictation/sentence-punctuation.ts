/**
 * @file sentence-punctuation.ts
 * @description 听写的句读推断：标点风格（全角/半角）、问句识别、句末完整度判断、
 * 长/短停顿到逗号/句号的映射，以及中文半角标点向全角的安全转换。
 * 规则集中在文件顶部的小表中，按“语境/语气/停顿”表驱动，不使用复杂正则或分词器。
 */

import {
  countCjk,
  countLatinWords,
  isAsciiDigit,
  isAsciiLetter,
  isCjk,
  isContentChar,
  isProtectedBoundary,
  isPunctuationChar,
  isWhitespace,
  isWordChar,
  lastSignificantIndex,
  CLOSING_QUOTES,
  nextCodeFence,
} from "./technical-text";

/** 视为可靠的停顿下限：低于该值的停顿不作为标点依据（与原生约定一致）。 */
const COMMA_PAUSE_MS = 350;
/** 中文里达到该时长、且两侧内容足够完整时才升级为句号/问号。 */
const SENTENCE_PAUSE_MS = 800;
/** 短于该长度的中文片段不补句号（如“北京”“谢谢”）。 */
const MIN_CJK_SENTENCE_CHARS = 5;
/** 句尾是数值时，4 个汉字加数字已可视为完整陈述（“增长率是 3.14%”）。 */
const MIN_CJK_WITH_VALUE_CHARS = 4;
/** 少于该词数的英文片段不补句号（如“Thank you”）。 */
const MIN_LATIN_SENTENCE_WORDS = 3;

export type PunctuationStyle = "cjk" | "latin";

/** 使用全角标点的中文/日文 locale 主语言标签。 */
const CJK_STYLE_LOCALES = new Set(["zh", "ja"]);

/** 中文句末半角点号可转全角时，后面允许出现的收尾/空白字符（不含路径 / 与省略号等）。 */
const SENTENCE_DOT_FOLLOWERS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  "\u3000",
  "”",
  '"',
  "’",
  "'",
  "」",
  "』",
  "）",
  ")",
  "】",
  "]",
  "}",
  ">",
  "》",
]);

/** 中文数字字符（用于“三点”“五折”“半小时”等中文数量/时间写法）。 */
const CJK_NUMERAL_CHARS = new Set("零一二三四五六七八九十百千万亿两半");

/** 数字后紧邻这些量词/单位时视为数字+单位/复合时间结构内部，不在中间插标点。 */
const CJK_NUMERIC_UNIT_CHARS = new Set(
  "个元块角分秒天年月日岁次米克斤升吨寸尺厘毫公千小万亿时点时刻折层辆章节期号名人位台件本张条只瓶杯页行级度倍周种份家项套座间根支把",
);

/** 单位/时间后续字：分钟、小时、小时、个小时、公里、厘米、毫升、刻钟等。 */
const NUMERIC_UNIT_COMPOUND_NEXT: Record<string, string> = {
  点: "半钟整",
  时: "半钟整刻",
  分: "钟",
  秒: "钟",
  刻: "钟",
  小: "时",
  个: "人月小",
  公: "里斤",
  厘: "米",
  毫: "米升",
  千: "米克",
};

/** 数量/时间短语内部默认不放行；只有明确独立子句且明显停顿（≥900ms）才例外。 */
const INDEPENDENT_CLAUSE_PAUSE_MS = 900;

/** 数数前文（“我数到10”）+“天+状态谓语”且长停顿时可放行为独立子句。 */
const COUNTING_CUES = ["数到", "数了", "数完", "数数", "数着", "点数", "清点", "查数"];
const DAY_STATE_PREFIXES = [
  "就",
  "快",
  "已经",
  "已",
  "渐渐",
  "终于",
  "都",
  "也",
  "又",
  "要",
  "该",
  "马上",
  "突然",
  "一下",
];
const DAY_STATE_CHARS = new Set("黑亮冷热晚暗晴阴雨雪风暖凉干湿雾霜露");

/** 前文以这些悬空字收尾时不算已经结束，不放行“时间+见”独立子句。 */
const DANGLING_LAST_CHARS = new Set(
  "共约近超过第的地得和与及或把被将向从对为于在是到至了着给让使跟比像如若",
);

function isNumericChar(ch: string): boolean {
  return isAsciiDigit(ch) || CJK_NUMERAL_CHARS.has(ch);
}

/**
 * Whether the character before `prev` (at insertion `index`) is grounded in a
 * numeral/quantity prefix. Allows one space and a short unit chain such as
 * “半个小时” so compound time words are not mistaken for ordinary word ends.
 */
function hasNumericPrefix(text: string, index: number): boolean {
  let cursor = index - 2;
  if (cursor >= 0 && text[cursor] === " ") cursor -= 1;
  for (let hops = 0; hops < 3 && cursor >= 0; hops += 1) {
    const ch = text[cursor] ?? "";
    if (isNumericChar(ch)) return true;
    if (!CJK_NUMERIC_UNIT_CHARS.has(ch)) return false;
    cursor -= 1;
    if (cursor >= 0 && text[cursor] === " ") cursor -= 1;
  }
  return false;
}

/** 数字/时间表达式内部边界：数字↔数字、数字↔单位、时间单位→分钟/数字、量词复合后缀。 */
function isInsideNumericExpression(
  text: string,
  index: number,
  prev: string,
  next: string,
): boolean {
  if (isNumericChar(prev) && (isNumericChar(next) || CJK_NUMERIC_UNIT_CHARS.has(next))) {
    return true;
  }
  const compounds = NUMERIC_UNIT_COMPOUND_NEXT[prev];
  if (compounds && compounds.includes(next) && hasNumericPrefix(text, index)) {
    return true;
  }
  if ((prev === "点" || prev === "时") && hasNumericPrefix(text, index)) {
    return isNumericChar(next) || CJK_NUMERIC_UNIT_CHARS.has(next) || next === "整";
  }
  return false;
}

/** 解析起点处的时间表达式（3:30、3点、3点半、3时30分、三点等），返回结束下标；不成形返回 -1。 */
function timeExpressionEnd(text: string, start: number): number {
  let index = start;
  const first = text[index] ?? "";
  if (isAsciiDigit(first)) {
    while (isAsciiDigit(text[index] ?? "")) index += 1;
    if (text[index] === ":") {
      const minuteStart = index + 1;
      let minuteEnd = minuteStart;
      while (isAsciiDigit(text[minuteEnd] ?? "")) minuteEnd += 1;
      return minuteEnd > minuteStart ? minuteEnd : -1;
    }
  } else if (CJK_NUMERAL_CHARS.has(first)) {
    while (CJK_NUMERAL_CHARS.has(text[index] ?? "")) index += 1;
  } else {
    return -1;
  }

  const unit = text[index] ?? "";
  if (unit !== "点" && unit !== "时") return -1;
  index += 1;
  if (text[index] === "半") {
    index += 1;
  } else if (
    (text[index] === "一" || text[index] === "三" || text[index] === "两") &&
    text[index + 1] === "刻"
  ) {
    index += 2;
  } else if (isAsciiDigit(text[index] ?? "")) {
    while (isAsciiDigit(text[index] ?? "")) index += 1;
    if (text[index] === "分") index += 1;
  } else if (CJK_NUMERAL_CHARS.has(text[index] ?? "")) {
    while (CJK_NUMERAL_CHARS.has(text[index] ?? "")) index += 1;
    if (text[index] === "分") index += 1;
  }
  if (text[index] === "整" || text[index] === "钟") index += 1;
  return index;
}

/** 前文已结束（非空且不以悬空连接/量词字收尾）。 */
function looksLikeFinishedClause(left: string): boolean {
  const trimmed = left.trimEnd();
  if (!trimmed) return false;
  return !DANGLING_LAST_CHARS.has(trimmed.slice(-1));
}

/** 明确独立子句“时间+见/再见”，且明显停顿 ≥900ms 时可放开数量边界。 */
function allowsTimeSeeClauseBreak(
  text: string,
  index: number,
  nextStart: number,
  ms: number,
): boolean {
  if (ms < INDEPENDENT_CLAUSE_PAUSE_MS) return false;
  if (!looksLikeFinishedClause(text.slice(0, index))) return false;
  const end = timeExpressionEnd(text, nextStart);
  if (end < 0) return false;
  const rest = text.slice(end);
  return rest.startsWith("见") || rest.startsWith("再见");
}

/** 数数前文 + “天+状态谓语”，明显停顿 ≥900ms 时可放开“10|天”数量边界。 */
function allowsCountedDayClauseBreak(text: string, index: number, ms: number): boolean {
  if (ms < INDEPENDENT_CLAUSE_PAUSE_MS) return false;
  const left = text.slice(0, index).trimEnd();
  if (!COUNTING_CUES.some((cue) => left.includes(cue))) return false;
  const right = text.slice(index).trimStart();
  if (!right.startsWith("天")) return false;
  const predicate = right.slice(1);
  if (!predicate) return false;
  if (DAY_STATE_PREFIXES.some((prefix) => predicate.startsWith(prefix))) return true;
  return predicate.includes("了") || DAY_STATE_CHARS.has(predicate[0] ?? "");
}

/** 停顿是否落在数量/时间短语内部或紧邻其前，且没有满足独立子句例外。 */
function isBlockedQuantityBoundary(
  text: string,
  index: number,
  prev: string,
  nextContent: string,
  nextContentIndex: number,
  ms: number,
): boolean {
  if (isInsideNumericExpression(text, index, prev, nextContent)) {
    if (nextContent === "天" && allowsCountedDayClauseBreak(text, index, ms)) return false;
    return true;
  }
  if (isNumericChar(nextContent)) {
    if (allowsTimeSeeClauseBreak(text, index, nextContentIndex, ms)) return false;
    return true;
  }
  return false;
}

/** 半角 → 全角映射（仅中文/日文风格下、且紧邻中日韩字符时转换）。 */
const HALF_TO_FULL: Record<string, string> = {
  ",": "，",
  ";": "；",
  ":": "：",
  "!": "！",
  "?": "？",
};

/** 中文/日文句末疑问语气词。 */
const CJK_QUESTION_PARTICLES = "吗 呢 嘛 么 否 か の かな".split(" ");

/** 句首疑问结构（A 不 A / 是否 / 请问等）；疑问词另由 `CJK_INTERROGATIVES` 处理。 */
const CJK_QUESTION_PREFIXES =
  "是否 是不是 能不能 可不可以 有没有 对不对 好不好 要不要 请问 难道".split(" ");

/** 选择问句标记“还是”：左侧需有 ≥3 个汉字，右侧不能是副词式续接（避开“我还是…吧”）。 */
const CJK_CHOICE_MARKER = "还是";
const CJK_CHOICE_MIN_LEFT_CHARS = 3;
/** “还是”右侧是这些虚词/助词时仍按副词“还是”理解。 */
const CJK_CHOICE_CONTINUATION_PREFIXES = "了 的 在 会 不 没 要 得 有 是 能 想 就 也".split(" ");

/** 句尾可识别的中文疑问词：用于“会议改到哪一天”这类最后分句确实在提问的句子。 */
const CJK_INTERROGATIVES = [
  "什么时候 什么 哪一天 哪天 哪里 哪儿 哪个 哪些 哪 谁",
  "怎么 怎样 为什么 如何 多少 几点 几时 多久 何时",
]
  .join(" ")
  .split(" ");

/** 只能引导间接疑问的动词/引导词：出现在疑问词前时不算问句（“我知道你在哪里”）。 */
const CJK_INDIRECT_GOVERNORS = "知道 明白 记得 忘了 不确定 不清楚 懂得 告诉 取决于".split(" ");

/** 疑问词前紧邻这些字时多为虚指（“吃点什么东西”“没什么意见”），不作问句。 */
const CJK_INTERROGATIVE_BEFORE_GUARDS = ["点", "些", "没"];
/** 疑问词后紧邻这些词时多为任指（“哪里都不去”“多少有点”），不作问句。 */
const CJK_INTERROGATIVE_AFTER_GUARDS = ["都", "也", "有点"];

/** 分句用的句末分隔符；`CLAUSE_SEPARATORS` 在其基础上再加逗号/分号/冒号/换行。 */
const TERMINAL_SEPARATORS = "。！？!?.…";
/** 分词用小句分隔符：只看最后一个分句是否在提问。 */
const CLAUSE_SEPARATORS = new Set([...TERMINAL_SEPARATORS, ..."，,、；;：:\n"]);

/** 英文句首疑问词。 */
const LATIN_QUESTION_WORDS = new Set("what why how when where who which whose whom".split(" "));

/** 英文助动词 + 主语开头（整词前缀匹配），命中视为问句。 */
const LATIN_AUX_SUBJECT_PREFIXES = [
  "is it|is this|is that|is he|is she|is there|are you|are we|are they|are these|are those|",
  "am i|was it|was he|was she|were you|were they|do you|do we|do they|do i|does it|does he|",
  "does she|did you|did they|did he|did she|did i|can you|can we|can i|can he|can she|",
  "can they|could you|could we|could he|could they|would you|would he|will you|will they|",
  "should we|should i|should they|have you|has it|has he|has she|may i|shall we|might it",
]
  .join("")
  .split("|");

/** 长停顿后若紧接这些虚词/连词，仍按逗号处理，不切成两句。 */
const CONTINUATION_PREFIXES = [
  "的 了 着 过 吗 呢 吧 和 跟 与 或 而 但",
  "然后 所以 因为 如果 虽然 不过 还是 也是",
]
  .join(" ")
  .split(" ");

type PauseSpan = { offset: number; ms: number };

/**
 * 标点风格由 locale 与文本内容共同决定：中文/日文 locale 且文本确实含中日韩字符时用全角，
 * 否则（包括中文 locale 下纯英文句子、英文 locale 下的英文句子）用半角。
 */
export function resolveStyle(locale: string, text: string): PunctuationStyle {
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  if (!CJK_STYLE_LOCALES.has(primary)) return "latin";
  return countCjk(text) > 0 ? "cjk" : "latin";
}

/** 全角/半角转换只发生在紧邻中日韩字符的位置，不动 URL、邮箱、小数、版本、时间等。 */
export function convertPunctuation(text: string, style: PunctuationStyle): string {
  if (style !== "cjk") return text;
  const chars = Array.from(text);
  const out = chars.slice();
  let codeFence = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === "`") {
      let runEnd = i + 1;
      while (runEnd < chars.length && chars[runEnd] === "`") runEnd += 1;
      codeFence = nextCodeFence(codeFence, runEnd - i);
      i = runEnd - 1;
      continue;
    }
    if (codeFence !== 0) continue;
    const prev = chars[i - 1] ?? "";
    const next = chars[i + 1] ?? "";

    const full = HALF_TO_FULL[ch];
    if (full) {
      if (isCjk(prev) || isCjk(next)) out[i] = full;
      continue;
    }

    // 句末半角句点：仅当紧跟在中文后、且后面是结尾/空白/收尾引号或括号时转为“。”
    // （./、../ 相对路径、版本/小数/省略号、文件名与 URL 点号保持原样）。
    if (ch === "." && isCjk(prev)) {
      const atEnd = next === "" || SENTENCE_DOT_FOLLOWERS.has(next);
      if (atEnd) out[i] = "。";
    }
  }
  // 仅替换 BMP 内的半角/全角标点，UTF-16 长度不变，停顿 offset 仍然有效。
  return out.join("");
}

/** 过滤非法/越界停顿：只保留有限、正时长、两端都有字符的 offset，按位置排序并去重。 */
function normalizePauses(
  pauses: ReadonlyArray<PauseSpan> | undefined,
  length: number,
  offsetShift: number,
): PauseSpan[] {
  if (!pauses || typeof pauses !== "object" || pauses.length === 0) return [];
  const candidates: PauseSpan[] = [];
  for (const pause of pauses) {
    if (!pause || typeof pause !== "object") continue;
    const rawOffset: unknown = pause.offset;
    const rawMs: unknown = pause.ms;
    if (typeof rawOffset !== "number" || typeof rawMs !== "number") continue;
    if (!Number.isFinite(rawOffset) || !Number.isFinite(rawMs)) continue;
    if (rawMs < COMMA_PAUSE_MS) continue;

    const offset = Math.trunc(rawOffset) - offsetShift;
    if (offset <= 0 || offset >= length) continue;
    candidates.push({ offset, ms: rawMs });
  }
  // 先按位置升序，同一位置按时长降序，随后去重只保留最长停顿。
  candidates.sort((a, b) => a.offset - b.offset || b.ms - a.ms);
  const merged: PauseSpan[] = [];
  for (const candidate of candidates) {
    if (merged.length > 0 && merged[merged.length - 1].offset === candidate.offset) continue;
    merged.push(candidate);
  }
  return merged;
}

/** 停顿插入点：若停顿后的字前面已有空格，把插入点移到空格之前，避免出现“home , and”。 */
function resolvePauseInsertIndex(text: string, offset: number): number {
  let index = offset;
  while (index > 0 && isWhitespace(text[index - 1])) index -= 1;
  return index;
}

/**
 * 停顿处能否插入标点：
 * - 插入点前一个字符必须是实词字符且不是标点/空白；
 * - 插入点后的字符若为空白，空白后必须还有实词字符（不是行尾）；
 * - 若直接相邻，两侧需要都是实词字符，但英文/数字词内不插；
 * - 不在受保护片段（URL、邮箱、文件名、数字等）内。
 */
function canInsertPauseMark(text: string, index: number, ms: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text[index - 1] ?? "";
  if (!prev || isWhitespace(prev) || isPunctuationChar(prev) || !isContentChar(prev)) return false;

  const next = text[index] ?? "";
  if (!next) return false;
  let nextContentIndex = index;
  if (isWhitespace(next)) {
    while (nextContentIndex < text.length && isWhitespace(text[nextContentIndex])) {
      nextContentIndex += 1;
    }
    if (nextContentIndex >= text.length) return false;
  } else if (isWordChar(prev) && isWordChar(next)) {
    return false;
  }
  const nextContent = text[nextContentIndex] ?? "";
  if (!nextContent || isPunctuationChar(nextContent) || !isContentChar(nextContent)) return false;
  if (isBlockedQuantityBoundary(text, index, prev, nextContent, nextContentIndex, ms)) {
    return false;
  }
  return !isProtectedBoundary(text, index);
}

function startsWithAny(text: string, prefixes: ReadonlyArray<string>): boolean {
  return prefixes.some((prefix) => text.startsWith(prefix));
}

/** 去掉开头引号与空白后的文本，供疑问判断使用。 */
function stripLeadingDecorations(text: string): string {
  let start = 0;
  while (start < text.length) {
    const ch = text[start];
    if (isWhitespace(ch) || CLOSING_QUOTES.has(ch) || ch === "“" || ch === "‘" || ch === "'") {
      start += 1;
      continue;
    }
    break;
  }
  return text.slice(start);
}

function firstLatinWord(text: string): string {
  let end = 0;
  while (end < text.length && isAsciiLetter(text[end])) end += 1;
  return text.slice(0, end);
}

/** 取最后一个分句（最后一个标点之后的部分）。 */
function lastClause(text: string): string {
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (CLAUSE_SEPARATORS.has(text[i])) start = i + 1;
  }
  return text.slice(start).trim();
}

/** 最后一个小句是否包含真正的疑问词（避开间接疑问与虚指/任指用法）。 */
function hasFinalClauseInterrogative(core: string): boolean {
  const clause = lastClause(core);
  if (!clause) return false;
  for (const term of CJK_INTERROGATIVES) {
    let from = 0;
    while (from <= clause.length) {
      const index = clause.indexOf(term, from);
      if (index < 0) break;
      from = index + term.length;

      const before = clause.slice(0, index);
      const beforeChar = before.slice(-1);
      const after = clause.slice(index + term.length);
      if (CJK_INTERROGATIVE_BEFORE_GUARDS.includes(beforeChar)) continue;
      if (startsWithAny(after, CJK_INTERROGATIVE_AFTER_GUARDS)) continue;
      if (CJK_INDIRECT_GOVERNORS.some((governor) => before.includes(governor))) continue;
      return true;
    }
  }
  return false;
}

/** 选择问句“A还是B”：需要左侧足够长、右侧不是副词式续接，且不在间接疑问引导词之后。 */
function hasCjkChoiceQuestion(core: string): boolean {
  let from = 0;
  while (from < core.length) {
    const index = core.indexOf(CJK_CHOICE_MARKER, from);
    if (index < 0) break;
    from = index + CJK_CHOICE_MARKER.length;
    const left = core.slice(0, index);
    const right = core.slice(index + CJK_CHOICE_MARKER.length);
    if (countCjk(left) < CJK_CHOICE_MIN_LEFT_CHARS) continue;
    if (countCjk(right) < 1) continue;
    if (startsWithAny(right, CJK_CHOICE_CONTINUATION_PREFIXES)) continue;
    if (CJK_INDIRECT_GOVERNORS.some((governor) => lastClause(left).includes(governor))) continue;
    return true;
  }
  return false;
}

/**
 * 问句判断：中文看句末语气词、句首疑问结构、选择问句“A还是B”及末分句疑问词；
 * 英文看句首疑问词或“助动词 + 主语”。间接疑问（“我知道你在哪里”）不误判。
 */
export function looksLikeQuestion(text: string): boolean {
  const lastIndex = lastSignificantIndex(text);
  if (lastIndex < 0) return false;
  const core = stripLeadingDecorations(text.slice(0, lastIndex + 1));

  if (CJK_QUESTION_PARTICLES.some((particle) => core.endsWith(particle))) return true;
  if (startsWithAny(core, CJK_QUESTION_PREFIXES)) return true;
  if (hasCjkChoiceQuestion(core)) return true;
  if (hasFinalClauseInterrogative(core)) return true;

  const latin = core.trim().toLowerCase();
  if (latin.length === 0) return false;
  const firstWord = firstLatinWord(latin);
  if (firstWord && LATIN_QUESTION_WORDS.has(firstWord)) return true;
  if (
    LATIN_AUX_SUBJECT_PREFIXES.some((prefix) => latin === prefix || latin.startsWith(`${prefix} `))
  ) {
    return true;
  }
  return false;
}

/** 片段是否以数值结尾（可带百分号）：用于“增长率是 3.14%”这类含数字的完整陈述。 */
function endsWithNumericValue(text: string): boolean {
  let index = text.length - 1;
  while (index >= 0 && (text[index] === "%" || text[index] === "％")) index -= 1;
  return index >= 0 && isAsciiDigit(text[index]);
}

/**
 * 片段是否足够完整以承担句末标点（短词/短语保持原样）。
 * 中文按汉字数；含数字结尾时略放宽（“增长率是 3.14%”）。英文按词数。
 */
export function isCompleteSentence(text: string, style: PunctuationStyle): boolean {
  if (style === "cjk") {
    const cjk = countCjk(text);
    if (cjk >= MIN_CJK_SENTENCE_CHARS) return true;
    return cjk >= MIN_CJK_WITH_VALUE_CHARS && endsWithNumericValue(text);
  }
  return countLatinWords(text) >= MIN_LATIN_SENTENCE_WORDS;
}

/** 长停顿是否升级为句号/问号：仅中文风格、右侧内容完整、且右侧不是续接虚词。 */
function choosePauseMark(text: string, index: number, style: PunctuationStyle, ms: number): string {
  if (style !== "cjk") {
    // 后面已有空格时只补逗号，避免出现双空格。
    return isWhitespace(text[index] ?? "") ? "," : ", ";
  }
  const left = text.slice(0, index);
  const right = text.slice(index);
  const enoughRight = countCjk(right) >= 4;
  const leftIsQuestion = looksLikeQuestion(left);
  // 长停顿切句时，上一句也要判语气：“你有空吗”+停顿 → “？”而非“。”。
  const canEndSentence =
    ms >= SENTENCE_PAUSE_MS &&
    enoughRight &&
    (leftIsQuestion || (countCjk(left) >= 4 && !startsWithAny(right, CONTINUATION_PREFIXES)));
  if (!canEndSentence) return "，";
  return leftIsQuestion ? "？" : "。";
}

/** 在合法停顿位置插入逗号/句号/问号；`offsetShift` 用于修正首部空白被裁剪造成的偏移。 */
export function applyPausePunctuation(
  text: string,
  pauses: ReadonlyArray<PauseSpan> | undefined,
  style: PunctuationStyle,
  offsetShift: number,
): string {
  const normalized = normalizePauses(pauses, text.length, offsetShift);
  if (normalized.length === 0) return text;

  const marks = new Map<number, string>();
  for (const pause of normalized) {
    const index = resolvePauseInsertIndex(text, pause.offset);
    if (!canInsertPauseMark(text, index, pause.ms)) continue;
    marks.set(index, choosePauseMark(text, index, style, pause.ms));
  }
  if (marks.size === 0) return text;

  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const mark = marks.get(i);
    if (mark) out += mark;
    out += text[i];
  }
  return out;
}
