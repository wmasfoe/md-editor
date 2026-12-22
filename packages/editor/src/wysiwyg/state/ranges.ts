/** Atomic/protected range construction and mapping. */
import {
  type EditorSelection,
  type EditorState,
  type Range,
  type Transaction,
} from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import { type MarkdownRangeIndex } from "../../markdown/range-index.ts";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import {
  buildDefaultAtomAtomicRanges,
  isRenderableDefaultAtom,
} from "../blocks/default-visualization.ts";
import {
  buildCodeBlockAtomicRanges,
  getCodeBlockProtectedRanges,
} from "../projections/code-block-projection.ts";
import {
  buildFrontmatterAtomicRanges,
  getFrontmatterProtectedRanges,
} from "../projections/frontmatter-projection.ts";
import {
  buildHtmlAtomicRanges,
  getHtmlProtectedRanges,
  isProjectableHtml,
} from "../projections/html-projection.ts";
import { buildLinkMediaAtomicRanges } from "../projections/link-projection.ts";
import { buildBlockAtomicRanges, getBlockProtectedRanges } from "../projections/list-projection.ts";
import {
  buildMdxAtomicRanges,
  getMdxProtectedRanges,
  isProjectableMdx,
} from "../projections/mdx-projection.ts";
import {
  buildTableAtomicRanges,
  getTableProtectedRanges,
  isProjectableTable,
} from "../projections/table-projection.ts";
import { type ProtectedSourceRange, configuredProjectionFeatures } from "./types.ts";

/** Callout boundary disclosure can change while the containing block stays active. */
export function collectCalloutBoundaryDeltaIds(
  index: MarkdownRangeIndex,
  transaction: Transaction,
): readonly string[] {
  // Document edits use updateDocumentProjection; comparing unmapped coordinates
  // here would mix document versions. This helper handles selection-only changes.
  if (transaction.docChanged) return [];
  // Disclosure intentionally follows the primary caret, like its decorations and protection.
  const before = transaction.startState.selection.main;
  const after = transaction.state.selection.main;
  const candidates = new Set([
    ...index.overlapping(before.from, before.to),
    ...index.overlapping(after.from, after.to),
  ]);
  const changed: string[] = [];
  for (const record of candidates) {
    const boundaries = record.directive
      ? [record.directive.headerRange, record.directive.closingMarkerRange]
      : [record.alert?.headerLineRange];
    if (
      boundaries.some(
        (range) =>
          range &&
          (before.from <= range.to && before.to >= range.from) !==
            (after.from <= range.to && after.to >= range.from),
      )
    )
      changed.push(record.id);
  }
  return changed;
}

/**
 * 分割线“源码窗口”变化检测（仅选区事务）。
 *
 * 分割线在光标停留于其所在行（`lineRange`，含行首缩进与行尾空格）时显示源码，
 * 离开后渲染 `<hr>`。`fullRange` 只覆盖节点本体，因此光标落在缩进区时记录不在
 * `overlapping()` 候选里，`activeSyntaxIds` 不会翻转。这里直接比较光标前后是否
 * 处于同一分割线的源码窗口，把发生翻转的记录加入增量重算集。
 */
export function collectThematicBreakWindowDeltaIds(
  index: MarkdownRangeIndex,
  transaction: Transaction,
): readonly string[] {
  // 文档变更走 updateDocumentProjection（分割线记录 id 会随之变化，装饰自然重建）。
  if (transaction.docChanged) return [];
  const before = transaction.startState.selection;
  const after = transaction.state.selection;
  const changed = new Set<string>();
  // 仅需比较光标前后所在行附近的分割线（O(log n + k)）：翻转只可能发生在
  // 光标移入/移出的那一行上。
  for (const record of thematicBreaksAroundSelection(index, transaction.startState, before)) {
    if (
      selectionInsideLineRange(before, record.lineRange) !==
      selectionInsideLineRange(after, record.lineRange)
    ) {
      changed.add(record.id);
    }
  }
  for (const record of thematicBreaksAroundSelection(index, transaction.state, after)) {
    if (
      selectionInsideLineRange(before, record.lineRange) !==
      selectionInsideLineRange(after, record.lineRange)
    ) {
      changed.add(record.id);
    }
  }
  return [...changed];
}

function thematicBreaksAroundSelection(
  index: MarkdownRangeIndex,
  state: EditorState,
  selection: EditorSelection,
): readonly MarkdownRangeRecord[] {
  const records = new Map<string, MarkdownRangeRecord>();
  for (const range of selection.ranges) {
    const line = state.doc.lineAt(range.head);
    for (const record of index.overlapping(line.from, line.to)) {
      if (record.kind === "thematic-break") {
        records.set(record.id, record);
      }
    }
  }
  return [...records.values()];
}

