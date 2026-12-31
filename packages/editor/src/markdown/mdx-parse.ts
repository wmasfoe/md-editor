import type { Parser } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import type { fromMarkdown as FromMarkdownFn } from "mdast-util-from-markdown";
import type { mdxJsxFromMarkdown as MdxJsxFromMarkdownFn } from "mdast-util-mdx-jsx";
import type { mdxMd as MdxMdFn } from "micromark-extension-mdx-md";
import type { mdxJsx as MdxJsxMicromarkFn } from "micromark-extension-mdx-jsx";

import { findFrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import type { SourceRange } from "@md-editor/plugin-sdk/syntax";
import { getOptionalModule, loadMdxParser } from "../module-loader.ts";
import { findMdxExpressionEnd, quotedMdxSource } from "./mdx-expression-ranges.ts";
import { findMdxModuleEnd, hasMdxModuleStart } from "./mdx-module-ranges.ts";
import { collectVoidLineBreakRanges, neutralizeVoidLineBreaks } from "./mdx-void-break.ts";
import { sourceRangesOverlap } from "./range-types.ts";

/**
 * MDX 文法解析所需的重依赖。它们不在首屏静态图内：未就绪时
 * `parseMdxJsxElements` 返回空数组，对应块保持 `parserCoverage=partial`（既有降级语义），
 * 模块就绪后由宿主触发一次重解析。
 */
export interface MdxParserBundle {
  readonly fromMarkdown: typeof FromMarkdownFn;
  readonly mdxJsxFromMarkdown: typeof MdxJsxFromMarkdownFn;
  readonly mdxJsxMicromark: typeof MdxJsxMicromarkFn;
  readonly mdxMd: typeof MdxMdFn;
  readonly jsxParser: Parser;
}

export const MDX_PARSER_KEY = "mdx-parser";

/** Revalidate an isolated expression against the same grammar used by document extraction. */
export function hasCompleteMdxExpression(source: string): boolean {
  const parser = getOptionalModule<MdxParserBundle>(MDX_PARSER_KEY);
  return (
    parser !== undefined && findMdxExpressionEnd(parser.jsxParser, source, 0) === source.length
  );
}

/**
 * MDX JSX 元素(源码范围 + 属性 + children 边界)。
 * micromark 只解析 JSX 标签文法，不执行 JavaScript。表达式和无法确认
 * 静态属性的 Callout 保留源码。
 */
export interface MdxJsxAttribute {
  readonly name: string;
  readonly value: string;
}

export interface MdxCalloutLiteral {
  readonly name: "title" | "type";
  readonly value: string;
  readonly from: number;
  readonly to: number;
  readonly quote: '"' | "'";
}

export interface MdxJsxElement {
  /** 组件名(不含命名空间/泛型部分;无 acorn 模式只出现纯标识符) */
  readonly name: string;
  /** 整段 JSX 源码范围(含开/闭标签与 children) */
  readonly from: number;
  readonly to: number;
  readonly selfClosing: boolean;
  readonly attributes: readonly MdxJsxAttribute[];
  /** Exact value spans in the original source, excluding their quotes. */
  readonly calloutLiterals?: readonly MdxCalloutLiteral[];
  /** children 源码范围(开标签之后、闭标签之前);无 children 时为 -1 */
  readonly childrenFrom: number;
  readonly childrenTo: number;
  /** 嵌套子元素(递归,按源码顺序) */
  readonly children: readonly MdxJsxElement[];
  /** 恒为 undefined:无 acorn 模式不产生 estree,字段仅用于断言 */
  readonly estree?: unknown;
}

export interface MdxDocumentProjection {
  readonly elements: readonly MdxJsxElement[];
  readonly sourceOnlyCallouts: readonly SourceRange[];
  readonly codeRanges: readonly SourceRange[];
}

interface MdxAstPosition {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface MdxAstNode {
  type?: string;
  name?: string;
  position?: MdxAstPosition;
  attributes?: readonly {
    type?: string;
    name?: string;
    value?: unknown;
    position?: MdxAstPosition;
  }[];
  children?: readonly MdxAstNode[];
  data?: { estree?: unknown };
  value?: string;
}

/**
 * MDX 组件名判定:只接受大写开头的标识符。
 * 小写标签(<script>/<div>)是 HTML 元素,走 M4 HTML 路径,
 * 不进入组件白名单,避免 `<script>` 等被当作组件求值。
 */
const COMPONENT_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

/** children 文本是否整体是 JSX 表达式(形如 {…},无 acorn 模式下降级为字面文本) */
function isWholeExpressionText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 2 && trimmed.startsWith("{") && trimmed.endsWith("}");
}

function readCalloutLiteral(
  source: string,
  position: MdxAstPosition | undefined,
  name: MdxCalloutLiteral["name"],
  value: string,
): MdxCalloutLiteral | null {
  const start = position?.start?.offset;
  const end = position?.end?.offset;
  if (start === undefined || end === undefined) return null;
  const quote = source[end - 1];
  if (quote !== '"' && quote !== "'") return null;
  // mdast already validated the attribute grammar. Its span ends at the closing quote;
  // locate the first matching quote inside that same span, including multiline tags.
  const opening = source.indexOf(quote, start + name.length);
  if (opening < 0 || opening >= end - 1) return null;
  const from = opening + 1;
  const to = end - 1;
  // A physical newline can contain Markdown container prefixes inside the span.
  // Leave those literals in source view so an edit can never consume such prefixes.
  if (/[\r\n]/u.test(source.slice(from, to))) return null;
  return { name, value, from, to, quote };
}

function hasDynamicCalloutContent(node: MdxAstNode): boolean {
  if (node.type === "mdxFlowExpression" || node.type === "mdxTextExpression") return true;
  if (
    node.attributes?.some(
      (attribute) =>
        attribute.type !== "mdxJsxAttribute" ||
        (attribute.value !== null && typeof attribute.value !== "string"),
    )
  )
    return true;
  return node.children?.some(hasDynamicCalloutContent) ?? false;
}

function collectMdxCodeRanges(root: MdxAstNode, source: string, jsxParser: Parser): SourceRange[] {
  const ranges: SourceRange[] = [];
  let markdownTree: ReturnType<typeof lezerMarkdownParser.parse> | undefined;
  let coveredTo = findFrontmatterSourceRange(source)?.fullRange.to ?? 0;
  function visit(
    node: MdxAstNode,
    quoteDepth = 0,
    quoteEnd = source.length,
    followingBlock?: MdxAstNode | null,
  ): void {
    const to = node.position?.end?.offset;
    if (to !== undefined && to <= coveredTo) return;
    const from = node.position?.start?.offset;
    // Only document-level blocks can begin ESM. Setext may affect the provisional node type.
    if (
      followingBlock !== undefined &&
      (node.type === "paragraph" || node.type === "heading") &&
      from !== undefined &&
      from >= coveredTo &&
      to !== undefined &&
      hasMdxModuleStart(source.slice(from, to))
    ) {
      const nextFlowStart =
        followingBlock?.type === "mdxJsxFlowElement"
          ? followingBlock.position?.start?.offset
          : undefined;
      coveredTo = findMdxModuleEnd(jsxParser, source, from, to, nextFlowStart);
      ranges.push({ from, to: coveredTo });
    }
    if (node.type === "text" && from !== undefined && to !== undefined) {
      // The provisional tree finds prose, skipping code and quoted attributes.
      // A real expression can continue past the end of that text node.
      for (
        let start = source.indexOf("{", Math.max(from, coveredTo));
        start >= 0 && start < to;
        start = source.indexOf("{", Math.max(start + 1, coveredTo))
      ) {
        let escapeStart = start;
        while (escapeStart > from && source[escapeStart - 1] === "\\") escapeStart -= 1;
        if ((start - escapeStart) % 2 !== 0) continue;
        const offset = quoteDepth > 0 ? start : 0;
        const code =
          quoteDepth > 0
            ? quotedMdxSource(
                (markdownTree ??= lezerMarkdownParser.parse(source)),
                source,
                start,
                quoteEnd,
                quoteDepth,
              )
            : source;
        const end = findMdxExpressionEnd(jsxParser, code, start - offset);
        coveredTo = end < 0 ? source.length : end + offset;
        ranges.push({ from: start, to: coveredTo });
      }
    }
    if (node.type === "blockquote") {
      quoteDepth += 1;
      quoteEnd = to ?? quoteEnd;
    }
    const children = node.children ?? [];
    for (const [index, child] of children.entries()) {
      visit(child, quoteDepth, quoteEnd, node === root ? (children[index + 1] ?? null) : undefined);
    }
  }
  visit(root);
  return ranges;
}

/** 源码中的 JSX 组件元素列表(深度优先,块级 + 行内)。解析失败返回空数组。 */
export function parseMdxJsxElements(source: string): readonly MdxJsxElement[] {
  return parseMdxDocument(source)?.elements ?? [];
}

/** A missing or invalid syntax tree cannot authorize structured Callout projection. */
export function parseMdxDocument(source: string): MdxDocumentProjection | null {
  const parser = getOptionalModule<MdxParserBundle>(MDX_PARSER_KEY);
  // 解析器按需加载中：该块保持 partial（源码可见），就绪后重解析。
  if (!parser) {
    void loadMdxParser();
    return null;
  }
  let root = parseMdxRoot(parser, source);
  const hasCode = source.includes("{") || hasMdxModuleStart(source, true);
  // The provisional JSX parse can fail on an unmatched tag in JavaScript.
  // Plain Markdown can still locate expression openers and module starts in prose.
  const scanRoot = hasCode ? (root ?? parseMdxRoot(parser, source, false)) : null;
  let codeRanges = scanRoot ? collectMdxCodeRanges(scanRoot, source, parser.jsxParser) : [];
  const sourceOnlyCallouts: SourceRange[] = [];
  const withoutCodeTags = neutralizeCodeTags(source, codeRanges, sourceOnlyCallouts);
  if (!root || withoutCodeTags !== source) {
    const neutralized = neutralizeVoidLineBreaks(
      withoutCodeTags,
      collectVoidLineBreakRanges(withoutCodeTags),
    );
    if (neutralized === source) return null;
    const retry = parseMdxRoot(parser, neutralized);
    if (!retry) return null;
    // A recovered JSX tree may expose prose that was an opaque HTML block in plain Markdown.
    if (!root && hasCode) {
      codeRanges = codeRanges.concat(collectMdxCodeRanges(retry, source, parser.jsxParser));
    }
    root = retry;
  }
  const elements: MdxJsxElement[] = [];
  collect(root, elements, source, codeRanges, sourceOnlyCallouts);
  return { elements, sourceOnlyCallouts, codeRanges };
}

/** 单次 MDX 解析；失败(抛错)返回 `null`，由调用方决定是否重试或降级。 */
function parseMdxRoot(parser: MdxParserBundle, source: string, jsx = true): MdxAstNode | null {
  try {
    return parser.fromMarkdown(
      source,
      jsx
        ? {
            extensions: [parser.mdxJsxMicromark(), parser.mdxMd()],
            mdastExtensions: [parser.mdxJsxFromMarkdown()],
          }
        : undefined,
    ) as MdxAstNode;
  } catch {
    return null;
  }
}

/**
 * 防止 JavaScript 内的伪标签干扰 JSX 解析。替换保留原文的行结构和 UTF-16 偏移，
 * 解析出的坐标可直接用于读取原始源码。
 */
function neutralizeCodeTags(
  source: string,
  codeRanges: readonly SourceRange[],
  sourceOnlyCallouts: SourceRange[],
): string {
  let withoutCodeTags = "";
  let end = 0;
  for (const range of codeRanges) {
    const { from, to } = range;
    const code = source.slice(from, to);
    if (!/<\/?[\p{ID_Start}>]/u.test(code)) continue;
    if (/<\/?Callout(?=[\s/>]|$)/u.test(code)) sourceOnlyCallouts.push(range);
    withoutCodeTags += source.slice(end, from) + code.replaceAll("<", "x");
    end = to;
  }
  return withoutCodeTags + source.slice(end);
}

function collect(
  node: MdxAstNode,
  out: MdxJsxElement[],
  source: string,
  codeRanges: readonly SourceRange[],
  sourceOnlyCallouts?: SourceRange[],
): void {
  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
    const callout = node.name === "Callout";
    const from = node.position?.start?.offset;
    const to = node.position?.end?.offset;
    const range = callout && from !== undefined && to !== undefined ? { from, to } : null;
    const code = range && codeRanges.find((candidate) => sourceRangesOverlap(candidate, range));
    const element = code ? null : toElement(node, source, codeRanges);
    if (element) {
      out.push(element);
    } else if (callout) {
      // A source-only Callout must not have an inner component projected over its source.
      if (sourceOnlyCallouts && range) {
        sourceOnlyCallouts.push(
          code ? { from: Math.min(range.from, code.from), to: Math.max(range.to, code.to) } : range,
        );
      }
      return;
    }
  }
  for (const child of node.children ?? []) {
    collect(child, out, source, codeRanges, sourceOnlyCallouts);
  }
}

