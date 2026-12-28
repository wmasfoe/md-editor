/**
 * @file range-visitor.ts
 * @description Lezer 语法树节点访问与范围记录创建（从 range-index 拆出的独立构建协作者）。
 */

import type { SyntaxNode } from "@lezer/common";
import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import type {
  MarkdownDirectiveMetadata,
  MarkdownGraphicalCodeBlockMetadata,
  MarkdownNodePolicy,
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  MarkdownRangeSegment,
  SourceRange,
  SyntaxPluginRegistry,
} from "@md-editor/plugin-sdk/syntax";
import { matchLineBreakLedHtmlBlock } from "./line-break-html-block.ts";
import { fingerprintSource, sourceRangesOverlap } from "./range-types.ts";
import type * as reference from "./reference-definition-sync.ts";
import { SOURCE_ONLY_HTML_BLOCK_POLICY } from "./node-policy.ts";
import { resolveAlertMetadata } from "./extractors/alert.ts";
import { createCodeBlockMetadata } from "./extractors/code-block.ts";
import { createTableBlockMetadata } from "./extractors/table.ts";
import {
  collectMarkerRanges,
  directChildren,
  freezeRecord,
  insertRecord,
  lineRangeForSource,
  metadataRole,
  nodeRange,
  resolveContentRange,
  touchesAny,
} from "./extractors/common.ts";

/**
 * 由合法换行标签引导的 HTMLBlock（独占一行的 `<br>`，或 `<br>\n普通正文`）。
 * 混合 HTML 块（后续还含其它标签）保持原 HTML 投影语义。
 */
function isSourceOnlyHtmlBlock(source: string, range: SourceRange, mdxActive: boolean): boolean {
  const raw = source.slice(range.from, range.to);
  // An MDX Callout that did not produce a component record must stay in source view.
  // Letting the HTML widget claim it would hide its attributes after sanitization.
  return (
    (mdxActive && /^\s*<Callout(?=[\s/>]|$)/u.test(raw)) || matchLineBreakLedHtmlBlock(raw) !== null
  );
}

/**
 * 递归遍历 AST 语法树节点并匹配策略生成范围记录。
 */
export function visitParserNode(
  node: SyntaxNode,
  source: string,
  frontmatter: FrontmatterSourceRange | null,
  coverage: MarkdownParseCoverage,
  includeRanges: readonly SourceRange[] | null,
  blockRange: SourceRange,
  output: MarkdownRangeRecord[],
  mdx: { readonly active: boolean; readonly skipRanges: readonly SourceRange[] },
  pass: reference.ReferenceBuildPass,
  pluginRegistry?: SyntaxPluginRegistry,
): void {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const childBlockRange = node.name === "Document" ? nodeRange(child) : blockRange;
    if (includeRanges && !touchesAny(nodeRange(child), includeRanges)) {
      continue;
    }
    // MDX 组件接管:<Callout> 等在 CM6 语法树中是 HTMLBlock/HTMLTag,
    // 若与 mdx-jsx 元素区间重叠,跳过(不产生 html record,避免双重投影)。
    if (child.name === "HTMLBlock" || child.name === "HTMLTag" || child.name === "CommentBlock") {
      const childRange = nodeRange(child);
      if (
        mdx.skipRanges.some((range) => childRange.from < range.to && range.from < childRange.to)
      ) {
        continue;
      }
    }
    if (!frontmatter || !sourceRangesOverlap(nodeRange(child), frontmatter.fullRange)) {
      const policy =
        child.name === "HTMLBlock" && isSourceOnlyHtmlBlock(source, nodeRange(child), mdx.active)
          ? SOURCE_ONLY_HTML_BLOCK_POLICY
          : pass.policyFor(child, source, childBlockRange, pluginRegistry);
      if (policy) {
        insertRecord(
          output,
          createParserRecord(child, childBlockRange, source, policy, coverage, pluginRegistry),
        );
        if (
          policy.renderPolicy === "deferred-raw" ||
          // 引用式链接的文字是**行内内容**：它的 HTMLTag / HardBreak 子节点必须继续被访问，
          // 否则 `[甲<br>乙][id]` 里的合法标签拿不到记录、投影与删除都不生效。
          // 其它 raw-fallback（真正的原子块）仍然截断。
          (policy.renderPolicy === "raw-fallback" && policy.kind !== "reference-link") ||
          policy.renderPolicy === "html-widget" ||
          // Tables claim a structured record but their cell content must not
          // be promoted to inline atom records. The same parse boundary
          // applies to deferred-code and html-widget blocks.
          policy.renderPolicy === "table-widget"
        ) {
          continue;
        }
      }
    }
    visitParserNode(
      child,
      source,
      frontmatter,
      coverage,
      includeRanges,
      childBlockRange,
      output,
      mdx,
      pass,
      pluginRegistry,
    );
  }
}

