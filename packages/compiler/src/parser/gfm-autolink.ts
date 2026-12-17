/**
 * @file gfm-autolink.ts
 * @description GFM §6.9「扩展自动链接」里的**协议自动链接**补全（裸 `mailto:` / `xmpp:`）。
 *
 * ## 为什么需要这个挂载点
 *
 * marked 自带的 GFM `url` tokenizer 只认 `www.` / `http(s)://` / 纯邮箱地址。遇到裸的
 * `mailto:foo@bar.baz` 或 `xmpp:foo@bar.baz/txt` 时，它的邮箱分支会从 `@` 左侧开始匹配，
 * 于是把协议前缀留在链接外、只把 `foo@bar.baz` 做成 `mailto:` 链接（实测）：
 *
 * ```text
 * 输入：mailto:foo@bar.baz
 * 现状：mailto:<a href="mailto:foo@bar.baz">foo@bar.baz</a>
 * 应为：<a href="mailto:foo@bar.baz">mailto:foo@bar.baz</a>
 *
 * 输入：xmpp:foo@bar.baz/txt
 * 现状：xmpp:<a href="mailto:foo@bar.baz">foo@bar.baz</a>/txt   ← 目的地还错成了 mailto:
 * 应为：<a href="xmpp:foo@bar.baz/txt">xmpp:foo@bar.baz/txt</a>
 * ```
 *
 * 这里挂一个**独立的 inline extension**（不改 marked 的 `url` 实现），只接管以
 * `mailto:` / `xmpp:` 开头的裸协议自动链接，规则对齐 GFM §6.9 的规范样例 #633–#635：
 *
 * - `mailto:`：协议 + 邮箱（`#633`，含末尾 `.` `-` `_` `/` 的边界）；
 * - `xmpp:`：协议 + 邮箱 + 可选 `/resource`（`#634`）；资源段之后再出现 `/` 即止（`#635`）。
 *
 * 目的地 = 链接文本本身（协议前缀已是完整 scheme，不再补 `mailto:`）。
 *
 * ## 与编辑区的边界
 *
 * 这里只产出**语法与目的地**（token 的 href / 文本）。编辑区能否点击打开由宿主的协议
 * 白名单（`isSafeLinkTarget`，只放行 http/https/mailto 与相对路径）单独决定 —— 本模块
 * 不放宽任何可打开协议，`xmpp:` 在编辑器里仍是「有链接语义但不可直接打开」。
 */

import type { MarkedExtension, TokenizerExtension } from "marked";

/** GFM §6.9 承认的协议（小写，与参考实现 cmark-gfm 的 `memcmp` 一致）。 */
const PROTOCOLS = ["mailto:", "xmpp:"] as const;

type Protocol = (typeof PROTOCOLS)[number];

/** 邮箱 local part 允许的字符（GFM §6.9：alphanumeric 或 `.` `-` `_` `+`）。 */
const EMAIL_LOCAL = /[A-Za-z0-9._+-]/;

/** 邮箱 domain 段允许的字符（GFM §6.9：alphanumeric 或 `-` `_`，用 `.` 分隔）。 */
const EMAIL_DOMAIN = /[A-Za-z0-9_-]/;

/** xmpp 资源段允许的字符（GFM §6.9：所有 alphanumeric，以及 `@` 与 `.`）。 */
const XMPP_RESOURCE = /[A-Za-z0-9@.]/;

/**
 * 协议前的边界判定：紧跟 ASCII 单词字符时**不**当作协议自动链接。
 *
 * 与 `@lezer/markdown` 的 `Autolink` 同一口径（`if (pos && /\w/.test(cx.text[pos - 1])) return -1`），
 * 这样 `xmailto:foo@bar.baz` 在两个引擎里都会退化成纯邮箱自动链接 `foo@bar.baz`，
 * 而不是一边链 `mailto:` 整段、一边只链邮箱。
 */
const WORD_CHAR = /[A-Za-z0-9_]/;

export interface ProtocolAutolinkMatch {
  readonly protocol: Protocol;
  /** 从协议前缀到邮箱（xmpp 含资源段）的完整链接文本；同时就是 href 目的地。 */
  readonly raw: string;
}

/**
 * 协议自动链接候选的扫描结果。
 *
 * `valid=false` 表示「协议 + 邮箱形状但不满足 GFM 的合法收尾」：它仍要占位（吃掉整段候选），
 * 否则落回 marked 内置 `url` 的邮箱分支会从 `@` 截断并回溯。
 */
interface ProtocolAutolinkScan {
  readonly protocol: Protocol;
  /** 候选在 `src` 里的结束位置（无效候选吃掉整个扫描段，含末尾的 `-` / `_` / `.`）。 */
  readonly end: number;
  readonly valid: boolean;
}

