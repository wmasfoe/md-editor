/**
 * 链接目的地（href）的编码与 HTML 转义。
 *
 * CommonMark 要求把链接目的地按 URL 语义编码后再输出（示例 32、195、489、502、503、504、507）：
 * 非 ASCII、空格、`"` `\\` `` ` `` `<` `>` 等字符以百分号编码输出，而已有的 `%20` 不能二次编码。
 *
 * 三个必须保住的行为：
 * - 按码点遍历（`for...of`）：emoji 由代理对组成，逐 UTF-16 单元调用 `encodeURIComponent`
 *   会抛 `URIError` 并中断整篇导出；未配对代理项退化为 U+FFFD。
 * - IPv6 字面量主机的方括号（`http://[::1]:1420/`）是 URL 语法的一部分，必须原样保留，
 *   否则 `URL` 从可解析变成不可解析。只按最小规则识别 authority 主机边界，
 *   不写完整 URI 解析器，也不依赖浏览器 `URL` 全局（Quick Look 的 JavaScriptCore 没有）。
 * - `%` 只在构成合法转义（`%XX`）时保留，孤立 `%` 编码为 `%25`。
 */
const URI_SAFE = "!#$%&'()*+,-./:;=?@_~";

/** `%` 后跟两位十六进制即视为既有转义，保持不动 */
const EXISTING_PERCENT_ESCAPE = /^[0-9A-Fa-f]{2}$/;

/** 不参与 URL 编码的不透明地址（数据内联与 Blob）：改写成百分号形式会破坏资源 */
const OPAQUE_SRC_PREFIXES = ["data:", "blob:"];

/** 带协议的地址：`scheme:` 后可能是 `//authority`，也可能是 `javascript:` 这类不可解析形式 */
const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * 找出 authority 中 IPv6 字面量方括号的范围（`[` 到 `]`，含两端）。
 *
 * 只在 `scheme://` 与协议相对 `//` 之后的 authority 段内查找，且要求 `[` 是
 * 主机起始字符（紧跟在 `//` 或 userinfo 的 `@` 之后）。这样
 * `http://example.com/a[b]`、查询串里的方括号等都不受影响。
 */
function findIpv6HostRange(value: string): readonly [number, number] | null {
  let authorityStart = 0;
  if (value.startsWith("//")) {
    authorityStart = 2;
  } else {
    const scheme = SCHEME_PREFIX.exec(value);
    if (!scheme) return null;
    const afterScheme = scheme[0].length;
    if (!value.startsWith("//", afterScheme)) return null;
    authorityStart = afterScheme + 2;
  }

  const authorityEnd = value.slice(authorityStart).search(/[/?#]/);
  const end = authorityEnd === -1 ? value.length : authorityStart + authorityEnd;
  const authority = value.slice(authorityStart, end);

  // 主机前可能有 userinfo：取最后一个 `@` 之后才是主机
  const hostStart = authority.lastIndexOf("@") + 1;
  if (authority[hostStart] !== "[") return null;

  const closing = authority.indexOf("]", hostStart);
  if (closing === -1) return null;

  return [authorityStart + hostStart, authorityStart + closing];
}

function isLoneSurrogate(codePoint: number): boolean {
  return codePoint >= 0xd800 && codePoint <= 0xdfff;
}

/**
 * 对链接目的地做一次 URL 编码（不重复编码既有 `%XX`，按码点安全处理增补平面字符）。
 */
export function encodeLinkDestination(value: string): string {
  if (!value) {
    return value;
  }
  const lower = value.toLowerCase();
  if (OPAQUE_SRC_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return value;
  }

  const ipv6Host = findIpv6HostRange(value);
  let out = "";
  let offset = 0;
  // 按码点遍历，同时用 `offset` 跟踪 UTF-16 位置以对比 IPv6 主机范围；
  // `%` 处直接看原字符串后两位，不跳过、不切片。
  for (const char of value) {
    const at = offset;
    offset += char.length;

    // IPv6 主机范围内不编码（实际只有方括号需要豁免，内部字符本身在 URI_SAFE 内）
    if (ipv6Host && at >= ipv6Host[0] && at <= ipv6Host[1]) {
      out += char;
      continue;
    }

    if (char === "%") {
      // 合法转义只输出 `%`，后两位十六进制字符随循环照常输出
      out += EXISTING_PERCENT_ESCAPE.test(value.slice(at + 1, at + 3)) ? "%" : "%25";
      continue;
    }

    if (URI_SAFE.includes(char)) {
      out += char;
      continue;
    }

    const codePoint = char.codePointAt(0) as number;
    if (isLoneSurrogate(codePoint)) {
      out += "%EF%BF%BD";
      continue;
    }
    // 其余字符（含中文、emoji、空格、引号、反斜杠、反引号）统一百分号编码
    out += encodeURIComponent(char);
  }
  return out;
}

/**
 * 把已编码的目的地安全地放进 HTML 属性值。
 *
 * 只转义属性上下文真正危险的字符，不再对 `%` 或非 ASCII 做二次编码（否则 `%20` 变 `%2520`）。
 */
export function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 解码字符引用后是否**新引入**了可执行协议。
 *
 * 字符引用本身是文本语义，但 `&#106;avascript:` 解码后会变成真正的脚本协议。
 * 这类「源码里看不见、解码后才出现」的协议一律不放行，避免把实体变成危险链接；
 * 原本就显式写出的 `javascript:` 不受影响（保持改动前的行为）。
 */
const DANGEROUS_PROTOCOLS = ["javascript:", "vbscript:", "data:"];

export function introducesDangerousProtocol(decoded: string, raw: string): boolean {
  const normalizedDecoded = decoded.trim().toLowerCase();
  const normalizedRaw = raw.trim().toLowerCase();
  return DANGEROUS_PROTOCOLS.some(
    (protocol) => normalizedDecoded.startsWith(protocol) && !normalizedRaw.startsWith(protocol),
  );
}