function selectionInsideLineRange(selection: EditorSelection, range: SourceRange): boolean {
  return selection.ranges.some(
    (item) => item.empty && item.head >= range.from && item.head <= range.to,
  );
}

export function buildAtomicRanges(
  index: MarkdownRangeIndex,
  activeSyntaxIds: readonly string[],
  selectedAtomIds: readonly string[],
  state: EditorState,
): DecorationSet {
  const ranges = index.records.flatMap((record) =>
    buildAtomicRangesForRecord(record, activeSyntaxIds, selectedAtomIds, state),
  );
  return Decoration.set(ranges, true);
}

export function updateChangedAtomicRanges(
  previous: DecorationSet,
  index: MarkdownRangeIndex,
  changedIds: readonly string[],
  activeSyntaxIds: readonly string[],
  selectedAtomIds: readonly string[],
  state: EditorState,
): DecorationSet {
  const changed = new Set(changedIds);
  const additions = changedIds.flatMap((id) => {
    const record = index.get(id);
    if (!record) {
      return [];
    }
    return buildAtomicRangesForRecord(record, activeSyntaxIds, selectedAtomIds, state);
  });
  return previous.update({
    filter: (_from, _to, value) => !changed.has(String(value.spec.wysiwygRecordId ?? "")),
    add: additions,
    sort: true,
  });
}

function buildAtomicRangesForRecord(
  record: MarkdownRangeRecord,
  activeSyntaxIds: readonly string[],
  selectedAtomIds: readonly string[],
  state: EditorState,
): readonly Range<Decoration>[] {
  if (
    state.facet(configuredProjectionFeatures).includes("frontmatter") &&
    record.kind === "frontmatter"
  ) {
    return buildFrontmatterAtomicRanges(record, state);
  }
  if (
    state.facet(configuredProjectionFeatures).includes("default-atoms") &&
    record.renderPolicy === "source-only-atom"
  ) {
    return buildDefaultAtomAtomicRanges(record, state);
  }
  if (
    state.facet(configuredProjectionFeatures).includes("blocks") &&
    (record.kind === "list-item-unordered" ||
      record.kind === "list-item-ordered" ||
      record.kind === "task")
  ) {
    return buildBlockAtomicRanges(record, state);
  }
  if (
    state.facet(configuredProjectionFeatures).includes("blocks") &&
    record.kind === "deferred-code"
  ) {
    return buildCodeBlockAtomicRanges(record, state);
  }
  if (state.facet(configuredProjectionFeatures).includes("tables") && isProjectableTable(record)) {
    return buildTableAtomicRanges(record, activeSyntaxIds.includes(record.id));
  }
  if (state.facet(configuredProjectionFeatures).includes("html") && isProjectableHtml(record)) {
    return buildHtmlAtomicRanges(
      record,
      activeSyntaxIds.includes(record.id),
      selectedAtomIds.includes(record.id),
    );
  }
  if (state.facet(configuredProjectionFeatures).includes("mdx") && isProjectableMdx(record)) {
    return buildMdxAtomicRanges(record);
  }
  if (
    (record.kind === "link" && state.facet(configuredProjectionFeatures).includes("links")) ||
    (record.kind === "image" && state.facet(configuredProjectionFeatures).includes("images")) ||
    (record.kind === "thematic-break" &&
      state.facet(configuredProjectionFeatures).includes("thematic-breaks"))
  ) {
    return buildLinkMediaAtomicRanges(
      record,
      activeSyntaxIds.includes(record.id),
      selectedAtomIds.includes(record.id),
      state,
    );
  }
  return [];
}

export function buildProtectedRanges(
  index: MarkdownRangeIndex,
  activeSyntaxIds: readonly string[],
  state: EditorState,
  selectedAtomIds: readonly string[] = [],
): readonly ProtectedSourceRange[] {
  return freezeRanges(
    index.records.flatMap((record) => {
      const ranges: ProtectedSourceRange[] = [];
      if (
        state.facet(configuredProjectionFeatures).includes("default-atoms") &&
        isRenderableDefaultAtom(record, state)
      ) {
        ranges.push({ ...record.fullRange, kind: "default-atom" });
      }
      if (
        state.facet(configuredProjectionFeatures).includes("frontmatter") &&
        record.kind === "frontmatter"
      ) {
        ranges.push(
          ...getFrontmatterProtectedRanges(record, state).map((range) => ({
            ...range,
            kind: "frontmatter" as const,
          })),
        );
      }
      if (state.facet(configuredProjectionFeatures).includes("blocks")) {
        ranges.push(
          ...getBlockProtectedRanges(record, state).map((range) => ({
            ...range,
            kind: "block-marker" as const,
          })),
        );
        ranges.push(
          ...getCodeBlockProtectedRanges(record).map((range) => ({
            ...range,
            kind: "code" as const,
          })),
        );
      }
      if (
        state.facet(configuredProjectionFeatures).includes("tables") &&
        isProjectableTable(record)
      ) {
        ranges.push(
          ...getTableProtectedRanges(record, activeSyntaxIds.includes(record.id)).map((range) => ({
            ...range,
            kind: "table" as const,
          })),
        );
      }
      if (state.facet(configuredProjectionFeatures).includes("html") && isProjectableHtml(record)) {
        ranges.push(
          ...getHtmlProtectedRanges(
            record,
            activeSyntaxIds.includes(record.id),
            selectedAtomIds.includes(record.id),
          ).map((range) => ({
            ...range,
            kind: "html" as const,
          })),
        );
      }
      if (state.facet(configuredProjectionFeatures).includes("mdx") && isProjectableMdx(record)) {
        ranges.push(
          ...getMdxProtectedRanges(record).map((range) => ({
            ...range,
            kind: "mdx" as const,
          })),
        );
      }
      return ranges;
    }),
  );
}