/**
 * 将匹配到策略的单个语法节点转换为 MarkdownRangeRecord。
 */
function createParserRecord(
  node: SyntaxNode,
  blockRange: SourceRange,
  source: string,
  policy: MarkdownNodePolicy,
  coverage: MarkdownParseCoverage,
  pluginRegistry?: SyntaxPluginRegistry,
): MarkdownRangeRecord {
  const fullRange = nodeRange(node);
  const children = directChildren(node);
  const markerRanges = collectMarkerRanges(node, children, policy);
  const customMetadata = pluginRegistry?.extractMetadata(node.name, node, source, children);
  const directive =
    (customMetadata?.directive as MarkdownDirectiveMetadata | undefined) ?? undefined;
  const alert = policy.kind === "quote" ? resolveAlertMetadata(node, source) : undefined;
  const contentRange =
    pluginRegistry?.resolveContentRange(node.name, node, source, children, markerRanges) ??
    resolveContentRange(node, children, markerRanges, policy, source);
  const parserCoverage = fullRange.to <= coverage.to ? "complete" : "partial";
  const codeBlock =
    node.name === "FencedCode" || node.name === "CodeBlock"
      ? createCodeBlockMetadata(node, children, source, parserCoverage)
      : undefined;
  const graphicalCodeBlock =
    (customMetadata?.graphicalCodeBlock as MarkdownGraphicalCodeBlockMetadata | undefined) ??
    undefined;
  const tableBlock =
    node.name === "Table" ? createTableBlockMetadata(node, children, source) : undefined;
  const segments: MarkdownRangeSegment[] = markerRanges.map((range) => ({
    ...range,
    role: "marker",
  }));
  if (contentRange) {
    segments.push({ ...contentRange, role: "content" });
  }
  for (const child of children) {
    const role = metadataRole(child.name);
    if (role) {
      segments.push({ ...nodeRange(child), role });
    }
  }
  const fingerprint = fingerprintSource(source.slice(fullRange.from, fullRange.to));
  return freezeRecord({
    id: `${policy.kind}:${fullRange.from}:${fullRange.to}:${fingerprint}`,
    kind: policy.kind,
    nodeName: node.name,
    fullRange,
    lineRange: lineRangeForSource(source, fullRange),
    blockRange,
    contentRange,
    markerRanges,
    segments,
    renderPolicy: policy.renderPolicy,
    editPolicy: policy.editPolicy,
    interactionPolicy: policy.interactionPolicy,
    priority: policy.priority,
    sourceFingerprint: fingerprint,
    parserCoverage,
    ...(codeBlock ? { codeBlock } : {}),
    ...(graphicalCodeBlock ? { graphicalCodeBlock } : {}),
    ...(tableBlock ? { tableBlock } : {}),
    ...(directive ? { directive } : {}),
    ...(alert ? { alert } : {}),
    ...(customMetadata ? { metadata: customMetadata } : {}),
  });
}
