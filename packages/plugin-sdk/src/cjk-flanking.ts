/**
 * @file cjk-flanking.ts
 * @description CJK 友好的强调定界符 flanking 判定（CommonMark「CJK-friendly amendments」落地）。
 *
 * **纯解析层**：只依赖 `@lezer/markdown` 的类型与 `micromark-extension-cjk-friendly-util`
 * 的字符分类器，无 CodeMirror 运行时、无 DOM。属于公共契约，供编辑器渲染器与
 * 官方/第三方语法插件共同消费。
 *
 * ## 为什么在 SDK 而不在渲染器
 *
 * 语法插件（如 `==高亮==`）在 **Lezer 解析期** 运行，`InlineContext` 不暴露 `EditorState`，
 * 因此无法像媒体查看器那样通过 facet 端口注入——插件必须能直接调用这些纯函数。
 * 若实现留在渲染器，插件就得反向 import 宿主，形成"插件依赖插件宿主"的倒置。
 *
 * ## 问题（本模块存在的原因）
 * CommonMark 用 flanking delimiter run 规则判定 `**` / `*` / `~~` 能否开合，而规则里的
 * 「Unicode 标点」把全角标点（`「」`、`（）`、`。、：`）也算作标点。中文/日文/韩文不用空格
 * 分词，强调标记内外两侧常常直接贴着全角标点，于是两侧同时判定失败：
 *
 * ```text
 * 从**「爆款」**到
 *   ↑ 后接标点 `「`、前接汉字 `从` ⇒ 开定界符不满足 left-flanking
 *              ↑ 前接标点 `」`、后接汉字 `到` ⇒ 闭定界符不满足 right-flanking
 * ```
 *
 * 失败后这一对 `**` 变成字面文本，还会和后面出现的 `**` 跨对错配，用户只能手动在标记
 * 外侧补空格规避——而补空格会在正文里留下可见空隙。
 */

import { InlineContext, type MarkdownConfig } from "@lezer/markdown";
import {
  classifyCharacter,
  classifyPrecedingCharacter,
  isCjk,
  isCjkOrIvs,
  isNonCjkPunctuation,
  isNonEmojiGeneralUseVS,
  isSpaceOrPunctuation,
  isUnicodeWhitespace,
} from "micromark-extension-cjk-friendly-util";

/** micromark 约定的 EOF/行边界码点；分类器把它当作 Unicode 空白。 */
const EOF = -1;

/**
 * 字符分类结果的位标志类型。
 * `micromark-extension-cjk-friendly-util` 未导出其别名（内部为字面量联合），这里从返回值推导，
 * 以便在适配层内保持类型精确、不必到处 `as`。
 */
type CharacterCategory = ReturnType<typeof classifyCharacter>;

const ASTERISK = 42;
const UNDERSCORE = 95;
const TILDE = 126;
const BACKSLASH = 92;

/** 定界符种类：`_` 额外禁止词内开合，其余（`*`、`~`、插件自定义 `=`）只做 flanking 判定。 */
export type DelimiterMarker = "*" | "_" | "~" | "=";

/** 定界符两侧的相邻码点。 */
export interface DelimiterNeighbors {
  /** 紧邻定界符之前的码点；行首为 `null`。 */
  readonly before: number | null;
  /** 再往前一个码点；用于识别「标点/CJK + 变体选择符」序列，不足时为 `null`。 */
  readonly beforePrevious: number | null;
  /** 紧邻定界符之后的码点；行尾为 `null`。 */
  readonly after: number | null;
}

/** 定界符的开合能力。 */
export interface DelimiterSides {
  readonly canOpen: boolean;
  readonly canClose: boolean;
}

/**
 * CJK 友好修订版的 flanking 判定。
 *
 * 与 CommonMark 原始规则的唯一差别：`\p{P}` 标点集合里剔除 CJK 标点（按普通文字对待），
 * 并承认 CJK 序列 / IVS 作为合法前置边界。`_` 的词内限制（规则 2/6）保持 CommonMark
 * 语义，只是把「Unicode 标点」换成「Unicode 标点序列」（允许标点后跟变体选择符）。
 */