export function mapCompositionGuardRanges(
  ranges: readonly SourceRange[],
  transaction: { readonly changes: { mapPos(position: number, association?: number): number } },
): readonly SourceRange[] {
  if (ranges.length === 0) {
    return ranges;
  }
  return freezeRanges(
    ranges.map((range) => ({
      from: transaction.changes.mapPos(range.from, -1),
      to: transaction.changes.mapPos(range.to, 1),
    })),
  );
}

/**
 * G004 P0-1 快速路径用:protected 范围整体映射到新文档(字段保留,仅 from/to 重定位)。
 *
 * ⚠️ 对**所有 kind**（block-marker / table / html / mdx / code / frontmatter /
 * default-atom）统一采用**收缩语义**：`from` 用 mapPos(+1)、`to` 用 mapPos(-1)，
 * 即插入发生在保护范围边界时不向外扩。这不是从某个装饰的 inclusive 参数推出来的，
 * 而是 change-protection 的需要：组字期投影只 map 不重建（G004 P0-2），映射后的
 * 范围是下一次全量重建前的近似值；若边界插入被扩进保护范围，下一次
 * compositionupdate 原地替换组字文本时就会被误判为「触碰受保护范围」而拒绝，
 * 表现为中文输入法只能上屏第一个字母、候选词不再更新（marker 右缘、整行块
 * 首尾同理）。
 *
 * 与装饰的对应关系（仅作背景，不要据此改 association）：
 * - 引用/列表 marker 的 replace 装饰是 `inclusive: false`（list-projection.ts），
 *   装饰自身映射也是 (+1, -1)，与本函数一致；
 * - 整行块级 widget 的 replace 装饰是 `inclusiveStart: true / inclusiveEnd: false`
 *   （block-replacement.ts，startSide < 0）。**不要**据此把本函数的 `from` 改成 -1：
 *   那会让块首的组字文本落进保护范围，重新引入上述 IME 拒绝。装饰的 inclusive
 *   管的是视觉覆盖，保护范围的 association 管的是变更准入，两者语义不同。
 *
 * 历史缺陷：本函数曾用 from -1 / to +1，to +1 在 marker 右缘插入（引用/列表行末
 * 续打字、IME 组字首字母）时把保护范围扩到组字文本上，触发上述误拒绝。
 */
export function mapProtectedRanges(
  ranges: readonly ProtectedSourceRange[],
  changes: { mapPos(position: number, association?: number): number },
): readonly ProtectedSourceRange[] {
  if (ranges.length === 0) {
    return ranges;
  }
  return freezeRanges(
    ranges.map((range) => ({
      ...range,
      from: changes.mapPos(range.from, 1),
      to: changes.mapPos(range.to, -1),
    })),
  );
}

export function symmetricDifference(
  previous: readonly string[],
  next: readonly string[],
): readonly string[] {
  const previousSet = new Set(previous);
  const nextSet = new Set(next);
  return Object.freeze([
    ...previous.filter((id) => !nextSet.has(id)),
    ...next.filter((id) => !previousSet.has(id)),
  ]);
}

export function freezeRanges<T extends SourceRange>(ranges: readonly T[]): readonly T[] {
  if (Object.isFrozen(ranges) && ranges.every((range) => Object.isFrozen(range))) {
    return ranges;
  }
  return Object.freeze(ranges.map((range) => Object.freeze({ ...range })));
}

export function rangesEqual(left: readonly SourceRange[], right: readonly SourceRange[]): boolean {
  return (
    left.length === right.length &&
    left.every((range, index) => range.from === right[index]?.from && range.to === right[index]?.to)
  );
}
