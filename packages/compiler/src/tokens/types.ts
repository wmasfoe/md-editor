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
  | "br"
  | "inline_html";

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

/**
 * CommonMark / GFM 硬换行（行尾 `\` + 换行，或行尾两个以上空格 + 换行）。
 *
 * 只保留 token 身份和源写法 `raw`（`"\\\n"` / `"  \n"`）：下游需要区分
 * 「这里是一次真实换行」和「一段普通文本」，HTML 发射器据此输出 `<br />`。
 * 反斜杠与行尾空格都是**标记**，不属于可见文本：凡经本 token 运输的渲染路径
 * （`emitHtml` 与结构化消费者）都不得把它们当文本输出。
 * 已知例外：图片描述（`image.alt`）走 marked 的 `image.text`，**不经过** inline token，
 * 因此不在本契约范围内（既有行为，本轮未改）。
 */
export interface LineBreakToken extends BaseToken {
  type: "br";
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
  text: string;
  tokens?: InlineToken[];
}

export interface ImageToken extends BaseToken {
  type: "image";
  href: string;
  title?: string;
  alt?: string;
}

/**
 * 行内 raw HTML 标签（CommonMark §6.6）。
 *
 * 只保留源码 `raw`：安全归一化（GFM tagfilter + 白名单清洗，见 `html/raw-html.ts`）
 * 在**生产 HTML 发射时**统一执行，因此结构化消费者拿到的仍是作者原文，
 * 不会把安全策略腌进 AST。表格单元格不产出本 token（只允许无属性 `<br>`，
 * 由表格约定单独处理——见 `tokenizer.ts` 的 `TABLE_CELL_LINE_BREAK_TAG`）。
 */
export interface InlineHtmlToken extends BaseToken {
  type: "inline_html";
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
  | LineBreakToken
  | InlineHtmlToken;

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
