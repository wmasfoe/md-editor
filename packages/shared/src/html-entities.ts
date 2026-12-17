/**
 * @file html-entities.ts
 * @description CommonMark 0.31.2 §2.5「Entity and numeric character references」的**唯一**解码实现。
 *
 * 为什么单独一个包入口（`@md-editor/shared/html-entities`）：解码依赖完整的 HTML5 命名实体表
 * （约 2200 条，`entities` 的 decode 构建 ~55 KB 原始字节）。把表挂在主入口会让所有只用到
 * `ok/err`、`slugifyHeading` 等无关消费者承担这份字节；因此沿用 `./mdx` 的专用子入口方式，
 * 只有真正解码的调用方（编译器 tokenizer、编辑区实体投影）才加载它。
 *
 * 语义（逐条按 CommonMark）：
 * - **必须分号结尾**：`&copy`（无分号）是字面文本，不解码（CM #29）。
 * - 十进制数字最多 7 位、十六进制最多 6 位（`&#87654321;` / `&#abcdef0;` 保持字面，CM #28）。
 * - 命名实体形如 `&[A-Za-z][A-Za-z0-9]{1,31};`（CM #28/#30）。
 * - 未知实体原样保留（`&MadeUpEntity;` → 字面，CM #30）。
 * - 每个引用**只解一次**：`&amp;amp;` → `&amp;`（不是 `&`）。
 * - 数值引用的 U+0000 等按 HTML5 规则映射为 U+FFFD（`&#0;` → `�`，CM #26），
 *   这些细节由 `entities` 的 `decodeHTMLStrict` 提供（成熟实现，不自行实现表）。
 * - 反斜杠转义先于实体生效（`\&amp;` 是字面 `&amp;`）—— 这一点**不在本函数内**处理，
 *   由调用方在各自的语法语境里保证：本函数只对"已经确定是实体语境的文本片段"调用。
 */

import { decodeHTMLAttribute, decodeHTMLStrict } from "entities/decode";

/**
 * CommonMark 实体引用文法（spec §2.5）。
 *
 * 用 `/g` 扫描整段文本而不是整体交给 `decodeHTMLStrict`：后者会接受**无分号**的遗留写法
 * （如 `&amp` → `&`），那是 HTML5 解析器语义，不是 CommonMark。
 */
const MARKDOWN_ENTITY_PATTERN =
  /&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

/**
 * 解码一段 Markdown 文本里的全部合法实体引用（其余字符原样保留）。
 *
 * 只解码一次：替换回调对每个匹配独立解码，不会对解码产物再扫一遍。
 */
export function decodeMarkdownEntities(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
  return text.replace(MARKDOWN_ENTITY_PATTERN, (entity) => decodeHTMLStrict(entity));
}

/**
 * 按**浏览器解析 HTML 属性值**的语义解码实体（与 CommonMark 不同）。
 *
 * 用于 raw HTML 属性的安全判定：浏览器在属性值里接受的写法比 CommonMark 宽——
 * 数字引用可以不带分号（`&#106avascript:`）、带不带分号的遗留命名引用也能解（`&amp`）。
 * 攻击者正是用这些差异绕过 scheme 白名单，所以判定前必须用浏览器口径解码。
 * 输出用于人读展示时不要用它做权威语义（CommonMark 语义走 `decodeMarkdownEntities`）。
 */
export function decodeHtmlAttributeValue(value: string): string {
  if (!value.includes("&")) {
    return value;
  }
  return decodeHTMLAttribute(value);
}
