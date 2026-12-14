/**
 * @file link-entities.ts
 * @description 链接目的地 / 标题的实体解码（CommonMark 0.31.2 §2.5 + §6.3）。
 *
 * ## 为什么不能直接对 marked 产出的 `href` / `title` 再解一次实体
 *
 * marked 的词法层（`Tokenizer.link` / `def`）已经对目的地和标题做过**反斜杠转义**处理
 * （`\\([punct])` → 该标点），但没有处理实体引用。若在它的结果上再跑 `decodeMarkdownEntities`：
 *
 * - `[x](a\&amp;b)`：CommonMark 里 `\&` 是转义 → 字面 `&`，紧跟的 `amp;b` 不是实体，
 *   目的地应为 `a&amp;b`；marked 已把它变成 `a&amp;b`，再解码就错成 `a&b`（**二次解码**）。
 * - `[x](a\\&amp;b)`：`\\` 是转义的反斜杠 → 目的地 `a\&b`；marked 折叠成 `a\&amp;b`，
 *   我们已无法从结果区分 `\` 与 `\&` 的来源。
 * - 攻击面：`[x](javascript\&#58;alert(1))` —— 规范语义下目的地是字面 `javascript&#58;…`
 *   （无 scheme，非脚本 URL）；二次解码会把它变成 `javascript:`。
 *
 * ## 做法：回到源码片段的单趟扫描
 *
 * 用 marked 自己的规则正则取回**未处理**的目的地/标题原文，然后按 CommonMark 的顺序
 * 一趟扫完「反斜杠转义 → 实体引用」（见 `scanMarkdownLinkValue`）。扫描前先用
 * 「只去转义、不解码」的结果与 marked 的产物做一致性核对：对不上说明原文切片与 marked 的
 * 剪裁（括号平衡裁剪等）不一致，此时**不解码**、保留 marked 的结果（fail-safe，
 * 不引入二次解码，也不放宽任何协议限制）。
 *
 * ⚠️ 这里依赖 marked 的内部结构（`lexer.tokenizer.rules` / `tokenizer.link` /
 * `tokenizer.reflink` / `tokens.links` 上的 def 令牌），因此每个值都必须过一致性核对：
 * marked 升级导致内部结构变化时，核对失败 → 退回不解码，而不是产出错误值。
 */

import { decodeMarkdownEntities } from "@md-editor/shared/html-entities";
import type { MarkedExtension, Token, Tokens, TokensList } from "marked";

/** ASCII 标点（CommonMark §2.4 可作为反斜杠转义对象的 32 个字符）。 */
const ASCII_PUNCTUATION_PATTERN = /[\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E]/u;

/** marked 内部词法器形状（仅声明本模块用到的成员）。 */
interface MarkedTokenizerInternals {
  readonly rules: {
    readonly inline: { readonly link: RegExp };
    readonly block: { readonly def: RegExp };
  };
  link(src: string): Tokens.Link | Tokens.Image | undefined;
  reflink(
    src: string,
    links: Record<string, Pick<Tokens.Link, "href" | "title">>,
  ): Tokens.Link | Tokens.Image | Tokens.Text | undefined;
}

interface MarkedLexerInternals {
  readonly tokens: TokensList;
  readonly tokenizer: MarkedTokenizerInternals;
}

/**
 * 按 CommonMark 顺序一趟扫描链接目的地/标题原文。
 *
 * - `\` + ASCII 标点 → 该标点（字面，不再参与实体识别）；
 * - 其余片段交给 `decodeMarkdownEntities`（实体引用只解一次，未知实体原样）；
 * - `decodeEntities = false` 时只做转义处理，用于与 marked 的结果做一致性核对。
 */
