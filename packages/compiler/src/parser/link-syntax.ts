import { Tokenizer, type Links, type Token, type Tokens } from "marked";

import { normalizeReferenceLabel } from "./reference-labels.ts";

/**
 * 链接/图片源码保留与引用标签归一化（marked 词法器扩展）。
 *
 * 目标：
 * 1. CommonMark §2.4 / §2.5 要求「反斜杠转义 + 字符引用」单遍扫描。marked 在词法阶段
 *    已经剥掉 `\`，之后再对 marked 字符串调用 `decodeCharacterReferences` 会把
 *    `\&amp;` 误当成 `&amp;` 二次解码。因此这里在词法入口保留未反转义的原始目的地/标题，
 *    由发射器执行单遍解码。
 * 2. CommonMark §4.7 要求引用标签按 ASCII 空白折叠 + Unicode full case folding 匹配。
 *    marked 默认是 `\s+` 折叠 + `toLowerCase()`（会把 NBSP 当空白、且不是完整 case fold），
 *    这里把定义与引用查找都切到共享的 `normalizeReferenceLabel`。
 *
 * 元数据通过包装当前 Lexer 的 `tokens.links`（Proxy 的 set 捕获）绑定到 marked 实际
 * 接受的**首个有效定义**上：被合并进段落的伪定义不会写入 links，因此不会污染记录。
 * 不修改 marked 规则对象，也不引入全局状态跨 lexer 泄漏（映射按 links 对象隔离）。
 */

/** 原始（未去反斜杠）链接目的地与标题源码。 */
export interface RawLinkSource {
  readonly rawHref: string;
  readonly rawTitle?: string;
}

interface RawSourceCarrier {
  rawHref?: string;
  rawTitle?: string;
}

/** marked 接受的链接字典条目对象 → 该定义对应的原始源码。 */
const rawSourceByEntry = new WeakMap<object, RawLinkSource>();
/** 每个被跟踪的 links 对象：等待 marked 写入条目时消费的 def 原始源码。 */
const pendingByLinks = new WeakMap<object, Map<string, RawLinkSource>>();
/** 已包装为 Proxy 的 links 对象，避免重复包装。 */
const trackedLinks = new WeakSet<object>();

const defaultDef = Tokenizer.prototype.def;
const defaultLink = Tokenizer.prototype.link;
const defaultReflink = Tokenizer.prototype.reflink;

/** 与 marked helpers 一致的括号配对扫描（跳过反斜杠转义）。 */
function findClosingParen(value: string): number {
  if (!value.includes(")")) return -1;
  let level = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\\") {
      index += 1;
    } else if (value[index] === "(") {
      level += 1;
    } else if (value[index] === ")") {
      level -= 1;
      if (level < 0) return index;
    }
  }
  return level > 0 ? -2 : -1;
}

/**
 * 确保当前 lexer 的 links 被 Proxy 包装，登记即将写入的 def 原始源码。
 * 只有 Lexer 真正把定义写入字典时才绑定到条目对象；段落合并/重复定义不生效。
 */
function prepareDefinition(lexer: Tokenizer["lexer"], tag: string, source: RawLinkSource): void {
  let links = lexer.tokens.links as Links;
  if (!trackedLinks.has(links)) {
    const pending = new Map<string, RawLinkSource>();
    const proxy = new Proxy(links, {
      set(target, property, value: unknown) {
        if (typeof property === "string" && value !== null && typeof value === "object") {
          const pendingSource = pending.get(property);
          if (pendingSource) {
            rawSourceByEntry.set(value, pendingSource);
            pending.delete(property);
          }
        }
        return Reflect.set(target, property, value);
      },
    });
    pendingByLinks.set(proxy, pending);
    trackedLinks.add(proxy);
    lexer.tokens.links = proxy;
    links = proxy;
  }
  pendingByLinks.get(links)?.set(tag, source);
}

function attachRawSource(token: Token, source: RawLinkSource): void {
  const carrier = token as Token & RawSourceCarrier;
  carrier.rawHref = source.rawHref;
  if (source.rawTitle !== undefined) {
    carrier.rawTitle = source.rawTitle;
  }
}

