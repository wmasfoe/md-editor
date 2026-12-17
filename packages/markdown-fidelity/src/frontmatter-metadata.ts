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

/** 语义判定依赖的文首范围（增量更新时用于判断是否需要重新判定）。 */
export interface FrontmatterDecisionRange {
  readonly from: number;
  readonly to: number;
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

interface YamlHeadInspection {
  readonly isMappingStart: boolean;
  readonly hasExplicitKey: boolean;
  /** content 内首个有效行结尾的偏移（全是空行 / 注释时为 content.length）。 */
  readonly headEndOffset: number;
}

/**
 * 单行是否是可识别的 YAML 映射键起始（允许键内含冒号，如 `og:image`、`dc:title`）。
 *
 * 规则贴近 YAML 块映射语法：键后必须是「`:` + 空白 / 行尾」的分隔符；URL
 * （`http://…` 冒号后是 `/`）与普通正文不会被当成键。空键 `:` / `""`、序列项
 * `- x` 不算映射起点。
 */
function inspectSignificantYamlLine(
  line: string,
  content: string,
  headEndOffset: number,
): YamlHeadInspection {
  if (line.startsWith("-") && (line.length === 1 || /^-[ \t]/u.test(line))) {
    return { isMappingStart: false, hasExplicitKey: false, headEndOffset };
  }
  if (line.startsWith("{")) {
    // 流式映射 {a: 1}：键不在行首，含冒号才可能是映射；多行流式结构可能跨行，
    // 判定范围保守覆盖整段内容（只在未闭合草稿场景出现，不跑 YAML）。
    const hasMapping = content.includes(":");
    return {
      isMappingStart: hasMapping,
      hasExplicitKey: hasMapping,
      headEndOffset: content.length,
    };
  }
  if (/^\?(?:[ \t]|$)/u.test(line)) {
    // 复杂键 `? key` 的显式键在后续 `: value` 行，判定范围保守覆盖整段内容。
    const hasMapping = content.includes(":");
    return {
      isMappingStart: hasMapping,
      hasExplicitKey: hasMapping,
      headEndOffset: content.length,
    };
  }
  const keyMatch = /^(?:"([^"\n]*)"|'([^'\n]*)'|([^\s#:][^\n]*?))[ \t]*:(?=[ \t]|$)/u.exec(line);
  if (!keyMatch) {
    return { isMappingStart: false, hasExplicitKey: false, headEndOffset };
  }
  const key = (keyMatch[1] ?? keyMatch[2] ?? keyMatch[3] ?? "").trim();
  if (key.length === 0) {
    return { isMappingStart: false, hasExplicitKey: false, headEndOffset };
  }
  return { isMappingStart: true, hasExplicitKey: true, headEndOffset };
}

/**
 * 检查 content 文首是否有可识别的 YAML 映射起始：跳过前导空行与 YAML 注释行后，
 * 第一条有效行必须是带非空键的映射行（`key:` / `key: value`、`? key` 或 `{...}`）。
 *
 * 这是**有界 O(文首行)** 的检查，不解析整篇 YAML：未闭合候选的正文里即使后续出现
 * `Key: value`，只要第一条有效行是普通正文就不会被当成 frontmatter 草稿。
 */
function inspectYamlHead(content: string): YamlHeadInspection {
  let offset = 0;
  while (offset <= content.length) {
    const newline = content.indexOf("\n", offset);
    const lineEnd = newline === -1 ? content.length : newline;
    const trimmed = content.slice(offset, lineEnd).trim();
    if (trimmed.length > 0 && !trimmed.startsWith("#")) {
      // 判定范围包含首个有效行**及其行尾换行**：从行尾换行处开始的删除（把两行并成
      // 非键值行）也属于触达文首判定，避免增量沿用过期判定。
      const headEndOffset = newline === -1 ? content.length : newline + 1;
      return inspectSignificantYamlLine(trimmed, content, headEndOffset);
    }
    if (newline === -1) break;
    offset = newline + 1;
  }
  return { isMappingStart: false, hasExplicitKey: false, headEndOffset: content.length };
}

/**
 * 语义判定依赖的文首范围：增量编辑只要不触达该范围即可复用上一次判定。
 *
 * - 无围栏候选：只覆盖文档开头判断区（最多 4 字节）；
 * - 闭合围栏候选：整个闭合块（YAML 内容与两条围栏）；
 * - 未闭合候选：开围栏 + 前导注释 / 首个有效 YAML 行（不覆盖后续正文）。
 */
export function getFrontmatterDecisionRange(markdown: string): FrontmatterDecisionRange {
  const range = findFrontmatterSourceRange(markdown);
  if (!range) {
    return Object.freeze({ from: 0, to: Math.min(4, markdown.length) });
  }
  if (range.status === "closed") {
    return Object.freeze({ from: range.fullRange.from, to: range.fullRange.to });
  }
  const head = inspectYamlHead(range.content);
  return Object.freeze({
    from: 0,
    to: Math.min(markdown.length, range.contentRange.from + head.headEndOffset),
  });
}

/**
 * 语义判定：给定完整 Markdown 文档，返回 frontmatter 状态与原始范围。
 *
 * 性能口径：只做有界文首检查；未闭合候选不再为分类解析整篇 YAML（明确含键的未闭合
 * 草稿直接判 `unterminated`，仅闭合块才交给 `@lezer/yaml` 做权威映射 / 错误判定）。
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

  const head = inspectYamlHead(range.content);
  if (!head.isMappingStart) {
    return Object.freeze({
      status: "not-metadata",
      range,
      hasExplicitKey: false,
      diagnostics: Object.freeze([]),
    });
  }

  if (range.status === "unterminated") {
    // 未闭合草稿：文首是带键映射即保留「未闭合」诊断状态；无需解析整篇 YAML。
    return Object.freeze({
      status: "unterminated",
      range,
      hasExplicitKey: head.hasExplicitKey,
      diagnostics: Object.freeze([]),
    });
  }

  // 闭合块（范围由关闭围栏限定）：状态判定不收集高亮 token，只解析一次树。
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