function scanMarkdownLinkValue(raw: string, decodeEntities: boolean): string {
  let output = "";
  let segment = "";
  const flushSegment = (): void => {
    if (segment.length === 0) return;
    output += decodeEntities ? decodeMarkdownEntities(segment) : segment;
    segment = "";
  };
  let cursor = 0;
  while (cursor < raw.length) {
    const character = raw[cursor] ?? "";
    const next = raw[cursor + 1];
    if (character === "\\" && next !== undefined && ASCII_PUNCTUATION_PATTERN.test(next)) {
      flushSegment();
      output += next;
      cursor += 2;
      continue;
    }
    segment += character;
    cursor += 1;
  }
  flushSegment();
  return output;
}

/**
 * 在「与 marked 已处理结果一致」的前提下解码实体，否则原样返回 marked 的结果。
 *
 * @param raw - 语法树原文里的目的地 / 标题片段（未做转义与实体处理）
 * @param markedValue - marked 词法层给出的值（已去转义，实体保留原文）
 */
function decodeConsistentValue(raw: string, markedValue: string): string {
  if (!raw.includes("&") && !raw.includes("\\")) {
    return markedValue;
  }
  if (scanMarkdownLinkValue(raw, false) !== markedValue) {
    return markedValue;
  }
  return scanMarkdownLinkValue(raw, true);
}

/** 去掉尖括号包裹的目的地（`<a b>` → `a b`）。 */
function stripAngleDestination(value: string): string {
  return value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value;
}

/** 去掉标题的定界符（`"t"` / `'t'` / `(t)` → `t`）。 */
function stripTitleDelimiter(value: string): string {
  return value.length >= 2 ? value.slice(1, -1) : "";
}

function normalizeReferenceLabel(label: string): string {
  return label.replace(/\s+/gu, " ").toLowerCase();
}

/**
 * 从引用式链接/图片的原文里取出标签（`[text][label]` / `[text][]` / `[text]` 都取规范标签）。
 */
function referenceLabelFromRaw(raw: string): string | null {
  const body = raw.startsWith("![") ? raw.slice(1) : raw;
  if (!body.startsWith("[") || !body.endsWith("]")) {
    return null;
  }
  // 末尾括号组是显式标签（`[text][label]` / `[text][]`）；为空则是 shortcut 引用。
  const labelOpen = matchingOpenBracket(body, body.length - 1);
  if (labelOpen === null) {
    return null;
  }
  const explicit = body.slice(labelOpen + 1, body.length - 1);
  if (explicit.length > 0) {
    return normalizeReferenceLabel(explicit);
  }
  const textClose = matchingCloseBracket(body, 0);
  if (textClose === null) {
    return null;
  }
  return normalizeReferenceLabel(body.slice(1, textClose));
}