function toElement(
  node: MdxAstNode,
  source: string,
  codeRanges: readonly SourceRange[],
): MdxJsxElement | null {
  const name = node.name;
  const from = node.position?.start?.offset;
  const to = node.position?.end?.offset;
  // 仅大写开头的组件名进入白名单求值;小写标签(script/div 等)走 HTML 路径
  if (!name || !COMPONENT_NAME_PATTERN.test(name) || from === undefined || to === undefined) {
    return null;
  }
  // 普通 Markdown 里的合法换行标签（含 `<BR />` 这类大写写法）是 HTML 硬换行，
  // 不是 MDX 组件；交给编辑器换行投影与 Lezer HTML 路径处理。
  if (isLineBreakHtmlTag(source.slice(from, to))) {
    return null;
  }
  const callout =
    name === "Callout"
      ? { literals: new Array<MdxCalloutLiteral>(), names: new Set<string>() }
      : null;
  const attributes: MdxJsxAttribute[] = [];
  for (const attribute of node.attributes ?? []) {
    if (attribute.type !== "mdxJsxAttribute" || typeof attribute.name !== "string") {
      if (callout) return null;
      continue;
    }
    // 无 acorn 模式下字符串字面量是唯一可确定的值。表达式属性(值为
    // mdxJsxAttributeValueExpression 对象)无法求值——按 fail-closed 丢弃元素。
    if (typeof attribute.value !== "string") {
      return null;
    }
    if (callout) {
      if (callout.names.has(attribute.name)) return null;
      callout.names.add(attribute.name);
      if (attribute.name === "title" || attribute.name === "type") {
        const literal = readCalloutLiteral(
          source,
          attribute.position,
          attribute.name,
          attribute.value,
        );
        if (!literal) return null;
        callout.literals.push(literal);
      }
    }
    attributes.push({ name: attribute.name, value: attribute.value });
  }
  const children = (node.children ?? []).filter(
    (child) =>
      child.position?.start?.offset !== undefined && child.position?.end?.offset !== undefined,
  );
  // children 整体是表达式(<Callout>{expr}</Callout>)→ 无 acorn 下降级为
  // 字面文本,渲染无意义,按 fail-closed 丢弃元素保持源码。
  if (
    children.some((child) =>
      callout
        ? hasDynamicCalloutContent(child)
        : child.type === "text" && isWholeExpressionText(child.value ?? ""),
    )
  ) {
    return null;
  }
  const childrenFrom = children[0]?.position?.start?.offset ?? -1;
  const lastChild = children[children.length - 1];
  const childrenTo = lastChild?.position?.end?.offset ?? -1;
  const childElements: MdxJsxElement[] = [];
  for (const child of children) {
    collect(child, childElements, source, codeRanges);
  }
  return {
    name,
    from,
    to,
    selfClosing: children.length === 0,
    attributes,
    ...(callout ? { calloutLiterals: callout.literals } : {}),
    childrenFrom,
    childrenTo,
    children: childElements,
  };
}
