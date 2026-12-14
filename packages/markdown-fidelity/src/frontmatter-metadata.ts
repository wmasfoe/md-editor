/**
 * @file frontmatter-metadata.ts
 * @description Frontmatter 的**语义判定**（渲染 / 导出 / 编辑器共用的专用入口）。
 *
 * 与 `frontmatter-range.ts` 的原始围栏范围契约分层：
 * - 原始契约只回答「文档头是否有 `---` 围栏、范围在哪」；
 * - 本模块用与编辑器相同的 `@lezer/yaml` 解析器回答「这是不是可用的 YAML 元数据」：
 *   只有**闭合、YAML 无语法错误、顶层是映射（Block/Flow Mapping）且至少有一个非空键**
 *   时才判定为 `metadata` —— 静态元数据（编辑器折叠、导出剥离）。
 *   - `invalid`：闭合且存在显式 key，但 YAML 有语法错误 → 编辑器保留源码 + 诊断，导出按
 *     Markdown 原文留下；
 *   - `unterminated`：未闭合但存在显式 key 的 YAML 元数据意图 → 编辑器保留未闭合诊断，
 *     导出同样按原文留下；
 *   - `not-metadata`：文首 `---` 只是普通 Markdown（如分隔线 + Setext 标题、标题/正文、
 *     序列、标量、空键映射等），不得吞掉后续 Markdown；
 *   - `none`：文档不以 `---` 围栏候选开头。
 *
 * 该模块为公开子入口 `@md-editor/markdown-fidelity/frontmatter`；编辑器诊断与
 * compiler 导出都只经由此入口复用同一个 YAML 解析与判定实现。
 */

import { parser as yamlParser } from "@lezer/yaml";
import { findFrontmatterSourceRange, type FrontmatterSourceRange } from "./frontmatter-range.ts";

/** 渲染 / 导出口径下的 frontmatter 语义状态。 */
export type FrontmatterMetadataStatus =
  "none" | "metadata" | "invalid" | "unterminated" | "not-metadata";

/** YAML 语法错误（范围相对 frontmatter content 起点）。 */
export interface FrontmatterYamlDiagnostic {
  readonly code: "yaml-parse-error";
  readonly from: number;
  readonly to: number;
  readonly severity: "error";
}

/** YAML 词法标记种类（编辑器高亮使用）。 */
export type FrontmatterYamlTokenKind = "alias" | "anchor" | "comment" | "key" | "scalar" | "string";

/** 单个 YAML 语法标记范围（相对 frontmatter content 起点）。 */
export interface FrontmatterYamlToken {
  readonly kind: FrontmatterYamlTokenKind;
  readonly from: number;
  readonly to: number;
}

/** frontmatter content 的 YAML 解析结果（范围均相对 content 起点）。 */
export interface FrontmatterYamlContentAnalysis {
  readonly hasExplicitKey: boolean;
  readonly isKeyedMapping: boolean;
  readonly diagnostics: readonly FrontmatterYamlDiagnostic[];
  readonly tokens: readonly FrontmatterYamlToken[];
}

/** 语义判定结果：状态、原始围栏范围与解析分析。 */
export interface FrontmatterMetadataResolution {
  readonly status: FrontmatterMetadataStatus;
  readonly range: FrontmatterSourceRange | null;
  readonly hasExplicitKey: boolean;
  readonly diagnostics: readonly FrontmatterYamlDiagnostic[];
}

type YamlTree = ReturnType<typeof yamlParser.parse>;
type YamlNode = YamlTree["topNode"];

/**
 * 解析 frontmatter content 的 YAML：语法错误、显式 key 证据、顶层映射判定与高亮 token。
 *
 * 仅编辑器高亮 / 诊断适配层需要 tokens；状态判定走下面的核心路径，不收集也不排序 token。
 */
export function analyzeFrontmatterYamlContent(content: string): FrontmatterYamlContentAnalysis {
  const tree = yamlParser.parse(content);
  const core = inspectYamlTree(tree, content);
  return Object.freeze({
    ...core,
    tokens: collectYamlTokens(tree),
  });
}

/** 语义判定只需要状态证据与错误诊断，不构造高亮 token（每次按键的增量路径使用）。 */
function inspectYamlTree(
  tree: YamlTree,
  content: string,
): {
  hasExplicitKey: boolean;
  isKeyedMapping: boolean;
  diagnostics: readonly FrontmatterYamlDiagnostic[];
} {
  const { hasExplicitKey, isKeyedMapping } = inspectMapping(tree, content);
  return {
    hasExplicitKey,
    isKeyedMapping,
    diagnostics: freezeDiagnostics(collectYamlDiagnostics(tree, content)),
  };
}

