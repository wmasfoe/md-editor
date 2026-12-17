import {
  type Tokenizer,
  type Lexer,
  type Links,
  type MarkedExtension,
  type Rules,
  type Token,
  type Tokens,
} from "marked";

/**
 * CommonMark 0.31.2 §6.3 / §6.4 深层嵌套括号链接与图片适配器。
 *
 * 1. 保持默认单层链接与常规输入 fast path；
 * 2. 缓存严格绑定 `(lexer, inlineTokens-pass)` 栈帧，递归进入压栈、退出弹栈，绝不污染外层或后续段落；
 * 3. 在 fast path 与慢路径一致传播图片内嵌套方括号链接的 `linkEmitted` 信号，拒绝外层普通链接。
 */

interface BracketScanCache {
  readonly rootLen: number;
  readonly closeByOpen: ReadonlyMap<number, number>;
}

interface InlinePassFrame {
  cache: BracketScanCache | null;
}

const inlinePassStacks = new WeakMap<Lexer, InlinePassFrame[]>();
const inlineBaseFrames = new WeakMap<Lexer, InlinePassFrame>();
const wrappedLexers = new WeakSet<Lexer>();
const hydratingTokenizers = new WeakSet<Tokenizer>();
const stickyInlineRulesCache = new WeakMap<
  Rules,
  { readonly autolink: RegExp; readonly tag: RegExp }
>();

