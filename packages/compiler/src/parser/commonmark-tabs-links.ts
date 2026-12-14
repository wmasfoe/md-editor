import {
  Tokenizer,
  type Lexer,
  type Links,
  type MarkedExtension,
  type Rules,
  type Tokens,
} from "marked";

/**
 * CommonMark 0.31.2 Tab (§2.2) 与深层嵌套括号链接 (§6.3/§6.4) 的最小 tokenizer 适配层。
 *
 * 设计边界：
 * 1. 不改动正常单层链接与无 Tab 引用块的 fast path，不全局预处理整篇源码；
 * 2. 仅覆盖 `code` / `blockquote` / `link` / `reflink` 四个 tokenizer 方法，保持共享
 *    `lexer`、`state` 与文档级 `tokens.links` 表；
 * 3. `link` / `reflink` 在默认正则未命中时，用严格 O(N) 线性定界符扫描找出最外层平衡标签，
 *    将占位标签交给原实现解析目的地、title 与引用表，再恢复共享 `lexer.state` 并用
 *    `lexer.inlineTokens` 解析真实标签（普通链接禁止嵌套链接，图片保留完整 `tokens`）。
 */

interface BlockquoteLineContext {
  readonly text: string;
  readonly lineOffsets: readonly number[];
  readonly lineStarts: readonly number[];
}

interface BracketScanCache {
  passEpoch: number;
  readonly rootLen: number;
  readonly rootSrc: string;
  readonly closeByOpen: ReadonlyMap<number, number>;
}

const defaultCode = Tokenizer.prototype.code;
const defaultBlockquote = Tokenizer.prototype.blockquote;

const blockquoteContextStacks = new WeakMap<Tokenizer, BlockquoteLineContext[]>();
const bracketScanCaches = new WeakMap<Lexer, BracketScanCache[]>();
const hydratingTokenizers = new WeakSet<Tokenizer>();
let inlinePassEpoch = 0;
const stickyInlineRulesCache = new WeakMap<
  Rules,
  { readonly autolink: RegExp; readonly tag: RegExp }
>();

const MAX_BRACKET_CACHE_ENTRIES = 4;
const BLOCKQUOTE_TAB_MARKER_RE = /^ {0,3}>(?: {0,3}>)* *\t/m;
const BLOCKQUOTE_LEADING_MARKER_RE = /^( {0,3})>/;
const BLANK_LINE_RE = /^[ \t]*$/;

/**
 * 统计行首空白在给定起始列 `startCol` 下的展开列数（Tab 按 4 列制表位对齐）。
 */
function countIndentColumns(line: string, startCol = 0): number {
  let col = startCol;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
    } else if (ch === "\t") {
      col += 4 - (col % 4);
    } else {
      break;
    }
  }
  return col - startCol;
}

/**
 * 从缩进代码块单行中消耗最多 4 列结构缩进，保留正文 Tab 与超出的列空白。
 * 若某个 Tab 跨越了 4 列边界（仅在嵌套引文列偏移非 4 的倍数时可能发生），
 * 未被消耗的列补回为空格。
 */
function stripIndentedCodeLine(line: string, startCol = 0): string {
  let col = startCol;
  let consumed = 0;
  let i = 0;
  while (i < line.length && consumed < 4) {
    const ch = line[i];
    if (ch === " ") {
      col += 1;
      consumed += 1;
      i += 1;
    } else if (ch === "\t") {
      const tabWidth = 4 - (col % 4);
      if (consumed + tabWidth <= 4) {
        col += tabWidth;
        consumed += tabWidth;
        i += 1;
      } else {
        const used = 4 - consumed;
        const remaining = tabWidth - used;
        return " ".repeat(remaining) + line.slice(i + 1);
      }
    } else {
      break;
    }
  }
  return line.slice(i);
}

/**
 * 与 Marked 默认 `rtrim` 一致的缩进代码块尾部空行裁剪：保留最后一行非空行后的单个换行。
 */
function rtrimIndentedCodeRaw(raw: string): string {
  const lines = raw.split("\n");
  let lastNonBlank = lines.length - 1;
  while (lastNonBlank >= 0 && BLANK_LINE_RE.test(lines[lastNonBlank] ?? "")) {
    lastNonBlank -= 1;
  }
  return lines.length - lastNonBlank <= 2 ? raw : lines.slice(0, lastNonBlank + 1).join("\n");
}

function computeLineStarts(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function findLineIndexAtOffset(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const start = lineStarts[mid]!;
    if (start === offset) return mid;
    if (start < offset) low = mid + 1;
    else high = mid - 1;
  }
  return Math.max(0, low - 1);
}

