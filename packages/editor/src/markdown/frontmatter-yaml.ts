/**
 * @file frontmatter-yaml.ts
 * @description Frontmatter YAML 诊断与高亮适配层（编辑器坐标）。
 *
 * YAML 解析、语法错误与高亮 token 的提取统一由 `@md-editor/markdown-fidelity/frontmatter`
 * 提供（与导出/语义判定共用同一个 `@lezer/yaml` 解析器实现）；本层只负责把相对
 * content 的偏移换算成编辑器绝对偏移，并补充「未闭合 YAML」诊断。
 */

import type { FrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import {
  analyzeFrontmatterYamlContent,
  type FrontmatterYamlDiagnostic as SharedFrontmatterYamlDiagnostic,
  type FrontmatterYamlTokenKind,
} from "@md-editor/markdown-fidelity/frontmatter";

/**
 * Frontmatter YAML 语法诊断信息（绝对文档偏移）。
 */
export interface FrontmatterYamlDiagnostic {
  /** 诊断错误码：未闭合或解析错误 */
  readonly code: "frontmatter-unterminated" | "yaml-parse-error";
  /** 绝对字符起始偏移量 */
  readonly from: number;
  /** 绝对字符结束偏移量 */
  readonly to: number;
  /** 错误级别 */
  readonly severity: "error";
}

export type { FrontmatterYamlTokenKind };

/**
 * 单个 YAML 语法标记范围（绝对文档偏移）。
 */
export interface FrontmatterYamlToken {
  readonly kind: FrontmatterYamlTokenKind;
  readonly from: number;
  readonly to: number;
}

/**
 * Frontmatter YAML 分析结果汇总对象。
 */
export interface FrontmatterYamlAnalysis {
  readonly diagnostics: readonly FrontmatterYamlDiagnostic[];
  readonly tokens: readonly FrontmatterYamlToken[];
}

/**
 * 快速获取指定 Frontmatter 范围的 YAML 诊断错误列表。
 */
export function getFrontmatterYamlDiagnostics(
  frontmatter: FrontmatterSourceRange,
): readonly FrontmatterYamlDiagnostic[] {
  return analyzeFrontmatterYaml(frontmatter).diagnostics;
}

/**
 * 深度解析 Frontmatter 文本，提取高亮 Tokens 与潜在错误诊断。
 *
 * @param frontmatter - Frontmatter 源码范围及内容
 * @returns 冻结的分析结果对象
 */
export function analyzeFrontmatterYaml(
  frontmatter: FrontmatterSourceRange,
): FrontmatterYamlAnalysis {
  const offset = frontmatter.contentRange.from;
  const contentAnalysis = analyzeFrontmatterYamlContent(frontmatter.content);
  const tokens = contentAnalysis.tokens.map((token) =>
    Object.freeze({ kind: token.kind, from: offset + token.from, to: offset + token.to }),
  );

  if (frontmatter.status === "unterminated") {
    return freezeAnalysis(
      [
        Object.freeze({
          code: "frontmatter-unterminated" as const,
          from: frontmatter.openingFenceRange.from,
          to: frontmatter.fullRange.to,
          severity: "error" as const,
        }),
      ],
      tokens,
    );
  }

  const diagnostics = contentAnalysis.diagnostics.map((diagnostic) =>
    offsetDiagnostic(diagnostic, offset),
  );
  return freezeAnalysis(diagnostics, tokens);
}

function offsetDiagnostic(
  diagnostic: SharedFrontmatterYamlDiagnostic,
  offset: number,
): FrontmatterYamlDiagnostic {
  return Object.freeze({
    code: "yaml-parse-error" as const,
    from: offset + diagnostic.from,
    to: offset + diagnostic.to,
    severity: "error" as const,
  });
}

function freezeAnalysis(
  diagnostics: readonly FrontmatterYamlDiagnostic[],
  tokens: readonly FrontmatterYamlToken[],
): FrontmatterYamlAnalysis {
  return Object.freeze({
    diagnostics: Object.freeze(diagnostics.map((diagnostic) => Object.freeze(diagnostic))),
    tokens: Object.freeze(tokens.map((token) => Object.freeze(token))),
  });
}
