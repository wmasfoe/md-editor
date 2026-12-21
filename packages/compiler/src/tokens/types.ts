/**
 * @md-editor/compiler 结构化 Token 定义体系
 * 提供类 AST 的不可变结构化数据流，供自定义渲染器、静态 HTML 发射器或第三方消费
 */

export type TokenType =
  | "heading"
  | "paragraph"
  | "code_block"
  | "blockquote"
  | "callout"
  | "math_block"
  | "table"
  | "list"
  | "list_item"
  | "thematic_break"
  | "html_block"
  | "text"
  | "bold"
  | "italic"
  | "strikethrough"
  | "highlight"
  | "inline_code"
  | "math_inline"
  | "link"
  | "image"
  | "br";

export interface BaseToken {
  type: TokenType;
  raw: string;
}

export interface HeadingToken extends BaseToken {
  type: "heading";
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  id: string;
  tokens?: InlineToken[];
}

export interface ParagraphToken extends BaseToken {
  type: "paragraph";
  text: string;
  tokens?: InlineToken[];
}

export interface CodeBlockToken extends BaseToken {
  type: "code_block";
  code: string;
  lang?: string;
  highlighted?: string;
}

export interface BlockquoteToken extends BaseToken {
  type: "blockquote";
  text: string;
  tokens?: StaticToken[];
}

export type CalloutType =
  "note" | "tip" | "important" | "warning" | "danger" | "caution" | "info" | string;

export interface CalloutToken extends BaseToken {
  type: "callout";
  calloutType: CalloutType;
  title: string;
  bodyText: string;
  tokens?: StaticToken[];
}

export interface MathBlockToken extends BaseToken {
  type: "math_block";
  math: string;
  renderedHtml?: string;
}

export interface TableCellToken {
  text: string;
  tokens?: InlineToken[];
  align?: "left" | "center" | "right" | null;
}

export interface TableToken extends BaseToken {
  type: "table";
  header: TableCellToken[];
  rows: TableCellToken[][];
}

export interface ListToken extends BaseToken {
  type: "list";
  ordered: boolean;
  start?: number;
  items: ListItemToken[];
}

export interface ListItemToken extends BaseToken {
  type: "list_item";
  task?: boolean;
  checked?: boolean;
  loose?: boolean;
  text: string;
  tokens?: StaticToken[];
}

export interface ThematicBreakToken extends BaseToken {
  type: "thematic_break";
}

export interface HtmlBlockToken extends BaseToken {
  type: "html_block";
  text: string;
}

/* Inline Tokens */

export interface TextToken extends BaseToken {
  type: "text";
  text: string;
}

export interface BoldToken extends BaseToken {
  type: "bold";
  text: string;
  tokens?: InlineToken[];
}

export interface ItalicToken extends BaseToken {
  type: "italic";
  text: string;
  tokens?: InlineToken[];
}

export interface StrikethroughToken extends BaseToken {
  type: "strikethrough";
  text: string;
  tokens?: InlineToken[];
}

export interface HighlightToken extends BaseToken {
  type: "highlight";
  text: string;
  tokens?: InlineToken[];
}

export interface InlineCodeToken extends BaseToken {
  type: "inline_code";
  code: string;
}

export interface MathInlineToken extends BaseToken {
  type: "math_inline";
  math: string;
  renderedHtml?: string;
}

export interface LinkToken extends BaseToken {
  type: "link";
  href: string;
  title?: string;
  /**
   * 原始目的地/标题源码（保留未反转义的反斜杠与字符引用，供发射器单遍解码）。
   * 自动链接不携带；`href`/`title` 仍是 marked 词法结果，保持既有 AST 契约。
   */
  rawHref?: string;
  rawTitle?: string;
  text: string;
  tokens?: InlineToken[];
  /**
   * 目的地与标签文本是否应按 Markdown 语义解码字符引用。
   * 显式/引用链接（`[a](/f&ouml;)`）为 `true`；自动链接（尖括号、裸 http(s)/ftp、
   * `www.`、裸 email）为 `false`，因为它们源码就是地址，`&amp;` 在地址里是字面量。
   * 缺省视为 `false`（兼容旧 AST）。
   */
  decodeEntities?: boolean;
}

export interface ImageToken extends BaseToken {
  type: "image";
  href: string;
  title?: string;
  alt?: string;
  /** 同 `LinkToken.rawHref` / `rawTitle`。 */
  rawHref?: string;
  rawTitle?: string;
  /** 同 `LinkToken.decodeEntities`。 */
  decodeEntities?: boolean;
}

/**
 * 语义硬换行（段内换行）。
 *
 * 来源：
 * - CommonMark 硬换行：行尾反斜杠或行尾两个及以上空格（marked 词法 `br`）；
 * - 已被解析为行内原始 HTML 的合法 `<br>` 标签（大小写、空白、自闭合、属性写法各异）。
 *
 * `raw` 保留原始源码写法；发射器只输出受控换行元素，不透传任何属性。
 */
export interface BrToken extends BaseToken {
  type: "br";
}

export type InlineToken =
  | TextToken
  | BoldToken
  | ItalicToken
  | StrikethroughToken
  | HighlightToken
  | InlineCodeToken
  | MathInlineToken
  | LinkToken
  | ImageToken
  | BrToken;

export type BlockToken =
  | HeadingToken
  | ParagraphToken
  | CodeBlockToken
  | BlockquoteToken
  | CalloutToken
  | MathBlockToken
  | TableToken
  | ListToken
  | ListItemToken
  | ThematicBreakToken
  | HtmlBlockToken;

export type StaticToken = BlockToken | InlineToken;

export interface CompileResult {
  readonly tokens: StaticToken[];
  readonly title: string;
  readonly frontmatterRaw?: string;
}