function getContextStack(tokenizer: Tokenizer): BlockquoteLineContext[] {
  let stack = blockquoteContextStacks.get(tokenizer);
  if (!stack) {
    stack = [];
    blockquoteContextStacks.set(tokenizer, stack);
  }
  return stack;
}

function resolveLineOffsetsForSrc(tokenizer: Tokenizer, src: string): readonly number[] | null {
  const stack = blockquoteContextStacks.get(tokenizer);
  if (!stack || stack.length === 0) return null;

  for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
    const ctx = stack[idx]!;
    if (src.length > ctx.text.length || !ctx.text.endsWith(src)) {
      continue;
    }
    const startOffset = ctx.text.length - src.length;
    if (startOffset !== 0 && ctx.text.charCodeAt(startOffset - 1) !== 10) {
      continue;
    }
    const startLine = findLineIndexAtOffset(ctx.lineStarts, startOffset);
    return ctx.lineOffsets.slice(startLine);
  }
  return null;
}

/**
 * 按 CommonMark §2.2 / §5.1 规则剥离单行引文标记 ` {0,3}>` 及其后最多 1 列可选空白。
 * 若紧随 `>` 的是 Tab，仅消耗 1 列并将跨边界的剩余列转为虚拟空格，同时记录新起始列偏移。
 */
function stripBlockquoteMarkerLine(
  line: string,
  startCol: number,
): { readonly text: string; readonly colOffset: number } {
  const match = BLOCKQUOTE_LEADING_MARKER_RE.exec(line);
  if (!match) {
    return { text: line, colOffset: startCol };
  }
  const afterGtIdx = match[1]!.length + 1;
  const colAfterGt = startCol + afterGtIdx;
  const nextChar = line[afterGtIdx];
  if (nextChar === " ") {
    return {
      text: line.slice(afterGtIdx + 1),
      colOffset: colAfterGt + 1,
    };
  }
  if (nextChar === "\t") {
    const tabWidth = 4 - (colAfterGt % 4);
    const virtualSpaces = tabWidth - 1;
    return {
      text: (virtualSpaces > 0 ? " ".repeat(virtualSpaces) : "") + line.slice(afterGtIdx + 1),
      colOffset: colAfterGt + 1,
    };
  }
  return {
    text: line.slice(afterGtIdx),
    colOffset: colAfterGt,
  };
}

function stripBlockquoteLinesWithOffsets(
  input: string,
  parentOffsets: readonly number[] | null,
  lineStartBase = 0,
): BlockquoteLineContext {
  const rawLines = input.split("\n");
  const strippedLines: string[] = [];
  const lineOffsets: number[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const startCol = parentOffsets?.[lineStartBase + i] ?? 0;
    const stripped = stripBlockquoteMarkerLine(rawLines[i]!, startCol);
    strippedLines.push(stripped.text);
    lineOffsets.push(stripped.colOffset);
  }

  const text = strippedLines.join("\n");
  return {
    text,
    lineOffsets,
    lineStarts: computeLineStarts(text),
  };
}

function toStickyRegex(re: RegExp): RegExp {
  // 锚点只允许出现在分支开头，转换成 sticky 正则可在任意偏移 O(1) 原地匹配，避免切片分配
  const unanchored = re.source.replace(/^\^|\|\^/g, (m) => (m.startsWith("|") ? "|" : ""));
  const flags = re.flags.includes("y") ? re.flags : `${re.flags}y`;
  return new RegExp(`(?:${unanchored})`, flags);
}

function getStickyInlineRules(rules: Rules): { readonly autolink: RegExp; readonly tag: RegExp } {
  let cached = stickyInlineRulesCache.get(rules);
  if (!cached) {
    cached = {
      autolink: toStickyRegex(rules.inline.autolink),
      tag: toStickyRegex(rules.inline.tag),
    };
    stickyInlineRulesCache.set(rules, cached);
  }
  return cached;
}

/**
 * 在单次线性扫描中预计算 `src` 内每个未转义、非 code-span/tag/autolink 内的 `[` 对应的闭合 `]`。
 * 将结果挂在当前 `lexer` 的小型最近缓存中，确保同一段落内大量 `[` 不会触发 O(N^2) 重复扫描。
 */