/** 共享扫描器：判定 `src` 开头的协议 + 邮箱候选及其范围。 */
function scanProtocolAutolink(src: string): ProtocolAutolinkScan | null {
  const protocol = PROTOCOLS.find((candidate) => src.startsWith(candidate));
  if (!protocol) {
    return null;
  }

  let pos = protocol.length;

  // 1) 邮箱 local part：至少一个字符，后接 `@`。
  const localStart = pos;
  while (pos < src.length && EMAIL_LOCAL.test(src[pos] ?? "")) {
    pos++;
  }
  if (pos === localStart || src[pos] !== "@") {
    return null;
  }

  // 2) 邮箱 domain：alphanumeric / `-` / `_`，用 `.` 分隔。
  pos++;
  const domainStart = pos;
  while (pos < src.length) {
    const char = src[pos] ?? "";
    if (char === "." || EMAIL_DOMAIN.test(char)) {
      pos++;
      continue;
    }
    break;
  }
  const candidateEnd = pos;

  // 3) 末尾只允许 `.` 且不计入地址（#633 `mailto:a.b-c_d@a.b.`）；`-` / `_` 结尾则整段无效。
  let end = candidateEnd;
  while (end > domainStart && src[end - 1] === ".") {
    end--;
  }
  const last = end > domainStart ? (src[end - 1] ?? "") : "";

  // 4) domain 至少有一个句点（GFM：There must be at least one period）。
  const valid =
    end > domainStart && last !== "-" && last !== "_" && src.slice(domainStart, end).includes(".");
  if (!valid) {
    return { protocol, end: candidateEnd, valid: false };
  }

  // 5) xmpp 才有的可选资源段：`/` + [alnum@.]+（#634）；再出现 `/` 即止（#635）。
  //    空的资源段（`xmpp:foo@bar.baz/`）不吞掉那个 `/`，与编辑区 lezer 的范围一致。
  if (protocol === "xmpp:" && src[end] === "/") {
    const resourceStart = end;
    let resourceEnd = end + 1;
    while (resourceEnd < src.length && XMPP_RESOURCE.test(src[resourceEnd] ?? "")) {
      resourceEnd++;
    }
    if (resourceEnd > resourceStart + 1) {
      // 资源段末尾连续的 `.` 按 GFM `autolink_delim` 不计入（与编辑器记录层同一规则）。
      while (resourceEnd > resourceStart + 1 && src[resourceEnd - 1] === ".") {
        resourceEnd--;
      }
      end = resourceEnd;
    }
  }

  return { protocol, end, valid: true };
}

/**
 * 判定 `src` 开头是否为一个合法的 GFM §6.9 协议自动链接，并返回其完整范围。
 *
 * @param src - 候选位置起始的剩余源码（必须**恰好**以 `mailto:` / `xmpp:` 开头）。
 * @returns 命中时的协议与完整原文；不命中（含无效收尾）返回 `null`。
 */
export function matchProtocolAutolink(src: string): ProtocolAutolinkMatch | null {
  const scan = scanProtocolAutolink(src);
  if (!scan?.valid) {
    return null;
  }
  return { protocol: scan.protocol, raw: src.slice(0, scan.end) };
}

/** 取当前 inline 输入里「前一个字符」：来自已产出 token 的 raw 末尾（markdown 的转义/语法已在那之前切好）。 */
function previousRawChar(tokens: readonly { readonly raw?: string }[]): string {
  const previous = tokens.at(-1);
  return previous?.raw ? previous.raw.slice(-1) : "";
}

/**
 * marked inline extension：把裸 `mailto:` / `xmpp:` 解析为完整范围的 `link` token。
 *
 * 这里只生成 token（语法 + 目的地），HTML 由既有的 `link` 渲染路径产出。
 */
export const gfmProtocolAutolinkExtension: MarkedExtension = {
  extensions: [
    {
      name: "gfm_protocol_autolink",
      level: "inline",
      start(src: string) {
        const mailto = src.indexOf("mailto:");
        const xmpp = src.indexOf("xmpp:");
        if (mailto < 0) {
          return xmpp;
        }
        if (xmpp < 0) {
          return mailto;
        }
        return Math.min(mailto, xmpp);
      },
      tokenizer(this: { lexer: { state: { inLink?: boolean } } }, src, tokens) {
        // marked 自身的 `url` tokenizer 同样只在 `!inLink` 时生效：显式链接 / 图片的文本里
        // 不得二次 linkify（否则产出嵌套 `<a>`）。
        if (this.lexer.state.inLink) {
          return undefined;
        }
        const scan = scanProtocolAutolink(src);
        if (!scan) {
          return undefined;
        }
        const raw = src.slice(0, scan.end);

        if (!scan.valid) {
          // 无效的协议候选整段按字面文本吃掉：若直接返回 undefined，marked 内置 `url` 的邮箱
          // 分支会从 `@` 起重新匹配并回溯，把 `mailto:user@host.com-` 截成
          // `user@host.co`（甚至给 `xmpp:` 配上一个 `mailto:` 目的地）。
          return { type: "text", raw, text: raw };
        }
        if (WORD_CHAR.test(previousRawChar(tokens as readonly { raw?: string }[]))) {
          return undefined;
        }
        return {
          type: "link",
          raw,
          href: raw,
          text: raw,
          tokens: [{ type: "text", raw, text: raw }],
        };
      },
    } satisfies TokenizerExtension,
  ],
};