/** 为 `close` 处的 `]` 找到配对的 `[` 下标（跳过 `\\` 转义）。 */
function matchingOpenBracket(source: string, close: number): number | null {
  let depth = 0;
  for (let index = close; index >= 0; index -= 1) {
    if (isEscapedAt(source, index)) continue;
    const character = source[index];
    if (character === "]") depth += 1;
    else if (character === "[") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return null;
}

/** 为 `open` 处的 `[` 找到配对的 `]` 下标（跳过 `\\` 转义）。 */
function matchingCloseBracket(source: string, open: number): number | null {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (isEscapedAt(source, index)) continue;
    const character = source[index];
    if (character === "[") depth += 1;
    else if (character === "]") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return null;
}

/** `index` 处字符是否被其前面的奇数个反斜杠转义。 */
function isEscapedAt(source: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/**
 * 在块级令牌流里按标签找第一条链接定义（marked 只登记同名标签的第一次定义）。
 *
 * 定义可以写在 blockquote / 列表项里（合法 CommonMark 位置），marked 会把 `def` 令牌
 * 放在嵌套容器的 `tokens` / `items` 下 —— 必须递归查找，否则嵌套定义退回未解码原文。
 */
function findDefinition(tokens: TokensList | readonly Token[], label: string): Tokens.Def | null {
  const queue: Array<readonly Token[]> = [tokens];
  const seen = new Set<object>();
  while (queue.length > 0) {
    const list = queue.shift()!;
    for (const token of list) {
      if (!token || typeof token !== "object" || seen.has(token)) continue;
      seen.add(token);
      if (token.type === "def") {
        const definition = token as Tokens.Def;
        if (normalizeReferenceLabel(definition.tag ?? "") === label) {
          return definition;
        }
        continue;
      }
      const container = token as unknown as {
        tokens?: readonly Token[];
        items?: readonly Token[];
        header?: ReadonlyArray<{ tokens?: readonly Token[] }>;
        rows?: ReadonlyArray<ReadonlyArray<{ tokens?: readonly Token[] }>>;
      };
      if (Array.isArray(container.tokens)) queue.push(container.tokens);
      if (Array.isArray(container.items)) queue.push(container.items);
      if (Array.isArray(container.header)) {
        for (const cell of container.header) {
          if (Array.isArray(cell.tokens)) queue.push(cell.tokens);
        }
      }
      if (Array.isArray(container.rows)) {
        for (const row of container.rows) {
          for (const cell of row) {
            if (Array.isArray(cell.tokens)) queue.push(cell.tokens);
          }
        }
      }
    }
  }
  return null;
}

/**
 * 用一致性核对把链接/图片令牌的目的地与标题从原文重新解出（实体只解一次）。
 */
function decodeLinkTokenValues(
  token: Tokens.Link | Tokens.Image,
  rawDestination: string,
  rawTitle: string | null,
): void {
  token.href = decodeConsistentValue(rawDestination, token.href);
  if (rawTitle !== null && token.title) {
    token.title = decodeConsistentValue(rawTitle, token.title);
  }
}

/**
 * marked 扩展：把行内链接与引用式链接的目的地/标题按 CommonMark 做实体解码。
 *
 * 为什么挂在扩展而不是转换阶段：转义/实体的先后顺序只有看到**原文**才能判定，
 * 而令牌一旦离开词法器就只剩 marked 处理过的结果。
 */
export function createEntityAwareLinkExtension(): MarkedExtension {
  return {
    extensions: [
      {
        name: "entityAwareLink",
        level: "inline",
        tokenizer(src) {
          const lexer = this.lexer as unknown as MarkedLexerInternals;
          if (!src.startsWith("[") && !src.startsWith("![")) {
            return undefined;
          }
          const inline = lexer.tokenizer.link(src);
          if (inline) {
            decodeInlineLink(lexer, src, inline);
            return inline;
          }
          const reference = lexer.tokenizer.reflink(src, lexer.tokens.links);
          if (!reference || reference.type === "text") {
            // 未命中定义：交回 marked 内置路径，保持其文本合并行为不变。
            return undefined;
          }
          decodeReferenceLink(lexer, reference);
          return reference;
        },
      },
    ],
  };
}

function decodeInlineLink(
  lexer: MarkedLexerInternals,
  src: string,
  token: Tokens.Link | Tokens.Image,
): void {
  const match = lexer.tokenizer.rules.inline.link.exec(src);
  if (!match) return;
  const rawDestination = stripAngleDestination((match[2] ?? "").trim());
  const rawTitle = match[3] ? stripTitleDelimiter(match[3]) : null;
  decodeLinkTokenValues(token, rawDestination, rawTitle);
}

function decodeReferenceLink(lexer: MarkedLexerInternals, token: Tokens.Link | Tokens.Image): void {
  const label = referenceLabelFromRaw(token.raw);
  if (label === null) return;
  const definition = findDefinition(lexer.tokens, label);
  if (!definition) return;
  const match = lexer.tokenizer.rules.block.def.exec(definition.raw);
  if (!match) return;
  const rawDestination = stripAngleDestination((match[2] ?? "").trim());
  const rawTitle = match[3] ? stripTitleDelimiter(match[3]) : null;
  decodeLinkTokenValues(token, rawDestination, rawTitle);
}
