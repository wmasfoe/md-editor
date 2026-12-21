/**
 * @file range-dirty.ts
 * @description Markdown 范围索引的脏区间扩展与候选定位纯函数。
 *
 * 从 range-index.ts 拆出：每次按键的增量更新路径都要用这些二分扩展 helper，
 * 独立成无状态纯函数模块，避免 range-index.ts 超出文件体量上限。
 */
import type { ChangeDesc, Text, Transaction } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import type { MarkdownRangeRecord, SourceRange } from "@md-editor/plugin-sdk/syntax";
import { expandFrontmatterPriorityRanges } from "./extractors/frontmatter.ts";
import {
  insertMergedRange,
  lineRangeForDocument,
  mapRange,
  mergeRanges,
  nodeRange,
  rangesTouch,
  unionRanges,
} from "./extractors/common.ts";

/**
 * 结合旧文档及旧记录边界扩展旧脏区间。
 *
 * ## 为什么必须二分而不是线性扫描
 *
 * 本函数在**每次按键**的增量更新路径上被调用（见 `updateMarkdownRangeIndex`）。
 * 历史实现遍历全部 `records` 并对每个记录做 `rangesTouch` —— 4000 条记录时单次
 * 按键即 ~55ms（实测），打字直接掉帧。
 *
 * 但“扩展”会**迭代放大**查询区间：某个记录被并入后 `expanded` 变宽，可能再触及
 * 邻居记录。因此不能只查一次：每轮用二分定位首个候选，向后扫描到
 * `blockRange.from > expanded.to` 即停，直到区间不再增长。
 *
 * ## 依赖的排序不变量（不得想当然）
 *
 * `compareRecords` 排序依据是 **`fullRange.from`**，不是 `blockRange.from`。
 * 这里能按 `blockRange.from` 单调向后扫描并 `break`，依赖的是更强的结构性事实：
 *
 * 1. `visitParserNode` 从 `Document` 的直接子节点开始递归，且只有当父节点是
 *    `Document` 时才把 `blockRange` 设为该子节点自身的范围；其余层级一律继承
 *    父级的 `blockRange`（见 `visitParserNode` 的 `childBlockRange` 计算）。
 *    因此**同一个顶层块内所有记录的 `blockRange` 完全相同**。
 * 2. `frontmatter` / `mdx-jsx` 记录的 `blockRange` 就是自身范围
 *    （`createFrontmatterRecord`、`createMdxRecord`）。
 * 3. 由 1、2 可得：`records` 按 `fullRange.from` 升序时，`blockRange.from` 必然
 *    **非递减**（同一顶层块的记录挤在一起，块与块按起点递增）。
 *
 * ⚠️ `blockRange.from` 是**非严格**递增（同块内重复），所以这里不能用
 * “相等即 break”之类的判断；只比较 `>`。该不变量由
 * `range-index.test.ts` 的「records 的 blockRange.from 非递减」用例锁定。
 */
export function expandOldDirtyRange(
  document: Text,
  changed: SourceRange,
  records: readonly MarkdownRangeRecord[],
): SourceRange {
  let expanded = lineRangeForDocument(document, changed);
  if (records.length === 0) {
    return expanded;
  }
  // 记录数组按 blockRange.from 升序；用其终点前缀最大值做二分候选定位。
  const prefixMaximumEnds: number[] = [];
  let maximumEnd = -1;
  for (const record of records) {
    maximumEnd = Math.max(maximumEnd, record.blockRange.to);
    prefixMaximumEnds.push(maximumEnd);
  }

  let previousFrom = expanded.from;
  let previousTo = expanded.to;
  for (;;) {
    const firstCandidate = findFirstCandidate(prefixMaximumEnds, expanded.from);
    for (let index = firstCandidate; index < records.length; index += 1) {
      const blockRange = records[index].blockRange;
      // 起点已越过当前区间终点：后续记录的起点只会更大，不可能再触及。
      if (blockRange.from > expanded.to) {
        break;
      }
      if (rangesTouch(blockRange, expanded)) {
        expanded = unionRanges(expanded, blockRange);
      }
    }
    if (expanded.from === previousFrom && expanded.to === previousTo) {
      return expanded;
    }
    previousFrom = expanded.from;
    previousTo = expanded.to;
  }
}

