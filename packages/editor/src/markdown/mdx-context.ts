/**
 * @file mdx-context.ts
 * @description 解析后的代码/原始 HTML 上下文范围与有效 MDX 候选过滤。
 *
 * 原始候选只做词法扫描（任何大写标签都算），但 `.md` 自动 MDX 模式的“有效候选”必须
 * 排除解析后的围栏/缩进代码块与行内代码里的标签；同时中间语法树未覆盖的位置不能
 * 当作正文，必须等覆盖推进后再判定。原始 HTML 块不排除潜在组件候选，只跟踪其边界
 * 变化以便在受影响事务上重解析。
 */

import type { ChangeDesc } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { mapRange, mergeRanges, touchesAny } from "./extractors/common.ts";

/** 上下文种类：代码块/行内代码（排除候选）与原始 HTML 边界（触发上下文重解析）。 */
export type MdxContextKind = "code" | "html";

/** 解析后的上下文范围。 */
export interface MdxContextRange extends SourceRange {
  readonly kind: MdxContextKind;
}

const TREE_NODE_KINDS: ReadonlyMap<string, MdxContextKind> = new Map([
  ["FencedCode", "code"],
  ["CodeBlock", "code"],
  ["InlineCode", "code"],
  ["HTMLBlock", "html"],
  ["HTMLTag", "html"],
  ["CommentBlock", "html"],
]);

const CODE_RECORD_KINDS: ReadonlySet<string> = new Set(["deferred-code", "inline-code"]);
const HTML_RECORD_KINDS: ReadonlySet<string> = new Set(["html", "deferred-html"]);

function contextRangeKey(range: MdxContextRange): string {
  return `${range.kind}:${range.from}:${range.to}`;
}

function dedupeSortedContextRanges(ranges: readonly MdxContextRange[]): MdxContextRange[] {
  const byKey = new Map<string, MdxContextRange>();
  for (const range of ranges) {
    byKey.set(contextRangeKey(range), range);
  }
  return [...byKey.values()].toSorted(
    (left, right) =>
      left.from - right.from || left.to - right.to || left.kind.localeCompare(right.kind),
  );
}

function collectRange(tree: Tree, from: number, to: number, output: MdxContextRange[]): void {
  if (from > tree.length || to < 0 || (from === to && from >= tree.length)) return;
  const clippedFrom = Math.max(0, Math.min(from, tree.length));
  const clippedTo = Math.max(clippedFrom, Math.min(to, tree.length));
  tree.iterate({
    from: clippedFrom,
    to: clippedTo,
    enter(node) {
      const kind = TREE_NODE_KINDS.get(node.name);
      if (!kind) return undefined;
      output.push({ from: node.from, to: node.to, kind });
      // 代码/HTML 节点内部不再下钻，避免同一区域重复记录。
      return false;
    },
  });
}

/**
 * 从语法树收集代码/HTML 上下文范围；给定 ranges 时只收集与这些脏区相交的节点。
 */
export function collectMdxContextRangesFromTree(
  tree: Tree,
  ranges?: readonly SourceRange[],
): MdxContextRange[] {
  const output: MdxContextRange[] = [];
  if (ranges) {
    for (const range of mergeRanges(ranges)) {
      collectRange(tree, range.from, range.to, output);
    }
  } else {
    collectRange(tree, 0, tree.length, output);
  }
  return dedupeSortedContextRanges(output);
}

/** 从范围索引记录推导当前上下文范围（索引构造时使用）。 */
export function contextRangesFromRecords(
  records: readonly MarkdownRangeRecord[],
): MdxContextRange[] {
  const ranges: MdxContextRange[] = [];
  for (const record of records) {
    if (CODE_RECORD_KINDS.has(record.kind)) {
      ranges.push({ ...record.fullRange, kind: "code" });
    } else if (HTML_RECORD_KINDS.has(record.kind)) {
      ranges.push({ ...record.fullRange, kind: "html" });
    }
  }
  return dedupeSortedContextRanges(ranges);
}

/**
 * 增量更新上下文范围：脏区外旧范围映射复用，脏区内从新语法树重收集。
 * 范围相同（含内容编辑导致长度同步变化）时结构不变，仅边界/节点增删才会变化。
 */