export function resolveCjkFriendlyDelimiterSides(
  marker: DelimiterMarker,
  neighbors: DelimiterNeighbors,
): DelimiterSides {
  // 前置序列：紧邻的是非 emoji 变体选择符时，回退到基字符分类；
  // 弯引号 `‘’“”` + U+FE01 这类歧义序列由 classifyPrecedingCharacter 归一。
  const beforeCategory = classifyPrecedingCharacterCategory(
    neighbors.before,
    neighbors.beforePrevious,
  );
  const afterCategory = classifyCharacter(neighbors.after ?? EOF);

  const whitespaceBefore = isUnicodeWhitespace(beforeCategory);
  const whitespaceAfter = isUnicodeWhitespace(afterCategory);
  const nonCjkPunctuationBefore = isNonCjkPunctuation(beforeCategory);
  const nonCjkPunctuationAfter = isNonCjkPunctuation(afterCategory);
  const cjkOrVariationBefore = isCjkOrIvs(beforeCategory);
  const cjkAfter = isCjk(afterCategory);

  const leftFlanking =
    !whitespaceAfter &&
    (!nonCjkPunctuationAfter ||
      whitespaceBefore ||
      nonCjkPunctuationBefore ||
      cjkOrVariationBefore);
  const rightFlanking =
    !whitespaceBefore &&
    (!nonCjkPunctuationBefore || whitespaceAfter || nonCjkPunctuationAfter || cjkAfter);

  if (marker !== "_") {
    return { canOpen: leftFlanking, canClose: rightFlanking };
  }

  // 规则 2/6：`_` 只有在「不参与另一侧」或「另一侧是 Unicode 标点序列」时才允许开合，
  // 以避免 `snake_case_name` 这类词内下划线被误判为斜体。
  return {
    canOpen: leftFlanking && (!rightFlanking || isAnyUnicodePunctuation(beforeCategory)),
    canClose: rightFlanking && (!leftFlanking || isAnyUnicodePunctuation(afterCategory)),
  };
}

/**
 * CommonMark 的 `Emphasis` 行内解析器替换实现。
 *
 * 通过 `name: "Emphasis"` 覆盖 lezer-markdown 内置解析器（`configure` 对同名解析器做
 * 原位替换），并复用 1.8.0 起官方导出的 `emphasisAsterisk` / `emphasisUnderscore`
 * 定界符类型，保证后续 `resolveMarkers` 仍按长度拆分 run、执行「规则 3」并产出
 * `Emphasis` / `StrongEmphasis` 节点。
 */
export const cjkFriendlyEmphasisMarkdownExtension: MarkdownConfig = Object.freeze({
  parseInline: Object.freeze([
    Object.freeze({
      name: "Emphasis",
      parse(cx: InlineContext, next: number, position: number) {
        if (next !== ASTERISK && next !== UNDERSCORE) {
          return -1;
        }
        let end = position + 1;
        while (cx.char(end) === next) {
          end++;
        }
        // 反斜杠转义由先注册的 `Escape` 解析器处理，与内置实现保持一致。
        const sides = resolveCjkFriendlyDelimiterSides(
          next === ASTERISK ? "*" : "_",
          readDelimiterNeighbors(cx, position, end),
        );
        return cx.addDelimiter(
          next === ASTERISK ? InlineContext.emphasisAsterisk : InlineContext.emphasisUnderscore,
          position,
          end,
          sides.canOpen,
          sides.canClose,
        );
      },
    }),
  ]),
});