function buildBracketMatchMap(src: string, rules: Rules): ReadonlyMap<number, number> {
  const closeByOpen = new Map<number, number>();
  const backtickRunsByLen = new Map<number, number[]>();
  const backtickCursorByLen = new Map<number, number>();

  if (src.includes("`")) {
    for (let i = 0; i < src.length;) {
      if (src.charCodeAt(i) === 96) {
        const start = i;
        while (i < src.length && src.charCodeAt(i) === 96) {
          i += 1;
        }
        const len = i - start;
        let list = backtickRunsByLen.get(len);
        if (!list) {
          list = [];
          backtickRunsByLen.set(len, list);
        }
        list.push(start);
      } else {
        i += 1;
      }
    }
  }

  const lastGt = src.lastIndexOf(">");
  const { autolink, tag } = getStickyInlineRules(rules);
  const openStack: number[] = [];
  // 限制未闭合 `<` 的回退探测预算，避免极端重复 `<a b="` 退化成二次扫描
  let failedTagChecks = 0;
  const maxFailedTagChecks = 256;

  for (let i = 0; i < src.length;) {
    const code = src.charCodeAt(i);
    if (code === 92) {
      // 反斜杠转义：跳过紧随其后的单个字符（如 \[、\]、\`、\<、\\）
      i += 2;
      continue;
    }
    if (code === 96) {
      let end = i;
      while (end < src.length && src.charCodeAt(end) === 96) {
        end += 1;
      }
      const len = end - i;
      const runs = backtickRunsByLen.get(len);
      let matchedClose = -1;
      if (runs && runs.length > 1) {
        let cursor = backtickCursorByLen.get(len) ?? 0;
        while (cursor < runs.length && runs[cursor]! < end) {
          cursor += 1;
        }
        backtickCursorByLen.set(len, cursor);
        if (cursor < runs.length) {
          matchedClose = runs[cursor]! + len;
        }
      }
      i = matchedClose !== -1 ? matchedClose : end;
      continue;
    }
    if (code === 60 && i < lastGt && failedTagChecks < maxFailedTagChecks) {
      autolink.lastIndex = i;
      const autoMatch = autolink.exec(src);
      if (autoMatch) {
        i += autoMatch[0].length;
        continue;
      }
      tag.lastIndex = i;
      const tagMatch = tag.exec(src);
      if (tagMatch) {
        i += tagMatch[0].length;
        continue;
      }
      failedTagChecks += 1;
      i += 1;
      continue;
    }
    if (code === 91) {
      openStack.push(i);
      i += 1;
      continue;
    }
    if (code === 93) {
      if (openStack.length > 0) {
        const openIdx = openStack.pop()!;
        closeByOpen.set(openIdx, i);
      }
      i += 1;
      continue;
    }
    i += 1;
  }

  return closeByOpen;
}

function findMatchingCloseBracket(
  lexer: Lexer,
  src: string,
  openBracketOffsetInSrc: number,
  rules: Rules,
): number {
  let caches = bracketScanCaches.get(lexer);
  if (!caches) {
    caches = [];
    bracketScanCaches.set(lexer, caches);
  }

  let cache: BracketScanCache | undefined;
  let baseOffset = 0;

  // 1) 同一次 inlineTokens 入口内直接命中（O(1)，避免 O(N^2) endsWith 扫描）
  for (let i = caches.length - 1; i >= 0; i -= 1) {
    const candidate = caches[i]!;
    if (candidate.passEpoch === inlinePassEpoch && src.length <= candidate.rootLen) {
      cache = candidate;
      baseOffset = candidate.rootLen - src.length;
      break;
    }
  }

  // 2) 若期间插入过普通内联递归（如 *em*），验证后缀并刷新当前 passEpoch
  if (!cache) {
    for (let i = caches.length - 1; i >= 0; i -= 1) {
      const candidate = caches[i]!;
      if (src.length <= candidate.rootLen && candidate.rootSrc.endsWith(src)) {
        candidate.passEpoch = inlinePassEpoch;
        cache = candidate;
        baseOffset = candidate.rootLen - src.length;
        break;
      }
    }
  }

  if (!cache) {
    cache = {
      passEpoch: inlinePassEpoch,
      rootLen: src.length,
      rootSrc: src,
      closeByOpen: buildBracketMatchMap(src, rules),
    };
    caches.push(cache);
    if (caches.length > MAX_BRACKET_CACHE_ENTRIES) {
      caches.shift();
    }
    baseOffset = 0;
  }

  const matchedInCache = cache.closeByOpen.get(baseOffset + openBracketOffsetInSrc);
  return matchedInCache === undefined ? -1 : matchedInCache - baseOffset;
}

