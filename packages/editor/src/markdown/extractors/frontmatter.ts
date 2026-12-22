/**
 * @file frontmatter.ts
 * @description YAML Frontmatter 元数据记录生成与脏区间优先级扩展算法。
 * 确保文档头部的 Frontmatter 优先完整构建并正确映射。
 */

import {
  findFrontmatterSourceRange,
  type FrontmatterSourceRange,
} from "@md-editor/markdown-fidelity";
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
 * 当编辑操作触碰文档头部优先级边界或 Frontmatter 状态发生变更时，
 * 扩展旧与新脏区间（dirty ranges）以强制重建 Frontmatter 记录。
 *
 * ## 为什么两侧都无 Frontmatter 时必须直接返回
 *
 * 旧实现用 `oldFrontmatter?.fullRange.to ?? Math.min(4, oldSource.length)` 作为边界，
 * 于是「两侧都没有 Frontmatter」时仍会把脏区扩到 `[0,4)` 附近的固定头部窗口。
 * 那个 4 原本只是「将来可能长成 Frontmatter 的 `---\n` 前缀」的哨兵，但在两侧都
 * 已确认无 Frontmatter 时它**没有任何记录需要重建**，却会把脏区顶到一个与本次编辑
 * 无关的宽度：文档「开\n\n甲<br>乙」里在偏移 1 打一个字，脏区被扩到 `[0,4]`，
 * 正好碰上从 3 开始的下一块 `blockRange`，该记录在映射阶段被当成「已被脏区覆盖」
 * 跳过映射，而重建阶段的 `includeRanges` 又不覆盖它的新位置，最终既不映射也不重建，
 * 记录净丢失（`HTMLTag` / `HardBreak` / 表格 / 引用式链接 / MDX 组件都受影响）。
 *
 * 所以这里以**旧、新两侧都已确认为 null** 为前置条件直接返回，保留原本的 Markdown
 * 脏区。只要任意一侧存在 Frontmatter（从无到有、有到无、闭合状态变化、边界变动），
 * 仍按原有逻辑扩张，保证 Frontmatter 记录被正确重建。
 */
export function expandFrontmatterPriorityRanges(
  oldSource: string,
  newSource: string,
  changes: readonly { readonly oldRange: SourceRange; readonly newRange: SourceRange }[],
  oldDirty: SourceRange[],
  newDirty: SourceRange[],
): void {
  const oldFrontmatter = findFrontmatterSourceRange(oldSource);
  const newFrontmatter = findFrontmatterSourceRange(newSource);
  // 两侧都确认无 Frontmatter：没有任何 frontmatter 记录需要重建，
  // 不做头部窗口扩张，避免把无关的下一块拉进脏区。
  if (oldFrontmatter === null && newFrontmatter === null) {
    return;
  }
  const oldBoundary = oldFrontmatter?.fullRange.to ?? Math.min(4, oldSource.length);
  const touchesPriorityBoundary = changes.some(({ oldRange }) =>
    rangesTouch(oldRange, { from: 0, to: oldBoundary }),
  );
  if (!touchesPriorityBoundary && oldFrontmatter?.status === newFrontmatter?.status) {
    return;
  }
  insertMergedRange(oldDirty, { from: 0, to: oldBoundary });
  insertMergedRange(newDirty, {
    from: 0,
    to: newFrontmatter?.fullRange.to ?? Math.min(4, newSource.length),
  });
}