/**
 * 快速否定：不存在任何 YAML 显式键候选行时，不解析整篇 YAML。
 *
 * 显式键 / keyed 映射必然出现「行首 key 后跟 `:` 且 `:` 后为空白 / 行尾」（或复杂键
 * `? `、或流式映射 `{...}` 内含冒号）。`---\nFoo\n---`、`---\n# Heading`、
 * 未闭合的普通正文（如 `---\n# Heading\n…`）因此不会整篇跑 `@lezer/yaml`。
 * 该判定只用于「跳过」：命中时仍交给 YAML 解析器给出权威结论。
 */
function mayCarryExplicitKey(content: string): boolean {
  if (
    /^[ \t]*(?:\?(?:[ \t]|$)|(?:["'][^"'\n]*["']|[^\s#][^:\n]*?)[ \t]*:(?=[ \t]|$))/mu.test(content)
  ) {
    return true;
  }
  // 流式映射 `{"a": 1}` 的 key 不在行首。
  return content.trimStart().startsWith("{") && content.includes(":");
}

/**
 * 语义判定：给定完整 Markdown 文档，返回 frontmatter 状态与原始范围。
 */
export function resolveFrontmatterMetadata(markdown: string): FrontmatterMetadataResolution {
  const range = findFrontmatterSourceRange(markdown);
  if (!range) {
    return Object.freeze({
      status: "none",
      range: null,
      hasExplicitKey: false,
      diagnostics: Object.freeze([]),
    });
  }

  if (!mayCarryExplicitKey(range.content)) {
    return Object.freeze({
      status: "not-metadata",
      range,
      hasExplicitKey: false,
      diagnostics: Object.freeze([]),
    });
  }

  // 状态判定不收集高亮 token：只解析一次树并计算映射 / 显式 key / 错误诊断。
  const analysis = inspectYamlTree(yamlParser.parse(range.content), range.content);
  const status = classifyFrontmatter(range, analysis);
  return Object.freeze({
    status,
    range,
    hasExplicitKey: analysis.hasExplicitKey,
    diagnostics: analysis.diagnostics,
  });
}

/** 是否是可作为静态元数据折叠 / 剥离的有效 YAML 元数据 frontmatter。 */
export function isFrontmatterMetadata(markdown: string): boolean {
  return resolveFrontmatterMetadata(markdown).status === "metadata";
}

function classifyFrontmatter(
  range: FrontmatterSourceRange,
  analysis: Pick<
    FrontmatterYamlContentAnalysis,
    "hasExplicitKey" | "isKeyedMapping" | "diagnostics"
  >,
): FrontmatterMetadataStatus {
  if (range.status === "unterminated") {
    // 未闭合但带显式 key：保留编辑器「未闭合 YAML」诊断交互；否则只是普通 Markdown。
    return analysis.hasExplicitKey ? "unterminated" : "not-metadata";
  }
  if (analysis.diagnostics.length === 0 && analysis.isKeyedMapping) {
    return "metadata";
  }
  // 闭合且带显式 key 的语法错误：编辑器继续显示诊断，导出按 Markdown 留下原文。
  if (analysis.hasExplicitKey && analysis.diagnostics.length > 0) {
    return "invalid";
  }
  // 其余（无显式 key 的分隔线 / 纯标量 / 序列 / 空键映射 / 合法但非顶层映射）按 Markdown。
  return "not-metadata";
}

function inspectMapping(
  tree: YamlTree,
  content: string,
): { hasExplicitKey: boolean; isKeyedMapping: boolean } {
  let hasExplicitKey = false;
  let isKeyedMapping = false;

  const visit = (node: YamlNode): void => {
    if (node.name === "Document") {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name === "BlockMapping" || child.name === "FlowMapping") {
          if (mappingHasExplicitKey(child, content)) {
            isKeyedMapping = true;
            hasExplicitKey = true;
          }
          visit(child);
          continue;
        }
        visit(child);
      }
      return;
    }
    if (node.name === "Pair" && pairHasExplicitKey(node, content)) {
      hasExplicitKey = true;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };

  visit(tree.topNode);
  return { hasExplicitKey, isKeyedMapping };
}

function mappingHasExplicitKey(mapping: YamlNode, content: string): boolean {
  for (let child = mapping.firstChild; child; child = child.nextSibling) {
    if (child.name === "Pair" && pairHasExplicitKey(child, content)) {
      return true;
    }
  }
  return false;
}

function pairHasExplicitKey(pair: YamlNode, content: string): boolean {
  for (let child = pair.firstChild; child; child = child.nextSibling) {
    if (child.name !== "Key") continue;
    if (!keyTextIsNonEmpty(content.slice(child.from, child.to))) return false;
    // 必须真有映射分隔符 `:`（错误恢复会把未闭合的流式内容合成为 Pair(Key, ⚠)，
    // 例如 `[unclosed` 会带一个无冒号的伪 Key，不能当成显式键证据）。
    return content.slice(child.to, pair.to).includes(":");
  }
  return false;
}

function keyTextIsNonEmpty(rawKey: string): boolean {
  let key = rawKey.trim();
  if (
    key.length >= 2 &&
    ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'")))
  ) {
    key = key.slice(1, -1).trim();
  }
  return key.length > 0;
}

function collectYamlDiagnostics(tree: YamlTree, content: string): FrontmatterYamlDiagnostic[] {
  const rawErrors: { from: number; to: number }[] = [];
  const cursor = tree.cursor();
  do {
    if (cursor.type.isError) {
      rawErrors.push({ from: cursor.from, to: cursor.to });
    }
  } while (cursor.next());

  const diagnostics: FrontmatterYamlDiagnostic[] = [];
  const seen = new Set<string>();
  for (const error of rawErrors) {
    const diagnostic = clampYamlError(error.from, error.to, content);
    const key = `${diagnostic.from}:${diagnostic.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    diagnostics.push(diagnostic);
  }
  return diagnostics;
}

function clampYamlError(
  relativeFrom: number,
  relativeTo: number,
  content: string,
): FrontmatterYamlDiagnostic {
  const contentLength = content.length;
  let from = Math.min(Math.max(relativeFrom, 0), contentLength);
  let to = Math.min(Math.max(relativeTo, relativeFrom + 1), contentLength);
  if (from === to && contentLength > 0) {
    from = Math.max(0, from - 1);
  }
  if (content.slice(from, to).trim().length === 0) {
    let visible = from - 1;
    while (visible >= 0 && /\s/u.test(content[visible] ?? "")) {
      visible -= 1;
    }
    if (visible >= 0) {
      from = visible;
      to = visible + 1;
    }
  }
  return Object.freeze({
    code: "yaml-parse-error",
    from,
    to,
    severity: "error",
  });
}

function freezeDiagnostics(
  diagnostics: readonly FrontmatterYamlDiagnostic[],
): readonly FrontmatterYamlDiagnostic[] {
  return Object.freeze(diagnostics.map((diagnostic) => Object.freeze(diagnostic)));
}

function collectYamlTokens(tree: YamlTree): readonly FrontmatterYamlToken[] {
  const candidates: FrontmatterYamlToken[] = [];
  const cursor = tree.cursor();
  do {
    const kind = yamlTokenKind(cursor.name);
    if (kind && cursor.from < cursor.to) {
      candidates.push({ kind, from: cursor.from, to: cursor.to });
    }
  } while (cursor.next());

  const priority: Readonly<Record<FrontmatterYamlTokenKind, number>> = {
    key: 6,
    comment: 5,
    string: 4,
    anchor: 3,
    alias: 3,
    scalar: 1,
  };
  const sorted = sortYamlTokens(candidates, (left, right) => {
    return (
      left.from - right.from || right.to - left.to || priority[right.kind] - priority[left.kind]
    );
  });
  const tokens: FrontmatterYamlToken[] = [];
  for (const candidate of sorted) {
    const containing = tokens.find(
      (token) =>
        token.from <= candidate.from &&
        token.to >= candidate.to &&
        priority[token.kind] >= priority[candidate.kind],
    );
    if (!containing) {
      tokens.push(Object.freeze(candidate));
    }
  }
  return Object.freeze(
    sortYamlTokens(tokens, (left, right) => left.from - right.from || left.to - right.to),
  );
}

function sortYamlTokens(
  values: readonly FrontmatterYamlToken[],
  compare: (left: FrontmatterYamlToken, right: FrontmatterYamlToken) => number,
): FrontmatterYamlToken[] {
  const sorted: FrontmatterYamlToken[] = [];
  for (const value of values) {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (compare(sorted[middle], value) <= 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    sorted.splice(low, 0, value);
  }
  return sorted;
}

function yamlTokenKind(nodeName: string): FrontmatterYamlTokenKind | null {
  switch (nodeName) {
    case "Alias":
      return "alias";
    case "Anchor":
      return "anchor";
    case "Comment":
      return "comment";
    case "Key":
      return "key";
    case "QuotedLiteral":
    case "BlockLiteralContent":
      return "string";
    case "Literal":
      return "scalar";
    default:
      return null;
  }
}