/**
 * 复用原实现识别目的地址/引用并构造外层 token 后，按原始标签重新运行 `lexer.inlineTokens`，
 * 完整保留共享 `lexer.state`（链接禁止嵌套链接、图片允许内含链接并保留 `tokens`）。
 */
function hydrateNestedLabelToken<T extends Tokens.Link | Tokens.Image | Tokens.Text>(
  tokenizer: Tokenizer,
  src: string,
  closeBracketIdx: number,
  isImage: boolean,
  resolveSuffix: (syntheticSrc: string) => T | undefined,
): T | undefined {
  const lexer = tokenizer.lexer;
  const savedInLink = lexer.state.inLink;
  const savedLinkEmitted = lexer.state.linkEmitted;
  const savedInRawBlock = lexer.state.inRawBlock;
  const savedPassEpoch = inlinePassEpoch;

  const placeholderPrefix = isImage ? "![x]" : "[x]";
  const syntheticSrc = placeholderPrefix + src.slice(closeBracketIdx + 1);

  lexer.state.inLink = false;
  lexer.state.linkEmitted = false;
  hydratingTokenizers.add(tokenizer);
  let baseToken: T | undefined;
  try {
    baseToken = resolveSuffix(syntheticSrc);
  } finally {
    hydratingTokenizers.delete(tokenizer);
    lexer.state.inLink = savedInLink;
    lexer.state.linkEmitted = savedLinkEmitted;
    lexer.state.inRawBlock = savedInRawBlock;
    inlinePassEpoch = savedPassEpoch;
  }

  if (!baseToken || baseToken.type === "text") {
    return baseToken;
  }

  const rawLabel = src.slice(isImage ? 2 : 1, closeBracketIdx);
  const matchedSuffix = baseToken.raw.slice(placeholderPrefix.length);
  const realRaw = src.slice(0, closeBracketIdx + 1) + matchedSuffix;

  lexer.state.inLink = true;
  lexer.state.linkEmitted = false;
  let innerTokens: ReturnType<Lexer["inlineTokens"]>;
  try {
    innerTokens = lexer.inlineTokens(rawLabel);
  } finally {
    inlinePassEpoch = savedPassEpoch;
  }
  const hasNestedLink = lexer.state.linkEmitted;

  lexer.state.inLink = savedInLink;
  lexer.state.linkEmitted = savedLinkEmitted;

  if (!isImage) {
    if (hasNestedLink) {
      lexer.state.inRawBlock = savedInRawBlock;
      return undefined;
    }
    lexer.state.linkEmitted = true;
  } else if (hasNestedLink) {
    // 即使图片允许自身 alt 内含链接，若它位于外层普通链接内，仍须向上冒泡禁止外层成为链接
    lexer.state.linkEmitted = savedLinkEmitted || hasNestedLink;
  }

  return {
    ...baseToken,
    raw: realRaw,
    text: rawLabel.replace(tokenizer.rules.other.outputLinkReplace, "$1"),
    tokens: innerTokens,
  } as T;
}

/**
 * 创建 CommonMark Tab 与深层嵌套括号链接的 Marked 扩展。
 */
