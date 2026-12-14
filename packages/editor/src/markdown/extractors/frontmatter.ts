/**
 * @file frontmatter.ts
 * @description YAML Frontmatter 元数据记录生成与脏区间优先级扩展算法。
 * 确保文档头部的 Frontmatter 优先完整构建并正确映射。
 */

import {
  findFrontmatterSourceRange,
  type FrontmatterSourceRange,
} from "@md-editor/markdown-fidelity";
import {
  resolveFrontmatterMetadata,
  type FrontmatterMetadataResolution,
} from "@md-editor/markdown-fidelity/frontmatter";
import type {
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  MarkdownRangeSegment,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import { fingerprintSource } from "../range-types.ts";
import { freezeRecord, insertMergedRange, lineRangeForSource, rangesTouch } from "./common.ts";

/**
 * 根据文档头部解析到的 Frontmatter 范围创建结构化 MarkdownRangeRecord。
 *
 * @param frontmatter - Frontmatter 源码范围对象
 * @param source - Markdown 全量源码
 * @param coverage - 解析覆盖状态
 */
export function createFrontmatterRecord(
  frontmatter: FrontmatterSourceRange,
  source: string,
  coverage: MarkdownParseCoverage,
): MarkdownRangeRecord {
  const markerRanges = [
    frontmatter.openingFenceRange,
    ...(frontmatter.closingFenceRange ? [frontmatter.closingFenceRange] : []),
  ];
  const segments: MarkdownRangeSegment[] = [
    ...markerRanges.map((range) => ({ ...range, role: "marker" as const })),
    { ...frontmatter.contentRange, role: "body" },
  ];
  const fingerprint = fingerprintSource(
    source.slice(frontmatter.fullRange.from, frontmatter.fullRange.to),
  );
  return freezeRecord({
    id: `frontmatter:${frontmatter.status}:${fingerprint}`,
    kind: "frontmatter",
    nodeName: frontmatter.status === "closed" ? "Frontmatter" : "FrontmatterUnterminated",
    fullRange: frontmatter.fullRange,
    lineRange: lineRangeForSource(source, frontmatter.fullRange),
    blockRange: frontmatter.fullRange,
    contentRange: frontmatter.contentRange,
    markerRanges,
    segments,
    renderPolicy: frontmatter.status === "closed" ? "frontmatter-panel" : "raw-fallback",
    editPolicy: "native",
    interactionPolicy: frontmatter.status === "closed" ? "structured-block" : "none",
    priority: 100,
    sourceFingerprint: fingerprint,
    parserCoverage: frontmatter.fullRange.to <= coverage.to ? "complete" : "partial",
  });
}

/**
 * 语义上应产出 frontmatter 记录（折叠面板 / 保留源码与诊断）的判定状态：
 * - `metadata`：闭合、有效、带非空键的顶层映射；
 * - `invalid`：闭合、显式 key + YAML 语法错误（保留编辑器诊断交互）；
 * - `unterminated`：未闭合、显式 key 的 YAML 意图（保留未闭合诊断交互）。
 *
 * `not-metadata`（文首分隔线 / Setext 标题 / 普通正文）与 `none` 都不产出记录，
 * 让编辑器按 Markdown 正常投影，不屏蔽后续内容。
 */
export function frontmatterRecordRange(
  resolution: FrontmatterMetadataResolution,
): FrontmatterSourceRange | null {
  switch (resolution.status) {
    case "metadata":
    case "invalid":
    case "unterminated":
      return resolution.range;
    default:
      return null;
  }
}

/** 增量脏区间判定用的记录态：仅区分语义上是否作为 frontmatter 记录及其闭合态。 */
function frontmatterRecordKind(
  resolution: FrontmatterMetadataResolution,
): "closed" | "unterminated" | null {
  switch (resolution.status) {
    case "metadata":
    case "invalid":
      return "closed";
    case "unterminated":
      return "unterminated";
    default:
      return null;
  }
}

/**
 * 头部优先级边界（旧/新脏区间至少覆盖到此处）：
 * - 已被识别为 frontmatter 记录：覆盖其完整范围（未闭合时整篇，保持既有诊断重建口径）；
 * - 闭合围栏候选但不是 frontmatter：覆盖该候选块（Markdown 投影可能在其上生成 HR/标题记录）；
 * - 未闭合但不是 frontmatter（普通 `---` 分隔线开头）：只覆盖开头判断区，避免整篇重解析。
 */
function frontmatterBoundaryEnd(
  raw: FrontmatterSourceRange | null,
  kind: "closed" | "unterminated" | null,
  sourceLength: number,
): number {
  if (!raw) return Math.min(4, sourceLength);
  if (raw.status === "closed") return raw.fullRange.to;
  return kind === "unterminated" ? sourceLength : Math.min(4, sourceLength);
}

export interface FrontmatterPriorityExpansion {
  /**
   * 旧/新头部都是未受编辑影响的**闭合围栏候选**：语义判定与 frontmatter 记录可原样复用，
   * 本次增量无需解析 YAML，build 也不应重复创建 frontmatter 记录。
   */
  readonly preserveFrontmatterRecord: boolean;
  /** 已算出的新文档语义判定，供同一次增量构建复用，避免二次解析 YAML。 */
  readonly newResolution?: FrontmatterMetadataResolution;
}

/**
 * 当编辑操作触碰文档头部优先级边界或 Frontmatter 状态发生变更时，
 * 扩展旧与新脏区间（dirty ranges）以强制重建 Frontmatter 记录。
 *
 * 语义判定从「普通 Markdown」切到 frontmatter 或反向切回时，即使编辑没有落在
 * 旧的 4 字符判断区，也必须丢弃旧 Markdown 记录（HR/Setext/标题）并重建新记录。
 *
 * 性能约束（每次按键路径）：
 * - 旧文档状态直接取上一次索引的 frontmatter 记录（`previousKind`），不再解析旧 YAML；
 * - 旧/新都是闭合围栏候选且编辑完全落在候选块之外时直接复用旧记录，完全不解析 YAML；
 * - 其余情况只解析一次新文档，并把结果交给同一次 build 复用；
 * - `resolveFrontmatterMetadata` 本身不收集高亮 token，且无显式键候选行时不跑 YAML。
 */
export function expandFrontmatterPriorityRanges(
  oldSource: string,
  newSource: string,
  changes: readonly { readonly oldRange: SourceRange; readonly newRange: SourceRange }[],
  oldDirty: SourceRange[],
  newDirty: SourceRange[],
  previousKind: "closed" | "unterminated" | null,
): FrontmatterPriorityExpansion {
  const oldRaw = findFrontmatterSourceRange(oldSource);
  const newRaw = findFrontmatterSourceRange(newSource);
  if (oldRaw?.status === "closed" && newRaw?.status === "closed") {
    const touchesHead = changes.some(({ oldRange }) => rangesTouch(oldRange, oldRaw.fullRange));
    if (!touchesHead) {
      return { preserveFrontmatterRecord: true };
    }
  }

  const oldBoundary = frontmatterBoundaryEnd(oldRaw, previousKind, oldSource.length);
  const newResolution = resolveFrontmatterMetadata(newSource);
  const newKind = frontmatterRecordKind(newResolution);
  const newBoundary = frontmatterBoundaryEnd(newResolution.range, newKind, newSource.length);
  const expansion: FrontmatterPriorityExpansion = {
    preserveFrontmatterRecord: false,
    newResolution,
  };
  const touchedBoundary = changes.some(({ oldRange }) =>
    rangesTouch(oldRange, { from: 0, to: oldBoundary }),
  );
  if (!touchedBoundary && previousKind === newKind) {
    return expansion;
  }
  const kindChanged = previousKind !== newKind;
  const oldSpansWholeDocument =
    kindChanged && (previousKind === "unterminated" || newKind === "unterminated");
  insertMergedRange(oldDirty, {
    from: 0,
    to: oldSpansWholeDocument ? oldSource.length : oldBoundary,
  });
  insertMergedRange(newDirty, {
    from: 0,
    to: oldSpansWholeDocument ? newSource.length : newBoundary,
  });
  return expansion;
}
