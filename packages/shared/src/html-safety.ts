/**
 * @file html-safety.ts
 * @description HTML 安全白名单与协议判定的**唯一**事实来源（跨环境下纯字符串规则，无 DOM）。
 *
 * 原 M4-a 白名单（D5 定稿，评审记录 `docs/agent/design/m4_html_mdx_security_review.md` §5）
 * 此前只住在 `@md-editor/editor`，但**生产 HTML 导出**（`@md-editor/compiler`，headless、
 * 不得依赖编辑器）与编辑区投影必须执行同一套标签/属性/协议策略。复制一份清单必然漂移，
 * 因此实现上移到 `@md-editor/shared`，两侧都只消费这一份（`@md-editor/shared/html-safety`）。
 *
 * 不变量（`packages/editor/tests/markdown/html-sanitize.test.ts` 与
 * `packages/compiler/tests/raw-html-safety.test.ts` 双侧锁定）：
 * - `ALLOWED_HTML_ATTRS` 必须为 `ALLOWED_HTML_TAGS` 的每个标签登记属性——
 *   sanitize-html 对未登记 allowedAttributes 的白名单标签会放行全部属性（实测确认）；
 * - 危险标签（script/style/iframe/object/embed/xmp/table 系/form 系/svg/math 等）永不入表；
 * - 危险属性（class/id/style/srcdoc/width/height 与 `data-`/`on` 前缀）恒拒；
 * - 链接/图片协议按白名单判定，`javascript:`/`data:text/html`/`file:`/data-svg 恒拒。
 *
 * 任何调整必须同步上述两份清单断言（禁止只改常量不改测试）。
 */

/** 白名单标签（不含 table 系/form 系/iframe/object/embed/script/style/link/meta/svg/math/input/button/xmp） */
export const ALLOWED_HTML_TAGS = [
  "p",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "code",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "del",
  "sub",
  "sup",
  "small",
  "kbd",
  "mark",
] as const;

/** 拒绝属性（命中任一 → 已登记标签属性级剥离；exclusiveFilter 兜底整标签剔除） */
export const DENIED_HTML_ATTRS = ["class", "id", "style", "srcdoc", "width", "height"] as const;

/** 拒绝属性前缀（无条件硬拒） */
export const DENIED_HTML_ATTR_PREFIXES = ["data-", "on"] as const;

/** 白名单属性（按标签显式登记；逐标签，D5："a[href,title] / img[src,alt,title] / 其余仅 title"） */
export const ALLOWED_HTML_ATTRS: Readonly<Record<string, readonly string[]>> = {
  a: ["href", "title"],
  img: ["src", "alt", "title"],
  p: ["title"],
  div: ["title"],
  span: ["title"],
  h1: ["title"],
  h2: ["title"],
  h3: ["title"],
  h4: ["title"],
  h5: ["title"],
  h6: ["title"],
  blockquote: ["title"],
  pre: ["title"],
  code: ["title"],
  br: ["title"],
  hr: ["title"],
  ul: ["title"],
  ol: ["title"],
  li: ["title"],
  strong: ["title"],
  em: ["title"],
  b: ["title"],
  i: ["title"],
  u: ["title"],
  s: ["title"],
  del: ["title"],
  sub: ["title"],
  sup: ["title"],
  small: ["title"],
  kbd: ["title"],
  mark: ["title"],
};

/** 链接协议白名单（a[href]，scheme 不带冒号） */
export const ALLOWED_LINK_PROTOCOLS = ["http", "https", "mailto"] as const;

/** 图片协议白名单（img[src]，scheme 不带冒号；data: 单独走 isAllowedDataImage） */
export const ALLOWED_IMAGE_PROTOCOLS = ["http", "https", "asset"] as const;

