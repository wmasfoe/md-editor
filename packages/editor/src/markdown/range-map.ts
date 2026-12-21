/**
 * @file range-map.ts
 * @description 增量索引记录映射：对未受影响记录做偏移转换并校验源码指纹。
 */

import type { ChangeDesc } from "@codemirror/state";
import type {
  MarkdownGraphicalCodeBlockMetadata,
  MarkdownRangeRecord,
  MarkdownRangeSegment,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import { fingerprintSource } from "./range-types.ts";
import { mapCodeBlockMetadata } from "./extractors/code-block.ts";
import { mapTableBlockMetadata } from "./extractors/table.ts";
import { freezeRecord, mapRange } from "./extractors/common.ts";

/**
 * 增量映射单条记录：检查位置映射后源码文本指纹是否保持一致。
 */
export function mapRecord(
  record: MarkdownRangeRecord,
  changes: ChangeDesc,
  newSource: string,
): MarkdownRangeRecord | null {
  const fullRange = mapRange(record.fullRange, changes);
  if (!fullRange) {
    return null;
  }
  if (
    fingerprintSource(newSource.slice(fullRange.from, fullRange.to)) !== record.sourceFingerprint
  ) {
    return null;
  }
  const lineRange = mapRange(record.lineRange, changes);
  const blockRange = mapRange(record.blockRange, changes);
  if (!lineRange || !blockRange) {
    return null;
  }
  const contentRange = record.contentRange ? mapRange(record.contentRange, changes) : null;
  const markerRanges = record.markerRanges.map((range) => mapRange(range, changes));
  const segments = record.segments.map((segment) => {
    const range = mapRange(segment, changes);
    return range ? { ...range, role: segment.role } : null;
  });
  const codeBlock = record.codeBlock
    ? mapCodeBlockMetadata(record.codeBlock, changes, newSource)
    : undefined;
  const graphicalCodeBlock = record.graphicalCodeBlock
    ? mapGraphicalCodeBlockMetadata(record.graphicalCodeBlock, changes)
    : undefined;
  const tableBlock = record.tableBlock
    ? mapTableBlockMetadata(record.tableBlock, changes, newSource)
    : undefined;
  if (
    (record.contentRange && !contentRange) ||
    markerRanges.some((range) => !range) ||
    segments.some((segment) => !segment) ||
    (record.codeBlock && !codeBlock) ||
    (record.graphicalCodeBlock && !graphicalCodeBlock) ||
    (record.tableBlock && !tableBlock)
  ) {
    return null;
  }
  return freezeRecord({
    ...record,
    fullRange,
    lineRange,
    blockRange,
    contentRange,
    markerRanges: markerRanges as SourceRange[],
    segments: segments as MarkdownRangeSegment[],
    ...(codeBlock ? { codeBlock } : {}),
    ...(graphicalCodeBlock ? { graphicalCodeBlock } : {}),
    ...(tableBlock ? { tableBlock } : {}),
  });
}

function mapGraphicalCodeBlockMetadata(
  metadata: MarkdownGraphicalCodeBlockMetadata,
  changes: ChangeDesc,
): MarkdownGraphicalCodeBlockMetadata | null {
  const bodyRange = mapRange(metadata.bodyRange, changes);
  const openingFenceRange = mapRange(metadata.openingFenceRange, changes);
  const closingFenceRange = metadata.closingFenceRange
    ? mapRange(metadata.closingFenceRange, changes)
    : null;
  if (!bodyRange || !openingFenceRange || (metadata.closingFenceRange && !closingFenceRange))
    return null;
  return { ...metadata, bodyRange, openingFenceRange, closingFenceRange };
}