export function createCommonMarkTabAndLinkExtension(): MarkedExtension {
  return {
    hooks: {
      emStrongMask(src: string) {
        // 每次 inlineTokens 入口递增纪元号，使括号缓存可在 O(1) 内匹配当前扫描轮次
        inlinePassEpoch += 1;
        return src;
      },
    },
    tokenizer: {
      code(src: string) {
        const lineOffsets = resolveLineOffsetsForSrc(this, src);
        if (!lineOffsets) {
          const token = defaultCode.call(this, src);
          if (!token || token.codeBlockStyle !== "indented") {
            return token;
          }
          const fixedText = token.raw
            .split("\n")
            .map((line) => stripIndentedCodeLine(line, 0))
            .join("\n");
          return fixedText === token.text ? token : { ...token, text: fixedText };
        }

        // 处于被 Tab 偏移过的引文内部：逐行按真实列偏移判定是否达到 4 列缩进
        const lines = src.split("\n");
        if (countIndentColumns(lines[0] ?? "", lineOffsets[0] ?? 0) < 4) {
          return undefined;
        }

        let lastContentLineIdx = -1;
        let endIdx = 0;
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i]!;
          if (BLANK_LINE_RE.test(line)) {
            endIdx = i + 1;
            continue;
          }
          if (countIndentColumns(line, lineOffsets[i] ?? 0) >= 4) {
            lastContentLineIdx = i;
            endIdx = i + 1;
          } else {
            break;
          }
        }

        if (lastContentLineIdx === -1) {
          return undefined;
        }

        let raw = endIdx < lines.length ? lines.slice(0, endIdx).join("\n") + "\n" : src;
        raw = rtrimIndentedCodeRaw(raw);

        const rawLines = raw.split("\n");
        const text = rawLines
          .map((line, idx) => stripIndentedCodeLine(line, lineOffsets[idx] ?? 0))
          .join("\n");

        return {
          type: "code",
          raw,
          codeBlockStyle: "indented",
          text,
        };
      },

      blockquote(src: string) {
        const match = this.rules.block.blockquote.exec(src);
        if (!match) {
          return false;
        }

        const parentOffsets = resolveLineOffsetsForSrc(this, src);
        const hasParentShift = parentOffsets !== null && parentOffsets.some((col) => col % 4 !== 0);
        if (!hasParentShift && !BLOCKQUOTE_TAB_MARKER_RE.test(match[0])) {
          return false;
        }

        const stack = getContextStack(this);
        const stackBaseLength = stack.length;
        const originalOther = this.rules.other;
        const sourceLines = match[0].split("\n");
        let chunkLineCursor = 0;

        // 仅替换 blockquote 内部剥离 `>` 的动作，保留 Marked 对懒续行、嵌套引用与列表续行的全部控制流
        const tabAwareReplacer = {
          [Symbol.replace](input: string): string {
            const inputLineCount = input.split("\n").length;
            let lineStartBase = chunkLineCursor;
            // 若 `input` 是后续切片（如嵌套引用恢复 `g`），匹配其在 `match[0]` 中的行位置
            const linesOfInput = input.split("\n");
            if (linesOfInput[0] !== undefined && sourceLines[chunkLineCursor] !== linesOfInput[0]) {
              for (let probe = chunkLineCursor; probe < sourceLines.length; probe += 1) {
                if (sourceLines[probe] === linesOfInput[0]) {
                  lineStartBase = probe;
                  break;
                }
              }
            }
            const ctx = stripBlockquoteLinesWithOffsets(input, parentOffsets, lineStartBase);
            chunkLineCursor = lineStartBase + inputLineCount;
            stack.push(ctx);
            return ctx.text;
          },
        };

        this.rules.other = {
          ...originalOther,
          blockquoteSetextReplace2: tabAwareReplacer as unknown as RegExp,
        };

        try {
          return defaultBlockquote.call(this, src);
        } finally {
          this.rules.other = originalOther;
          stack.length = stackBaseLength;
        }
      },

      link(src: string) {
        if (hydratingTokenizers.has(this)) {
          return false;
        }
        if (src.charCodeAt(0) !== 91 && !(src.charCodeAt(0) === 33 && src.charCodeAt(1) === 91)) {
          return false;
        }
        if (this.rules.inline.link.exec(src)) {
          return false;
        }

        const isImage = src.charCodeAt(0) === 33;
        const openBracketIdx = isImage ? 1 : 0;
        const closeBracketIdx = findMatchingCloseBracket(
          this.lexer,
          src,
          openBracketIdx,
          this.rules,
        );
        if (closeBracketIdx === -1 || src.charCodeAt(closeBracketIdx + 1) !== 40) {
          return undefined;
        }

        return hydrateNestedLabelToken(this, src, closeBracketIdx, isImage, (syntheticSrc) =>
          this.link(syntheticSrc),
        );
      },

      reflink(src: string, links: Links) {
        if (hydratingTokenizers.has(this)) {
          return false;
        }
        if (src.charCodeAt(0) !== 91 && !(src.charCodeAt(0) === 33 && src.charCodeAt(1) === 91)) {
          return false;
        }
        if (this.rules.inline.reflink.exec(src) || this.rules.inline.nolink.exec(src)) {
          return false;
        }

        const isImage = src.charCodeAt(0) === 33;
        const openBracketIdx = isImage ? 1 : 0;
        const closeBracketIdx = findMatchingCloseBracket(
          this.lexer,
          src,
          openBracketIdx,
          this.rules,
        );
        // 仅补全完整引用形式 `[text][ref]`；折叠 `[]` 与简写不允许标签内含未转义方括号
        if (
          closeBracketIdx === -1 ||
          src.charCodeAt(closeBracketIdx + 1) !== 91 ||
          src.charCodeAt(closeBracketIdx + 2) === 93
        ) {
          return undefined;
        }

        return hydrateNestedLabelToken(this, src, closeBracketIdx, isImage, (syntheticSrc) =>
          this.reflink(syntheticSrc, links),
        );
      },
    },
  };
}
