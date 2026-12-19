import { characterEntities } from "character-entities";

/**
 * CommonMark 字符引用解码（6.2「Entity and numeric character references」）。
 *
 * 语义要点（与规范示例 25–41 对齐）：
 * - 命名引用必须以 `;` 结尾，且必须是 HTML5 命名实体（`&copy` 无分号不解码）；
 * - 十进制 `&#` + 1–7 位数字 + `;`；十六进制 `&#x`/`&#X` + 1–6 位十六进制 + `;`；
 * - 数字越界（> U+10FFFF）、代理项（U+D800–U+DFFF）与 U+0000 一律替换为 U+FFFD；
 * - 名称无效、长度超限、缺分号的写法保持字面量（由调用方转义后输出为文本）。
 *
 * 调用边界由调用方负责：**只对语法判定后的语法角色调用一次**（普通文本、标题文本、
 * 链接目的地与 title、图片 alt 等）。代码块、代码跨度、反斜杠转义文本、原生 HTML
 * 与数学公式不得调用本函数，否则会把字面量当成引用解码。
 *
 * 实现约束：单次正则扫描 + 查表替换，不做逐字符切片或递归；命名实体表直接使用
 * `character-entities`（纯数据模块，无 DOM、无浏览器分支），并用 `Object.hasOwn`
 * 校验，避免 `&constructor;` / `&toString;` 之类命中原型链。
 */
const CHARACTER_REFERENCE = /&(?:#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/g;

const REPLACEMENT_CHARACTER = "\uFFFD";
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_START = 0xd800;
const SURROGATE_END = 0xdfff;

/** 数字引用按规范归一：0、越界与代理项都回退到 U+FFFD */
function normalizeCodePoint(codePoint: number): string {
  if (
    !Number.isFinite(codePoint) ||
    codePoint === 0 ||
    codePoint > MAX_CODE_POINT ||
    (codePoint >= SURROGATE_START && codePoint <= SURROGATE_END)
  ) {
    return REPLACEMENT_CHARACTER;
  }
  return String.fromCodePoint(codePoint);
}

function decodeReference(reference: string): string {
  // reference 形如 `&name;` / `&#123;` / `&#x1F;`（正则已保证以 `;` 结尾）
  const body = reference.slice(1, -1);

  if (body.startsWith("#")) {
    const isHex = body[1] === "x" || body[1] === "X";
    const digits = isHex ? body.slice(2) : body.slice(1);
    return normalizeCodePoint(Number.parseInt(digits, isHex ? 16 : 10));
  }

  if (Object.hasOwn(characterEntities, body)) {
    return characterEntities[body] as string;
  }
  // 名称不在 HTML5 实体表中：保持字面量，由调用方转义输出
  return reference;
}

/**
 * 解码一段文本里的全部字符引用（命名 / 十进制 / 十六进制）。
 * 只解码一次：`&amp;lt;` 得到 `&lt;`，不会继续解码成 `<`。
 */
export function decodeCharacterReferences(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
  return text.replace(CHARACTER_REFERENCE, decodeReference);
}