export function updateMdxContextRanges(
  previous: readonly MdxContextRange[],
  changes: ChangeDesc,
  oldDirty: readonly SourceRange[],
  newDirty: readonly SourceRange[],
  tree: Tree,
): MdxContextRange[] {
  const carried: MdxContextRange[] = [];
  for (const range of previous) {
    if (touchesAny(range, oldDirty)) continue;
    const mapped = mapRange(range, changes);
    if (!mapped || touchesAny(mapped, newDirty)) continue;
    carried.push({ ...mapped, kind: range.kind });
  }
  const fresh = collectMdxContextRangesFromTree(tree, newDirty);
  return dedupeSortedContextRanges([...carried, ...fresh]);
}

/** 新旧上下文结构（含种类/边界）是否发生实质变化。 */
export function mdxContextRangesChanged(
  previous: readonly MdxContextRange[],
  changes: ChangeDesc,
  next: readonly MdxContextRange[],
): boolean {
  const previousKeys = new Set<string>();
  for (const range of previous) {
    const mapped = mapRange(range, changes);
    if (!mapped) {
      previousKeys.add(`removed:${contextRangeKey(range)}`);
      continue;
    }
    previousKeys.add(contextRangeKey({ ...mapped, kind: range.kind }));
  }
  if (previousKeys.size !== next.length) return true;
  for (const range of next) {
    if (!previousKeys.has(contextRangeKey(range))) return true;
  }
  return false;
}

/** 过滤指定种类的上下文范围。 */
export function filtersMdxContextKind(
  ranges: readonly MdxContextRange[],
  kind: MdxContextKind,
): readonly MdxContextRange[] {
  return ranges.filter((range) => range.kind === kind);
}

/** 判断位置是否落在已排序且互不重叠的范围集合内。 */
function positionInRanges(ranges: readonly SourceRange[], position: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle];
    if (range.from > position) {
      high = middle - 1;
    } else if (range.to <= position) {
      low = middle + 1;
    } else {
      return true;
    }
  }
  return false;
}

/** 全量/已给上下文范围时过滤有效候选（无上一轮状态）。 */
export function filterMdxCandidatesByContext(
  candidates: readonly SourceRange[],
  codeRanges: readonly SourceRange[],
  parsedBoundary: number,
): SourceRange[] {
  return candidates.filter(
    (candidate) => candidate.from < parsedBoundary && !positionInRanges(codeRanges, candidate.from),
  );
}

/**
 * 计算可开启自动 MDX 的有效候选：
 * - 排除落在解析后代码范围（围栏/缩进代码、行内代码）内的标签；
 * - 只接受语法树已覆盖的位置；未覆盖处若不在旧的已验证有效候选里则保持不确定（排除），
 *   避免把中间截断的语法树漏覆盖当成正文而错误开启。
 */
export function resolveEffectiveMdxCandidates(input: {
  readonly candidates: readonly SourceRange[];
  readonly codeRanges: readonly SourceRange[];
  readonly parsedBoundary: number;
  readonly previousEffectiveCandidates: readonly SourceRange[] | null;
  readonly changes: ChangeDesc;
}): SourceRange[] {
  const previousStarts = new Set<number>();
  for (const previous of input.previousEffectiveCandidates ?? []) {
    const mapped = mapRange(previous, input.changes);
    if (mapped) previousStarts.add(mapped.from);
  }
  return input.candidates.filter((candidate) => {
    if (positionInRanges(input.codeRanges, candidate.from)) return false;
    if (candidate.from < input.parsedBoundary) return true;
    return previousStarts.has(candidate.from);
  });
}

/**
 * 单段变更是否完全位于代码范围内（零长度插入要求严格在代码内部）。
 * 用于区分代码内容输入与 fence/反引号等边界编辑。
 */
export function isRangeInsideContext(range: SourceRange, ranges: readonly SourceRange[]): boolean {
  if (range.from === range.to) {
    return ranges.some((candidate) => range.from > candidate.from && range.from < candidate.to);
  }
  return ranges.some((candidate) => range.from >= candidate.from && range.to <= candidate.to);
}
