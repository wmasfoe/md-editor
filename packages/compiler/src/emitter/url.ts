/**
 * 链接目的地（href）的编码与 HTML 转义。
 *
 * CommonMark 要求把链接目的地按 URL 语义编码后再输出（示例 32、195、489、502、503、504、507）：
 * 非 ASCII、空格、`"` `\\` `` ` `` `<` `>` 等字符以百分号编码输出，而已有的 `%20` 不能二次编码。
 *
 * 与 `encodeURI` 的差异（必须保留，否则会改变既有链接语义）：
 * - 保留 `/ ? # : @ & = + $ , ;` 等 URL 结构字符原样输出；
 * - 保留 `! * ' ( )` 这些 `encodeURI` 会编码、但浏览器与 GitHub 都原样输出的字符；
 * - `%` 只有构成合法百分号转义（`%XX`）时保留，孤立 `%` 编码为 `%25`。
 *
 * **按 Unicode 码点遍历**（`for...of`）：emoji 等增补平面字符由代理对组成，
 * 逐 UTF-16 单元调用 `encodeURIComponent` 会抛 `URIError` 并中断整篇导出。
 * 未配对代理项不是合法标量值，统一退化为 U+FFFD 的百分号编码。
 */
const URI_SAFE = "!#$%&'()*+,-./:;=?@_~";

/** `%` 后跟两位十六进制即视为既有转义，保持不动 */
const EXISTING_PERCENT_ESCAPE = /^[0-9A-Fa-f]{2}$/;

/** 不参与 URL 编码的不透明地址（数据内联与 Blob）：改写成百分号形式会破坏资源 */
const OPAQUE_SRC_PREFIXES = ["data:", "blob:"];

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

  const characters = [...value];
  let out = "";
  for (let index = 0; index < characters.length; index += 1) {
    const char = characters[index] as string;

    if (char === "%") {
      const next = characters.slice(index + 1, index + 3).join("");
      if (EXISTING_PERCENT_ESCAPE.test(next)) {
        out += char + next;
        index += 2;
        continue;
      }
      out += "%25";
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
 * 只转义 HTML 属性上下文真正危险的三类字符（`&`、`"`、`'`、`<`、`>`），
 * **不**再对 `%` 或非 ASCII 做二次编码 —— 否则 `%20` 会变成 `%2520`。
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