function toStickyRegex(re: RegExp): RegExp {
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
  let failedTagChecks = 0;
  const maxFailedTagChecks = 256;

  for (let i = 0; i < src.length;) {
    const code = src.charCodeAt(i);
    if (code === 92) {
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

/**
 * 为当前 `Lexer` 实例安装 `inlineTokens` 栈帧跟踪器；每次进入压栈、退出弹栈。
 */
export function ensureInlinePassTracker(lexer: Lexer): InlinePassFrame {
  let stack = inlinePassStacks.get(lexer);
  if (!stack) {
    stack = [];
    inlinePassStacks.set(lexer, stack);
  }

  if (!wrappedLexers.has(lexer)) {
    wrappedLexers.add(lexer);
    const originalInlineTokens = lexer.inlineTokens;
    lexer.inlineTokens = function trackedInlineTokens(src: string, tokens?: Token[]): Token[] {
      const currentStack = inlinePassStacks.get(this) ?? [];
      if (!inlinePassStacks.has(this)) {
        inlinePassStacks.set(this, currentStack);
      }
      const frame: InlinePassFrame = { cache: null };
      currentStack.push(frame);
      try {
        return originalInlineTokens.call(this, src, tokens);
      } finally {
        currentStack.pop();
      }
    };
  }

  if (stack.length > 0) {
    return stack[stack.length - 1]!;
  }
  let baseFrame = inlineBaseFrames.get(lexer);
  if (!baseFrame) {
    baseFrame = { cache: null };
    inlineBaseFrames.set(lexer, baseFrame);
  }
  return baseFrame;
}

export function attachTrackerFromTokenizer(tokenizer: Tokenizer): void {
  if (tokenizer.lexer && !wrappedLexers.has(tokenizer.lexer)) {
    ensureInlinePassTracker(tokenizer.lexer);
  }
}

function findMatchingCloseBracket(
  lexer: Lexer,
  src: string,
  openBracketOffsetInSrc: number,
  rules: Rules,
): number {
  const frame = ensureInlinePassTracker(lexer);
  if (!frame.cache || src.length > frame.cache.rootLen) {
    frame.cache = {
      rootLen: src.length,
      closeByOpen: buildBracketMatchMap(src, rules),
    };
  }

  const baseOffset = frame.cache.rootLen - src.length;
  const matchedInCache = frame.cache.closeByOpen.get(baseOffset + openBracketOffsetInSrc);
  return matchedInCache === undefined ? -1 : matchedInCache - baseOffset;
}

function containsBracketLinkToken(tokens: readonly Token[] | undefined): boolean {
  if (!tokens || tokens.length === 0) return false;
  for (const token of tokens) {
    if (token.type === "link" && token.raw.startsWith("[")) {
      return true;
    }
    if (
      "tokens" in token &&
      Array.isArray(token.tokens) &&
      containsBracketLinkToken(token.tokens)
    ) {
      return true;
    }
  }
  return false;
}

function hydrateNestedLabelToken<T extends Tokens.Link | Tokens.Image | Tokens.Text>(
  tokenizer: Tokenizer,
  src: string,
  closeBracketIdx: number,
  isImage: boolean,
  resolveSuffix: (syntheticSrc: string) => T | undefined,
): T | undefined {
  const lexer = tokenizer.lexer;
  ensureInlinePassTracker(lexer);
  const savedInLink = lexer.state.inLink;
  const savedLinkEmitted = lexer.state.linkEmitted;
  const savedInRawBlock = lexer.state.inRawBlock;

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
  }

  if (!baseToken || baseToken.type === "text") {
    return baseToken;
  }

  const rawLabel = src.slice(isImage ? 2 : 1, closeBracketIdx);
  const matchedSuffix = baseToken.raw.slice(placeholderPrefix.length);
  const realRaw = src.slice(0, closeBracketIdx + 1) + matchedSuffix;

  lexer.state.inLink = true;
  lexer.state.linkEmitted = false;
  const innerTokens = lexer.inlineTokens(rawLabel);
  const hasNestedLink = lexer.state.linkEmitted || containsBracketLinkToken(innerTokens);

  lexer.state.inLink = savedInLink;
  lexer.state.linkEmitted = savedLinkEmitted;

  if (!isImage) {
    if (hasNestedLink) {
      lexer.state.inRawBlock = savedInRawBlock;
      return undefined;
    }
    lexer.state.linkEmitted = true;
  } else if (hasNestedLink) {
    lexer.state.linkEmitted = savedLinkEmitted || hasNestedLink;
  }

  return {
    ...baseToken,
    raw: realRaw,
    text: rawLabel.replace(tokenizer.rules.other.outputLinkReplace, "$1"),
    tokens: innerTokens,
  } as T;
}

function resolveFastPathImageInLink<T extends Tokens.Link | Tokens.Image | Tokens.Text>(
  tokenizer: Tokenizer,
  delegate: () => T | undefined,
): T | undefined {
  hydratingTokenizers.add(tokenizer);
  let token: T | undefined;
  try {
    token = delegate();
  } finally {
    hydratingTokenizers.delete(tokenizer);
  }
  if (token?.type === "image" && containsBracketLinkToken(token.tokens)) {
    tokenizer.lexer.state.linkEmitted = true;
  }
  return token;
}

export function createCommonMarkNestedLinkExtension(): MarkedExtension["tokenizer"] {
  return {
    link(src: string) {
      if (hydratingTokenizers.has(this)) {
        return false;
      }
      if (src.charCodeAt(0) !== 91 && !(src.charCodeAt(0) === 33 && src.charCodeAt(1) === 91)) {
        return false;
      }
      if (this.rules.inline.link.exec(src)) {
        if (this.lexer.state.inLink && src.charCodeAt(0) === 33) {
          return resolveFastPathImageInLink(this, () => this.link(src));
        }
        return false;
      }

      const isImage = src.charCodeAt(0) === 33;
      const openBracketIdx = isImage ? 1 : 0;
      const closeBracketIdx = findMatchingCloseBracket(this.lexer, src, openBracketIdx, this.rules);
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
        if (this.lexer.state.inLink && src.charCodeAt(0) === 33) {
          return resolveFastPathImageInLink(this, () => this.reflink(src, links));
        }
        return false;
      }

      const isImage = src.charCodeAt(0) === 33;
      const openBracketIdx = isImage ? 1 : 0;
      const closeBracketIdx = findMatchingCloseBracket(this.lexer, src, openBracketIdx, this.rules);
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
  };
}