/**
 * GFM `Strikethrough` 的定界符类型；节点名由 `GFM` 扩展定义，此处按名重建。
 *
 * **单 / 双波浪号必须用两个不同的类型对象**：`InlineContext.resolveMarkers` 只按
 * `DelimiterType` 身份配对，不看 run 长度。若共用一个类型，`~a~~` 这种长度不等的两个 run
 * 也会配对；而 GFM 要求「a matching pair of one or two tildes」，长度必须相等
 * （参考实现 cmark-gfm `extensions/strikethrough.c` 的 `insert()` 显式比较
 * `opener->inl_text->as.literal.len != closer->inl_text->as.literal.len`）。
 */
const STRIKETHROUGH_DELIMITER_SINGLE = Object.freeze({
  resolve: "Strikethrough",
  mark: "StrikethroughMark",
});

/** 双波浪号的定界符类型（与单波浪号类型不同 ⇒ 长度不等的 run 不会配对）。 */
const STRIKETHROUGH_DELIMITER_DOUBLE = Object.freeze({
  resolve: "Strikethrough",
  mark: "StrikethroughMark",
});

/**
 * GFM 删除线允许的波浪号 run 长度上限。
 *
 * 规范只承认「matching pair of one or two tildes」，三个及以上一律不转换（#493）；
 * 参考实现 cmark-gfm 对 `delims == 1 || delims == 2` 之外的情况根本不 push 定界符。
 */
const MAX_STRIKETHROUGH_DELIMITER_LENGTH = 2;

/**
 * 判断 `position` 之前的那个 `~` 是否与它属于同一个**未转义**的波浪号 run。
 *
 * 只看前一个字符是不是 `~` 不够：`\~~~a~~` 里第一个 `~` 被 `\~` 转义吃掉（属于 Escape 元素），
 * 后面的 `~~a~~` 是一个独立的合法 run；若把转义的 `~` 也算进 run，就会整段拒绝而丢掉删除线
 * （实测：`\~~~a~~` 与 `\~~a~` 在当前解析器下没有删除线，而导出 marked 有）。
 * 判定按反斜杠奇偶：奇数个 `\` ⇒ 前一个 `~` 已被转义。
 */
function continuesUnescapedTildeRun(cx: InlineContext, position: number): boolean {
  if (position <= cx.offset || cx.char(position - 1) !== TILDE) {
    return false;
  }
  let backslashes = 0;
  for (let i = position - 2; i >= cx.offset && cx.char(i) === BACKSLASH; i--) {
    backslashes++;
  }
  return backslashes % 2 === 0;
}

/**
 * CJK 友好的 GFM 删除线解析器替换实现（`~文字~` 与 `~~文字~~`）。
 *
 * 与强调共用同一套 flanking 判定：波浪号的错误配对（如 `中~~「删除」~~文`）与 `**` 同源。
 * 需要 `GFM` 扩展在本扩展之前配置，否则 `Strikethrough` 节点类型不存在。
 *
 * 单 / 双波浪号都走同一个入口：`Marked` 侧的 CJK 扩展（`marked-cjk-friendly`）本来就同时
 * 接受 `~` 与 `~~`，若编辑器只认 `~~`，同一篇文档在「编辑器所见」与「导出/阅读器所得」之间
 * 会静默分歧（`~x~` 在导出里是删除线、在编辑器里是字面波浪号）。
 */
export const cjkFriendlyStrikethroughMarkdownExtension: MarkdownConfig = Object.freeze({
  parseInline: Object.freeze([
    Object.freeze({
      name: "Strikethrough",
      parse(cx: InlineContext, next: number, position: number) {
        if (next !== TILDE) {
          return -1;
        }
        // 只在波浪号 run 的**起点**判定。否则 `~~~x~~~` 会被从第二个 `~` 起重新当成
        // `~~x~~`（lezer 内置解析器实测就产出了 `~~not~~`），违反 GFM #493。
        if (continuesUnescapedTildeRun(cx, position)) {
          return -1;
        }
        let runEnd = position + 1;
        while (cx.char(runEnd) === TILDE) {
          runEnd++;
        }
        const length = runEnd - position;
        // GFM #493：三个及以上波浪号不产生删除线，整段保持字面文本。
        if (length > MAX_STRIKETHROUGH_DELIMITER_LENGTH) {
          return -1;
        }
        const sides = resolveCjkFriendlyDelimiterSides(
          "~",
          readDelimiterNeighbors(cx, position, runEnd),
        );
        return cx.addDelimiter(
          length === MAX_STRIKETHROUGH_DELIMITER_LENGTH
            ? STRIKETHROUGH_DELIMITER_DOUBLE
            : STRIKETHROUGH_DELIMITER_SINGLE,
          position,
          runEnd,
          sides.canOpen,
          sides.canClose,
        );
      },
      after: "Emphasis",
    }),
  ]),
});

