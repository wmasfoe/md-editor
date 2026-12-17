/**
 * @file markdown-url.ts
 * @description Markdown 语法（`[..](..)` / `![..](..)` / 自动链接）的 URL 安全闸。
 *
 * 与 raw HTML 的 D5 白名单策略**不同**：
 * - raw HTML 属性走 `decideSafeUrlAttribute`（allowlist：http/https/mailto/asset…，拒协议相对）；
 * - Markdown 链接/图片是文档作者自己的语法，CommonMark / GFM 允许任意 URI 写法
 *   （`xmpp:`、`ftp:`、`tel:`、`sms:`、协议相对 `//cdn`、Windows 盘符 `C:/…` 等），导出必须保留
 *   这些标准 href/src。这里只挡**脚本能力 scheme**（`javascript:`/`vbscript:`）与非图片 `data:`
 *   （以及 `data:image/svg+xml`）：它们既可能被实体解码 `&#106;avascript:` 偷偷拼出，
 *   也可能直接写成可点击的危险链接。
 *
 * 判定前按浏览器口径清洗（去掉 U+0000–U+0020 控制字符/空格与 HTML 注释），与
 * `sanitize-html`/launder 和 `@md-editor/shared/html-safety` 的归一化一致；因此
 * `java\tscript:`、`&#106;avascript:` 都会被识别出来。
 */

const SCRIPT_CAPABLE_SCHEMES: ReadonlySet<string> = new Set(["javascript", "vbscript"]);

/** 去掉控制字符/空格与 HTML 注释（浏览器解析 URL 前会忽略这些）。 */
function normalizeForSchemeCheck(value: string): string {
  let normalized = "";
  for (const character of value) {
    if (character.codePointAt(0)! > 0x20) normalized += character;
  }
  for (;;) {
    const start = normalized.indexOf("<!--");
    if (start === -1) break;
    const end = normalized.indexOf("-->", start + 4);
    if (end === -1) break;
    normalized = normalized.slice(0, start) + normalized.slice(end + 3);
  }
  return normalized;
}

/** 取归一化后值的小写 scheme；没有 scheme 返回 null。 */
function normalizedScheme(value: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/iu.exec(normalizeForSchemeCheck(value));
  return match ? match[1]!.toLowerCase() : null;
}

/** Markdown 链接目的地是否可输出为 `href`（仅挡脚本/数据 scheme，保留 xmpp/ftp/tel/相对路径等）。 */
export function isSafeMarkdownLinkHref(href: string): boolean {
  const normalized = normalizeForSchemeCheck(href);
  const scheme = normalizedScheme(normalized);
  if (scheme === null) return true;
  if (SCRIPT_CAPABLE_SCHEMES.has(scheme)) return false;
  if (scheme === "data") return false;
  return true;
}

/**
 * Markdown 图片目的地是否可输出为 `src`。
 *
 * 保留 `http(s)`/`ftp`/`asset`/相对路径/协议相对/Windows 盘符（`C:/…`、`C:\…` 的 `c:`
 * 只是 scheme 形状，不是危险 scheme，必须保留给 `resolveImageDataUrl` 等解析器）；
 * `data:` 只放行 `data:image/*`（非 svg）。
 */
export function isSafeMarkdownImageSrc(src: string): boolean {
  const normalized = normalizeForSchemeCheck(src);
  const scheme = normalizedScheme(normalized);
  if (scheme === null) return true;
  if (SCRIPT_CAPABLE_SCHEMES.has(scheme)) return false;
  if (scheme === "data") return /^data:image\/(?!svg)/iu.test(normalized);
  return true;
}