/** 属性是否命中拒绝清单/拒绝前缀 */
export function isDeniedHtmlAttr(name: string): boolean {
  return (
    (DENIED_HTML_ATTRS as readonly string[]).includes(name) ||
    DENIED_HTML_ATTR_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/** 提取小写 scheme；无 scheme（相对路径/协议相对）返回 null */
function extractScheme(value: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(value.trim());
  return match ? match[1].toLowerCase() : null;
}

/**
 * 链接协议判定（http/https/mailto 白名单；javascript:/data:/file: 等拒绝）。
 * 无 scheme 值（相对路径/锚点/协议相对，如 "x.png"、"/a"、"/#t"）不具脚本执行面，放行
 * （与 sanitize-html 实测行为一致：无 scheme 的 src/href 不被 scheme 过滤剥离）。
 */
export function isAllowedLinkProtocol(value: string): boolean {
  const scheme = extractScheme(value);
  return scheme === null || (ALLOWED_LINK_PROTOCOLS as readonly string[]).includes(scheme);
}

/** data: 图片判定（data:image/* 放行，svg/xml 类拒绝——data:image/svg+xml 可携脚本载荷） */
export function isAllowedDataImage(value: string): boolean {
  return /^data:image\/(?!svg)/i.test(value.trim());
}

/** 图片 src 判定（无 scheme 放行；http/https/asset 白名单；data: 仅 data:image 非 svg） */
export function isAllowedImageSrc(value: string): boolean {
  const scheme = extractScheme(value);
  if (scheme === null) return true;
  if (scheme === "data") return isAllowedDataImage(value);
  return (ALLOWED_IMAGE_PROTOCOLS as readonly string[]).includes(scheme);
}

/**
 * 标签是否在白名单内（小写比较）。
 *
 * 用于"按标签判定"的消费方（编译器 raw HTML 重写、编辑区行内 HTML 投影）：
 * 这些地方没有 sanitize-html，但仍必须与 editor 的 D5 清单同源。
 */
export function isAllowedHtmlTag(name: string): boolean {
  return (ALLOWED_HTML_TAGS as readonly string[]).includes(name.toLowerCase());
}

/** 取某标签的白名单属性表（未知标签返回空表，调用方据此 fail-closed 剥离全部属性） */
export function allowedHtmlAttrsFor(name: string): readonly string[] {
  return ALLOWED_HTML_ATTRS[name.toLowerCase()] ?? [];
}

/**
 * raw HTML 属性值的处置结果：
 * - `keep`：保留该属性（值需转义后输出）；
 * - `drop`：丢掉该属性、保留标签（sanitize-html 的属性级剥离）；
 * - `drop-tag`：整标签剔除（`exclusiveFilter` 兜底）。
 */
export type SafeUrlAttributeDecision = "keep" | "drop" | "drop-tag";

/**
 * 还原浏览器/launder 在 scheme 判定前忽略的字符：控制字符、空格与 HTML 注释。
 *
 * 浏览器在解析 URL 前会删掉 tab/换行等控制字符（`java\tscript:` 仍是 `javascript:`），
 * sanitize-html 的 launder 也先做同样的清洗再判 scheme；复制此语义仅为了与编辑区
 * （`sanitize-html` + `allowProtocolRelative: false`）保持同一判定。
 */
function normalizeForSchemeCheck(value: string): string {
  let normalized = "";
  for (const character of value) {
    // 控制字符与空格（U+0000–U+0020）：浏览器解析 URL 前会把它们整体删掉。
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

/** 从已清洗的值里取 scheme（小写）；无 scheme 返回 null */
function normalizedScheme(value: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/iu.exec(value);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * 判定 `href` / `src` 属性值是否可保留（raw HTML 属性原文，或已解码的 Markdown 链接目的地）。
 *
 * 规则与编辑区实际执行的链路同规（`sanitize-html` + `launder`、以及
 * `link-interaction.ts` 的 `isSafeLinkTarget`）：
 * 1. 按 HTML 属性语义解码实体（带/不带分号的数字引用都解）；
 * 2. 去掉控制字符/空格/HTML 注释后再判 scheme（`java\tscript:`、`&#106;avascript:` 均拒）；
 * 3. 协议相对 URL（`//` 或 `/\`）拒绝（对应 `allowProtocolRelative: false`）；
 * 4. scheme 必须在白名单内；`img` 的 `data:` 再过一道 `isAllowedDataImage`，
 *    不满足者整标签剔除（对应编辑区 `exclusiveFilter` 对 `data:image/svg+xml` 的兜底）。
 */
export function decideSafeUrlAttribute(
  attrName: string,
  rawValue: string,
  decodeValue: (value: string) => string,
): SafeUrlAttributeDecision {
  const attr = attrName.toLowerCase();
  if (attr !== "href" && attr !== "src") return "keep";
  const normalized = normalizeForSchemeCheck(decodeValue(rawValue));
  if (/^[/\\]{2}/u.test(normalized)) return "drop";
  const scheme = normalizedScheme(normalized);
  if (attr === "href") {
    return scheme === null || (ALLOWED_LINK_PROTOCOLS as readonly string[]).includes(scheme)
      ? "keep"
      : "drop";
  }
  // img[src]
  if (scheme === null) return "keep";
  if (!(ALLOWED_IMAGE_PROTOCOLS as readonly string[]).includes(scheme) && scheme !== "data") {
    return "drop";
  }
  if (scheme === "data" && !isAllowedDataImage(normalized)) return "drop-tag";
  return "keep";
}