/** 读取行内 link/image token 上保留的原始目的地/标题源码。 */
export function readRawLinkSource(token: Token): RawLinkSource | undefined {
  const carrier = token as Token & RawSourceCarrier;
  if (typeof carrier.rawHref !== "string") return undefined;
  return {
    rawHref: carrier.rawHref,
    ...(typeof carrier.rawTitle === "string" ? { rawTitle: carrier.rawTitle } : {}),
  };
}

/** 从行内链接/图片 `src` 中提取未被 marked 去反斜杠的原始目的地与标题。 */
function extractInlineSource(tokenizer: Tokenizer, src: string): RawLinkSource | undefined {
  const cap = tokenizer.rules.inline.link.exec(src);
  if (!cap) return undefined;

  let href = cap[2] ?? "";
  let title: string | undefined = cap[3] ? cap[3].slice(1, -1) : undefined;
  const trimmedUrl = href.trim();
  // 与 marked link 一样：非尖括号目的地里若有未转义的 `)`，截断到闭合括号（后续当作标题解析的结果不成立）
  if (!tokenizer.rules.other.startAngleBracket.test(trimmedUrl)) {
    const closing = findClosingParen(href);
    if (closing > -1) {
      href = href.substring(0, closing);
      title = undefined;
    }
  }
  href = href.trim();
  if (tokenizer.rules.other.startAngleBracket.test(href)) {
    href = href.slice(1, -1);
  }
  return { rawHref: href, ...(title !== undefined ? { rawTitle: title } : {}) };
}

/** 供 `marked.use({ tokenizer })` 使用：def / link / reflink 的源码跟踪与标签归一化。 */
export const linkSyntaxTokenizer = {
  def(this: Tokenizer, src: string): Tokens.Def | undefined {
    const cap = this.rules.block.def.exec(src);
    if (!cap) return undefined;
    const token = defaultDef.call(this, src);
    if (!token) return undefined;

    const rawTitle = cap[3] !== undefined ? cap[3].slice(1, -1) : undefined;
    // marked v18 的 def 规则把 `<...>` 整体捕获在 cap[2]；原始目的地要按同一规则去外层尖括号
    const rawHref = (cap[2] ?? "").replace(this.rules.other.hrefBrackets, "$1");
    token.tag = normalizeReferenceLabel(cap[1] ?? "");
    prepareDefinition(this.lexer, token.tag, {
      rawHref,
      ...(rawTitle !== undefined ? { rawTitle } : {}),
    });
    return token;
  },

  link(this: Tokenizer, src: string): Tokens.Link | Tokens.Image | undefined {
    const token = defaultLink.call(this, src);
    if (!token) return undefined;
    const source = extractInlineSource(this, src);
    if (source) attachRawSource(token, source);
    return token;
  },

  reflink(
    this: Tokenizer,
    src: string,
    links: Links,
  ): Tokens.Link | Tokens.Image | Tokens.Text | undefined {
    const cap = this.rules.inline.reflink.exec(src) ?? this.rules.inline.nolink.exec(src);
    if (!cap) return undefined;

    const rawLabel = cap[2] || cap[1] || "";
    const normalizedKey = normalizeReferenceLabel(rawLabel);
    if (!Object.hasOwn(links, normalizedKey)) {
      // 与 marked 未命中引用时的降级一致：逐字符回落为文本；不调用默认查找，
      // 否则默认 `\s+`/lowercase 键可能把 NBSP 标签误匹配到普通空格定义。
      const text = cap[0].charAt(0);
      return { type: "text", raw: text, text };
    }
    const entry = links[normalizedKey];
    if (!entry) {
      const text = cap[0].charAt(0);
      return { type: "text", raw: text, text };
    }

    // marked 默认 reflink 内部用 `\s+` 折叠 + lowercase 查字典；传入只含该键的替身字典，
    // 让原始实现完成 outputLink（嵌套状态、图片/链接语义、raw 处理）而不改变其行为。
    const markedKey = rawLabel.replace(/\s+/g, " ").toLowerCase();
    const lookup: Links = Object.create(null) as Links;
    lookup[markedKey] = entry;
    const token = defaultReflink.call(this, src, lookup);
    if (token && (token.type === "link" || token.type === "image")) {
      const source = rawSourceByEntry.get(entry);
      attachRawSource(
        token,
        source ?? {
          rawHref: entry.href,
          ...(entry.title ? { rawTitle: entry.title } : {}),
        },
      );
    }
    return token;
  },
};
