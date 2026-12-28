import type { fromMarkdown as FromMarkdownFn } from "mdast-util-from-markdown";
import type { mdxJsxFromMarkdown as MdxJsxFromMarkdownFn } from "mdast-util-mdx-jsx";
import type { mdxMd as MdxMdFn } from "micromark-extension-mdx-md";
import type { mdxJsx as MdxJsxMicromarkFn } from "micromark-extension-mdx-jsx";

import { isLineBreakHtmlTag } from "@md-editor/shared/internals";
import { getOptionalModule } from "../module-loader.ts";
import { collectVoidLineBreakRanges, neutralizeVoidLineBreaks } from "./mdx-void-break.ts";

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
}

export const MDX_PARSER_KEY = "mdx-parser";

/**
 * MDX JSX 元素(源码范围 + 属性 + children 边界)。
 * 解析来自 micromark 无 acorn 模式:JSX 标签纯文法解析,不执行/解析
 * JavaScript 表达式。含表达式、事件属性、import/export 的输入会整体
 * 降级为普通文本(见 G005 攻击向量 A1-A6),非法嵌套抛错被捕获返回空。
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

function hasDynamicCalloutContent(node: MdxAstNode, source: string): boolean {
  if (node.type === "mdxFlowExpression" || node.type === "mdxTextExpression") return true;
  if (
    node.attributes?.some(
      (attribute) =>
        attribute.type !== "mdxJsxAttribute" ||
        (attribute.value !== null && typeof attribute.value !== "string"),
    )
  )
    return true;
  if (node.type === "text") {
    const from = node.position?.start?.offset;
    const to = node.position?.end?.offset;
    // Without the expression grammar, MDX leaves expression bodies in text nodes.
    // Check raw text so escaped or entity-encoded braces remain ordinary prose.
    if (
      from !== undefined &&
      to !== undefined &&
      /(?:^|[^\\])(?:\\\\)*\{/u.test(source.slice(from, to))
    ) {
      return true;
    }
  }
  return node.children?.some((child) => hasDynamicCalloutContent(child, source)) ?? false;
}

/** 源码中的 JSX 组件元素列表(深度优先,块级 + 行内)。解析失败返回空数组。 */
export function parseMdxJsxElements(source: string): readonly MdxJsxElement[] {
  const parser = getOptionalModule<MdxParserBundle>(MDX_PARSER_KEY);
  // 解析器按需加载中：该块保持 partial（源码可见），就绪后重解析。
  if (!parser) return [];
  const root = parseMdxRoot(parser, source);
  if (!root) {
    // 整文解析失败：只有在能**确认**存在合法非自闭合换行标签时才做一次有界重试。
    // 其余语法错误(未闭合组件、非法属性、表达式等)保持原有 fail-closed 语义。
    const retryRoot = parseMdxRootAfterVoidBreakRetry(parser, source);
    if (!retryRoot) return [];
    return collectElements(retryRoot, source);
  }
  return collectElements(root, source);
}

/** 单次 MDX 解析；失败(抛错)返回 `null`，由调用方决定是否重试或降级。 */
function parseMdxRoot(parser: MdxParserBundle, source: string): MdxAstNode | null {
  try {
    return parser.fromMarkdown(source, {
      extensions: [parser.mdxJsxMicromark(), parser.mdxMd()],
      mdastExtensions: [parser.mdxJsxFromMarkdown()],
    }) as MdxAstNode;
  } catch {
    return null;
  }
}

/**
 * 有界重试：把已确认的合法非自闭合换行标签等长中和后**只再解析一次**。
 *
 * 重试文本与原文字节长度、行结构、UTF-16 偏移完全一致，因此解析产物里的 position
 * 可以按原坐标直接回填；提取内容时仍从**原始** source 取值，占位字符不会外泄。
 * 中和范围为空时不做第二次解析，保持「无证据不重试」。
 */
function parseMdxRootAfterVoidBreakRetry(
  parser: MdxParserBundle,
  source: string,
): MdxAstNode | null {
  const ranges = collectVoidLineBreakRanges(source);
  if (ranges.length === 0) return null;
  const neutralized = neutralizeVoidLineBreaks(source, ranges);
  if (neutralized === source) return null;
  return parseMdxRoot(parser, neutralized);
}

function collectElements(root: MdxAstNode, source: string): readonly MdxJsxElement[] {
  const elements: MdxJsxElement[] = [];
  collect(root, elements, source);
  return elements;
}

function collect(node: MdxAstNode, out: MdxJsxElement[], source: string): void {
  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
    const element = toElement(node, source);
    if (element) {
      out.push(element);
    } else if (node.name === "Callout") {
      // A source-only Callout must not have an inner component projected over its source.
      return;
    }
  }
  for (const child of node.children ?? []) {
    collect(child, out, source);
  }
}

function toElement(node: MdxAstNode, source: string): MdxJsxElement | null {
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
        ? hasDynamicCalloutContent(child, source)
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
    collect(child, childElements, source);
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