/** CJK 友好的行内定界符扩展集合（强调 + GFM 删除线）。 */
export const CJK_FRIENDLY_MARKDOWN_EXTENSIONS: readonly MarkdownConfig[] = Object.freeze([
  cjkFriendlyEmphasisMarkdownExtension,
  cjkFriendlyStrikethroughMarkdownExtension,
]);

/**
 * 读取定界符两侧的相邻码点。
 *
 * `InlineContext.char` 返回单个 UTF-16 码元，CJK 扩展区（U+20000+）、IVS（U+E0100+）与
 * Emoji 都是代理对，必须自行合成完整码点，否则分类会落在高低代理上而判错。
 */
export function readDelimiterNeighbors(
  cx: InlineContext,
  start: number,
  end: number,
): DelimiterNeighbors {
  const before = codePointEndingAt(cx, start);
  const after = codePointStartingAt(cx, end);
  return {
    before,
    beforePrevious: before === null ? null : codePointEndingAt(cx, start - utf16Length(before)),
    after,
  };
}

/** 读取以 `position` 结尾的完整码点（即紧邻其后的位置之前那个字符）。 */
function codePointEndingAt(cx: InlineContext, position: number): number | null {
  // `InlineContext.char` 只检查右边界，左侧越界会返回 NaN，必须自行按行内区间起点截断
  // （行首按规范等价于 Unicode 空白）。
  if (position <= cx.offset) {
    return null;
  }
  const low = cx.char(position - 1);
  if (low < 0) {
    return null;
  }
  if (!isLowSurrogate(low)) {
    return low;
  }
  const high = cx.char(position - 2);
  return isHighSurrogate(high) ? combineSurrogates(high, low) : low;
}

/** 读取从 `position` 开始的完整码点。 */
function codePointStartingAt(cx: InlineContext, position: number): number | null {
  if (position >= cx.end) {
    return null;
  }
  const high = cx.char(position);
  if (high < 0) {
    return null;
  }
  if (!isHighSurrogate(high)) {
    return high;
  }
  const low = cx.char(position + 1);
  return isLowSurrogate(low) ? combineSurrogates(high, low) : high;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function combineSurrogates(high: number, low: number): number {
  return ((high - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
}

function utf16Length(codePoint: number): number {
  return codePoint > 0xffff ? 2 : 1;
}

/** 前置字符分类：把「基字符 + 非 emoji 变体选择符」归一到基字符类别。 */
function classifyPrecedingCharacterCategory(
  codePoint: number | null,
  previousCodePoint: number | null,
): CharacterCategory {
  const category = classifyCharacter(codePoint ?? EOF);
  if (!isNonEmojiGeneralUseVS(category)) {
    return category;
  }
  return classifyPrecedingCharacter(category, () => previousCodePoint ?? EOF, codePoint ?? EOF);
}

/**
 * 是否为「Unicode 标点」（含 CJK 标点）。
 *
 * `isSpaceOrPunctuation` 覆盖空白与标点两类，排除空白后即标点集合——这样既复用分类器
 * 的位标志，又不引入魔法数字。
 */
function isAnyUnicodePunctuation(category: CharacterCategory): boolean {
  return isSpaceOrPunctuation(category) && !isUnicodeWhitespace(category);
}