/**
 * 结合新文档及顶层语法块边界扩展新脏区间。
 *
 * 与 {@link expandOldDirtyRange} 同构：顶层节点数量可达数千（每个段落/列表各一个），
 * 线性扫描同样是每次按键的 O(n) 成本。
 *
 * `getTopLevelRanges` 按 `Document` 子节点的树序遍历产出，`nodeRange` 的 `from`
 * 天然严格递增，因此这里可以直接用二分定位候选（排序依据就是 `from` 本身，
 * 不涉及 `expandOldDirtyRange` 那条 `blockRange` 间接不变量）。
 */
export function expandNewDirtyRange(
  document: Text,
  changed: SourceRange,
  topLevelRanges: readonly SourceRange[],
): SourceRange {
  let expanded = lineRangeForDocument(document, changed);
  if (topLevelRanges.length === 0) {
    return expanded;
  }
  const prefixMaximumEnds: number[] = [];
  let maximumEnd = -1;
  for (const topLevel of topLevelRanges) {
    maximumEnd = Math.max(maximumEnd, topLevel.to);
    prefixMaximumEnds.push(maximumEnd);
  }

  let previousFrom = expanded.from;
  let previousTo = expanded.to;
  for (;;) {
    const firstCandidate = findFirstCandidate(prefixMaximumEnds, expanded.from);
    for (let index = firstCandidate; index < topLevelRanges.length; index += 1) {
      const topLevel = topLevelRanges[index];
      if (topLevel.from > expanded.to) {
        break;
      }
      if (rangesTouch(topLevel, expanded)) {
        expanded = unionRanges(expanded, topLevel);
      }
    }
    if (expanded.from === previousFrom && expanded.to === previousTo) {
      return expanded;
    }
    previousFrom = expanded.from;
    previousTo = expanded.to;
  }
}

/**
 * 计算增量更新的新文档脏区：扩展本轮新变更到新顶层块，映射旧脏区后并入，
 * 最后应用 Frontmatter 头部优先级扩展。
 */
export function computeNewDirtyRanges(input: {
  readonly oldSource: string;
  readonly newSource: string;
  readonly oldChangedRanges: readonly {
    readonly oldRange: SourceRange;
    readonly newRange: SourceRange;
  }[];
  readonly newChangedRanges: readonly SourceRange[];
  readonly oldDirty: SourceRange[];
  readonly topLevelRanges: readonly SourceRange[];
  readonly doc: Text;
  readonly changes: ChangeDesc;
}): SourceRange[] {
  const dirty = mergeRanges(
    input.newChangedRanges.map((range) =>
      expandNewDirtyRange(input.doc, range, input.topLevelRanges),
    ),
  );
  for (const range of input.oldDirty) {
    const mapped = mapRange(range, input.changes);
    if (mapped) {
      insertMergedRange(dirty, expandNewDirtyRange(input.doc, mapped, input.topLevelRanges));
    }
  }
  expandFrontmatterPriorityRanges(
    input.oldSource,
    input.newSource,
    input.oldChangedRanges,
    input.oldDirty,
    dirty,
  );
  return dirty;
}

/**
 * 提取语法树顶层子节点范围。
 */
export function getTopLevelRanges(tree: Tree): readonly SourceRange[] {
  const ranges: SourceRange[] = [];
  for (let child = tree.topNode.firstChild; child; child = child.nextSibling) {
    ranges.push(nodeRange(child));
  }
  return ranges;
}

/**
 * 二分查找定位满足 prefixMaximumEnds[index] >= position 的最小下标。
 */
export function findFirstCandidate(prefixMaximumEnds: readonly number[], position: number): number {
  let low = 0;
  let high = prefixMaximumEnds.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (prefixMaximumEnds[middle] < position) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** 搜集编辑事务中所有变更的旧/新起止范围对。 */
export function collectChangedRanges(
  transaction: Transaction,
): readonly { readonly oldRange: SourceRange; readonly newRange: SourceRange }[] {
  const ranges: Array<{ oldRange: SourceRange; newRange: SourceRange }> = [];
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push({ oldRange: { from: fromA, to: toA }, newRange: { from: fromB, to: toB } });
  });
  return ranges;
}
