/**
 * @file mdx-update.ts
 * @description MDX 事务更新决策：决定候选扫描范围、有效 MDX 模式以及是否触发
 * 完整语法树/MDX 全量解析。
 *
 * 触发条件（全部可观测、只针对受影响事务）：
 * 1. 有效 MDX 模式发生变化（如 `.md` 自动模式首次出现/移除最后一个候选）；
 * 2. 本次变更触碰已有候选标签，或新产生/移除候选标签；
 * 3. 本次脏区触碰既有 `mdx-jsx` 记录（组件头、children 或所在顶层块受影响）；
 * 4. 增量语法树覆盖度不完整后首次恢复（由 range-index 的 coverage 分支补充）。
 *
 * 普通正文输入、只改合法 `<br>` 且未产生候选、或在组件所在顶层块之外打字时，
 * 不触发 micromark 全量 MDX 解析，也不调用 `ensureSyntaxTree` 全文补树。
 */

import type { Transaction } from "@codemirror/state";
import type {
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import type { MdxScanState, MdxScanUpdate, MdxTagRange } from "./extractors/mdx.ts";
import { updateMdxScanState } from "./extractors/mdx.ts";
import { mapRange, touchesAny } from "./extractors/common.ts";
import type { MdxJsxElement } from "./mdx-parse.ts";
import { fingerprintSource } from "./range-types.ts";

/** 决策所需的最小上一轮索引视图（避免与 range-index 形成运行期依赖环）。 */
export interface PreviousMdxIndex {
  readonly mdxModeActive: boolean;
  readonly mdxCandidateRanges: readonly SourceRange[] | null;
  readonly mdxTagRanges: readonly MdxTagRange[] | null;
  readonly records: readonly MarkdownRangeRecord[];
  readonly mdxRecords: readonly MarkdownRangeRecord[];
  overlapping(from: number, to: number): readonly MarkdownRangeRecord[];
}

/** 一次文档事务的 MDX 更新输入。 */
export interface MdxUpdateInput {
  readonly previous: PreviousMdxIndex;
  readonly transaction: Transaction;
  readonly mdxMode: boolean;
  readonly mdxAutoMode: boolean;
  readonly oldChangedRanges: readonly SourceRange[];
  readonly newChangedRanges: readonly SourceRange[];
  readonly oldDirty: readonly SourceRange[];
  /** 初步新脏区（在决定是否补全语法树之前由顶层节点范围算出）。 */
  readonly newDirty: readonly SourceRange[];
}

/** 一次文档事务的 MDX 更新决策结果。 */
export interface MdxUpdatePlan {
  readonly scan: MdxScanUpdate | null;
  readonly candidates: readonly SourceRange[] | null;
  readonly tags: readonly MdxTagRange[] | null;
  /** 当前状态的有效 MDX 模式（显式或自动模式有候选）。 */
  readonly active: boolean;
  readonly modeChanged: boolean;
  readonly candidateAffected: boolean;
  /** 是否需要完整 Lezer 语法树（覆盖度投影与 MDX 记录重建需要）。 */
  readonly requiresCompleteParse: boolean;
  /** 是否需要调用全量 micromark MDX 解析（仅受影响事务）。 */
  readonly extractElements: boolean;
}

function previousScanState(previous: PreviousMdxIndex): MdxScanState | null {
  if (previous.mdxCandidateRanges === null || previous.mdxTagRanges === null) {
    return null;
  }
  return {
    candidates: previous.mdxCandidateRanges,
    tags: previous.mdxTagRanges,
  };
}

function candidateTags(tags: readonly MdxTagRange[] | null): readonly MdxTagRange[] {
  return tags?.filter((tag) => tag.kind === "candidate") ?? [];
}

/** 这些记录承载 MDX 上下文边界：代码/原始 HTML 内部不按组件解析，但边界变动会影响整文解析。 */
const MDX_CONTEXT_RECORD_KINDS: ReadonlySet<string> = new Set([
  "html",
  "deferred-html",
  "deferred-code",
  "inline-code",
]);

function mdxContextAffected(input: MdxUpdateInput): boolean {
  const oldDoc = input.transaction.startState.doc;
  const newDoc = input.transaction.newDoc;
  for (const range of input.oldChangedRanges) {
    const oldText = oldDoc.sliceString(range.from, range.to);
    if (/[<{}]/.test(oldText)) return true;
    if (
      input.previous
        .overlapping(range.from, range.to)
        .some((record) => MDX_CONTEXT_RECORD_KINDS.has(record.kind))
    ) {
      return true;
    }
  }
  for (const range of input.newChangedRanges) {
    const newText = newDoc.sliceString(range.from, range.to);
    if (/[<{}]/.test(newText)) return true;
  }
  return false;
}

/**
 * 判断本次事务是否触碰候选标签：旧候选标签被旧变更命中（改坏/改回 br、
 * 组件头内编辑），或新候选标签进入新变更区间（新敲出/变成组件）。
 */
function isCandidateAffected(
  previousTags: readonly MdxTagRange[] | null,
  nextTags: readonly MdxTagRange[] | null,
  oldChangedRanges: readonly SourceRange[],
  newChangedRanges: readonly SourceRange[],
): boolean {
  const oldCandidates = candidateTags(previousTags);
  if (oldCandidates.length > 0) {
    for (const range of oldChangedRanges) {
      if (oldCandidates.some((tag) => touchesAny(tag, [range]))) {
        return true;
      }
    }
  }
  const nextCandidates = candidateTags(nextTags);
  if (nextCandidates.length > 0) {
    for (const range of newChangedRanges) {
      if (nextCandidates.some((tag) => touchesAny(tag, [range]))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 既有 `mdx-jsx` 记录是否会被本次脏区重建影响。
 * 旧脏区（旧坐标）直接查记录；新脏区（新坐标）查映射后的旧记录范围。
 */
export function mdxRecordsTouched(
  records: readonly MarkdownRangeRecord[],
  transaction: Transaction,
  oldDirty: readonly SourceRange[],
  newDirty: readonly SourceRange[],
): boolean {
  for (const record of records) {
    if (record.kind !== "mdx-jsx") {
      continue;
    }
    if (touchesAny(record.blockRange, oldDirty)) {
      return true;
    }
    const mapped = mapRange(record.blockRange, transaction.changes);
    if (mapped && touchesAny(mapped, newDirty)) {
      return true;
    }
  }
  return false;
}

/**
 * 计算事务的 MDX 更新计划。候选扫描始终只扩展变更行/相交标签上下文；
 * 全量 MDX 解析只在此处返回 `extractElements: true` 的受影响事务发生。
 */
export function planMdxUpdate(input: MdxUpdateInput): MdxUpdatePlan {
  const tracksCandidates = input.mdxMode || input.mdxAutoMode;
  const previous = previousScanState(input.previous);
  const scan = tracksCandidates
    ? updateMdxScanState(
        previous,
        input.transaction.changes,
        input.oldChangedRanges,
        input.transaction.newDoc.toString(),
        input.newChangedRanges,
      )
    : null;
  const candidates = scan?.state.candidates ?? null;
  const tags = scan?.state.tags ?? null;
  const active = input.mdxMode || (input.mdxAutoMode && (candidates?.length ?? 0) > 0);
  const modeChanged = active !== input.previous.mdxModeActive;
  const hasCandidates = (candidates?.length ?? 0) > 0;
  const checkStructure = active && hasCandidates;
  const candidateAffected =
    checkStructure && tracksCandidates
      ? isCandidateAffected(
          previous?.tags ?? null,
          tags,
          input.oldChangedRanges,
          input.newChangedRanges,
        )
      : false;
  const existingMdxTouched = checkStructure
    ? mdxRecordsTouched(
        input.previous.mdxRecords,
        input.transaction,
        input.oldDirty,
        input.newDirty,
      )
    : false;
  const contextAffected = checkStructure ? mdxContextAffected(input) : false;
  const mdxAffected =
    checkStructure && (modeChanged || candidateAffected || existingMdxTouched || contextAffected);
  return {
    scan,
    candidates,
    tags,
    active,
    modeChanged,
    candidateAffected,
    requiresCompleteParse: mdxAffected,
    extractElements: mdxAffected,
  };
}

/** 判断增量更新是否必须补全 Lezer 语法树。 */
export function requiresCompleteTreeParse(
  transaction: Transaction,
  previous: {
    readonly coverage: MarkdownParseCoverage;
    overlapping(from: number, to: number): readonly MarkdownRangeRecord[];
  },
  mdxRequiresCompleteParse: boolean,
): boolean {
  // MDX 只在本次事务真正影响候选/组件结构（planMdxUpdate 判定）时要求完整语法树；
  // 纯正文、只编辑合法 br、或组件块之外的输入继续走增量路径。
  if (mdxRequiresCompleteParse) return true;
  // The partial index cannot prove that a newly created block outside parser coverage is
  // absent. Recover complete coverage before applying structural edits to a partial index.
  if (!previous.coverage.complete) return true;
  let touchesTable = false;
  // `previous` 是旧文档的索引，只能用旧坐标（`fromA`/`toA`）查。
  // 用新坐标 `fromB`/`toB` 查旧索引会坐标系错配（漏判或误判）。
  transaction.changes.iterChangedRanges((fromA, toA) => {
    if (previous.overlapping(fromA, toA).some((record) => record.kind === "table")) {
      touchesTable = true;
    }
  });
  return touchesTable;
}

function mdxElementKey(from: number, to: number, fingerprint: string): string {
  return `${from}:${to}:${fingerprint}`;
}

/**
 * 校验全量 MDX 解析结果与可保留的旧 `mdx-jsx` 记录是否一一对应。
 *
 * `parseMdxJsxElements` 是整文解析：任一非法大写标签会让整篇 fail-closed 返回空，
 * 此时脏区之外的旧记录也必须删除；反过来此前 fail-closed、现在恢复合法时，
 * 原先被 HTML 路径接管的块也需整体重建。返回 false 表示要做一次全量索引重建。
 */
export function mdxRecordsAlignWithElements(input: {
  readonly records: readonly MarkdownRangeRecord[];
  readonly changes: Transaction["changes"];
  readonly oldDirty: readonly SourceRange[];
  readonly newDirty: readonly SourceRange[];
  readonly elements: readonly MdxJsxElement[];
  readonly source: string;
}): boolean {
  const previousMdx = input.records.filter((record) => record.kind === "mdx-jsx");
  const elementKeys = new Set(
    input.elements.map((element) =>
      mdxElementKey(
        element.from,
        element.to,
        fingerprintSource(input.source.slice(element.from, element.to)),
      ),
    ),
  );
  const mappedKeys = new Set<string>();
  for (const record of previousMdx) {
    if (touchesAny(record.blockRange, input.oldDirty)) {
      continue;
    }
    const mapped = mapRange(record.fullRange, input.changes);
    if (!mapped || touchesAny(mapped, input.newDirty)) {
      continue;
    }
    const key = mdxElementKey(mapped.from, mapped.to, record.sourceFingerprint);
    if (!elementKeys.has(key)) {
      return false;
    }
    mappedKeys.add(key);
  }
  for (const element of input.elements) {
    const range = { from: element.from, to: element.to };
    if (touchesAny(range, input.newDirty)) {
      continue;
    }
    const key = mdxElementKey(
      element.from,
      element.to,
      fingerprintSource(input.source.slice(element.from, element.to)),
    );
    if (!mappedKeys.has(key)) {
      return false;
    }
  }
  return true;
}
