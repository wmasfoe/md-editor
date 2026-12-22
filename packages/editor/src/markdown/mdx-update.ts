/**
 * @file mdx-update.ts
 * @description MDX 事务更新决策：决定原始/有效候选、候选扫描范围以及是否触发
 * 完整语法树/MDX 全量解析。
 *
 * 有效候选 = 原始大写标签候选中位于解析后的代码范围之外、且已被语法树覆盖的位置。
 * 触发条件（全部可观测、只针对受影响事务）：
 * 1. 有效 MDX 模式发生变化（如 `.md` 自动模式首次出现/移除最后一个有效候选）；
 * 2. 本次变更触碰已有有效候选标签，或新产生/移除有效候选；
 * 3. 本次脏区触碰既有 `mdx-jsx` 记录（组件头、children 或所在顶层块受影响）；
 * 4. 代码/原始 HTML 上下文边界变化，或代码之外出现可能影响 MDX 解析的 < { } 语法；
 * 5. 增量语法树覆盖度不完整后首次恢复（由 range-index 的 coverage 分支补充）。
 *
 * 代码内容内部的常规输入不触发全量 MDX 解析；只有 fence/反引号/缩进等可能改变
 * 候选归属或组件结构的边界编辑，以及真正组件区域的事务才进入全量路径。
 */

import type { Transaction } from "@codemirror/state";
import type {
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import type { MdxScanState, MdxScanUpdate, MdxTagRange } from "./extractors/mdx.ts";
import { mapRange, touchesAny } from "./extractors/common.ts";
import type { MdxJsxElement } from "./mdx-parse.ts";
import { fingerprintSource } from "./range-types.ts";
import {
  filtersMdxContextKind,
  isRangeInsideContext,
  resolveEffectiveMdxCandidates,
  type MdxContextRange,
} from "./mdx-context.ts";

/** 决策所需的最小上一轮索引视图（避免与 range-index 形成运行期依赖环）。 */
export interface PreviousMdxIndex {
  readonly mdxModeActive: boolean;
  readonly mdxCandidateRanges: readonly SourceRange[] | null;
  readonly mdxEffectiveCandidateRanges: readonly SourceRange[] | null;
  readonly mdxTagRanges: readonly MdxTagRange[] | null;
  readonly mdxContextRanges: readonly MdxContextRange[];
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
  /** 本次原始候选扫描结果（未追踪 MDX 时为 null）。 */
  readonly scan: MdxScanUpdate | null;
  /** 新文档解析后的代码/HTML 上下文范围。 */
  readonly contextRanges: readonly MdxContextRange[];
  /** 语法树实际覆盖到的边界；>= 该位置视为未解析（不能当正文证明）。 */
  readonly parsedBoundary: number;
  readonly codeBoundaryChanged: boolean;
  readonly htmlBoundaryChanged: boolean;
  readonly oldChangedRanges: readonly SourceRange[];
  readonly newChangedRanges: readonly SourceRange[];
  readonly oldDirty: readonly SourceRange[];
  /** 初步新脏区（在决定是否补全语法树之前由顶层节点范围算出）。 */
  readonly newDirty: readonly SourceRange[];
}

/** 一次文档事务的 MDX 更新决策结果。 */
export interface MdxUpdatePlan {
  readonly scan: MdxScanUpdate | null;
  /** 原始候选（仅词法扫描，含代码内标签）。 */
  readonly candidates: readonly SourceRange[] | null;
  /** 有效候选（排除代码范围与未覆盖位置，用于自动 MDX 判定与解析触发）。 */
  readonly effectiveCandidates: readonly SourceRange[] | null;
  readonly tags: readonly MdxTagRange[] | null;
  /** 当前状态的有效 MDX 模式（显式或自动模式存在有效候选）。 */
  readonly active: boolean;
  readonly modeChanged: boolean;
  readonly candidateAffected: boolean;
  readonly effectiveSetChanged: boolean;
  readonly contextAffected: boolean;
  /** 是否需要完整 Lezer 语法树（覆盖度投影与 MDX 记录重建需要）。 */
  readonly requiresCompleteParse: boolean;
  /** 是否需要调用全量 micromark MDX 解析（仅受影响事务）。 */
  readonly extractElements: boolean;
}

/** 供 range-index 构造增量候选扫描所需的上一轮原始状态。 */
export function previousMdxScanState(previous: PreviousMdxIndex): MdxScanState | null {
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

function effectiveCandidateTags(
  tags: readonly MdxTagRange[] | null,
  effectiveCandidates: readonly SourceRange[] | null,
): readonly MdxTagRange[] {
  if (!effectiveCandidates || effectiveCandidates.length === 0) return [];
  const starts = new Set(effectiveCandidates.map((candidate) => candidate.from));
  return candidateTags(tags).filter((tag) => starts.has(tag.from));
}

/**
 * 判断本次事务是否触碰有效候选标签：旧有效候选标签被旧变更命中，或新有效候选标签
 * 进入新变更区间。仅落在代码内的原始标签变化不会触发 MDX 路径。
 */
function isCandidateAffected(
  previousEffectiveTags: readonly MdxTagRange[],
  nextEffectiveTags: readonly MdxTagRange[],
  oldChangedRanges: readonly SourceRange[],
  newChangedRanges: readonly SourceRange[],
): boolean {
  for (const range of oldChangedRanges) {
    if (previousEffectiveTags.some((tag) => touchesAny(tag, [range]))) return true;
  }
  for (const range of newChangedRanges) {
    if (nextEffectiveTags.some((tag) => touchesAny(tag, [range]))) return true;
  }
  return false;
}

function candidateKey(range: SourceRange): string {
  return `${range.from}:${range.to}`;
}

/** 有效候选集合（按映射后的位置）是否发生变化，捕捉围栏/反引号导致的归属切换。 */
function effectiveCandidatesChanged(
  previous: readonly SourceRange[] | null,
  changes: Transaction["changes"],
  next: readonly SourceRange[],
): boolean {
  const previousKeys = new Set<string>();
  for (const candidate of previous ?? []) {
    const mapped = mapRange(candidate, changes);
    previousKeys.add(mapped ? candidateKey(mapped) : `removed:${candidateKey(candidate)}`);
  }
  if (previousKeys.size !== next.length) return true;
  for (const candidate of next) {
    if (!previousKeys.has(candidateKey(candidate))) return true;
  }
  return false;
}

function contextEditAffected(input: MdxUpdateInput, active: boolean): boolean {
  const previousCodeRanges = filtersMdxContextKind(input.previous.mdxContextRanges, "code");
  const nextCodeRanges = filtersMdxContextKind(input.contextRanges, "code");
  const insideUnchangedCode =
    !input.codeBoundaryChanged &&
    input.oldChangedRanges.every((range) => isRangeInsideContext(range, previousCodeRanges)) &&
    input.newChangedRanges.every((range) => isRangeInsideContext(range, nextCodeRanges));
  if (insideUnchangedCode) return false;

  const mdxInterest =
    active ||
    input.previous.mdxModeActive ||
    (input.scan?.state.candidates.length ?? 0) > 0 ||
    (input.previous.mdxCandidateRanges?.length ?? 0) > 0;
  if (input.codeBoundaryChanged && mdxInterest) return true;
  if (input.htmlBoundaryChanged && (active || input.previous.mdxModeActive)) return true;

  const oldDoc = input.transaction.startState.doc;
  const newDoc = input.transaction.newDoc;
  for (const range of input.oldChangedRanges) {
    if (/[<>{}\n]/.test(oldDoc.sliceString(range.from, range.to))) return true;
  }
  for (const range of input.newChangedRanges) {
    if (/[<>{}\n]/.test(newDoc.sliceString(range.from, range.to))) return true;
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

/** 记录内容是否真的被本轮变更命中（零长度插入要求严格在记录内部）。 */
export function mdxRecordsIntersectChangedRanges(
  records: readonly MarkdownRangeRecord[],
  changedRanges: readonly SourceRange[],
): boolean {
  for (const record of records) {
    if (record.kind !== "mdx-jsx") continue;
    for (const range of changedRanges) {
      if (range.from === range.to) {
        if (range.from > record.fullRange.from && range.from < record.fullRange.to) {
          return true;
        }
      } else if (record.fullRange.from < range.to && range.from < record.fullRange.to) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 计算事务的 MDX 更新计划。原始候选按行/标签上下文增量更新，有效候选进一步按
 * 解析后的代码范围与覆盖边界过滤；全量 MDX 解析只在此处返回 `extractElements: true`
 * 的受影响事务发生。
 */
export function planMdxUpdate(input: MdxUpdateInput): MdxUpdatePlan {
  const tracksCandidates = input.mdxMode || input.mdxAutoMode;
  const scan = tracksCandidates ? input.scan : null;
  const candidates = scan?.state.candidates ?? null;
  const tags = scan?.state.tags ?? null;
  const codeRanges = filtersMdxContextKind(input.contextRanges, "code");
  const effectiveCandidates =
    candidates === null
      ? null
      : resolveEffectiveMdxCandidates({
          candidates,
          codeRanges,
          parsedBoundary: input.parsedBoundary,
          previousEffectiveCandidates: input.previous.mdxEffectiveCandidateRanges,
          changes: input.transaction.changes,
        });
  const effectiveCount = effectiveCandidates?.length ?? 0;
  const active = input.mdxMode || (input.mdxAutoMode && effectiveCount > 0);
  const modeChanged = active !== input.previous.mdxModeActive;
  const hasEffectiveCandidates = effectiveCount > 0;
  const checkStructure = active && hasEffectiveCandidates;

  const previousEffectiveTags = effectiveCandidateTags(
    input.previous.mdxTagRanges,
    input.previous.mdxEffectiveCandidateRanges,
  );
  const nextEffectiveTags = effectiveCandidateTags(tags, effectiveCandidates);
  const candidateAffected = checkStructure
    ? isCandidateAffected(
        previousEffectiveTags,
        nextEffectiveTags,
        input.oldChangedRanges,
        input.newChangedRanges,
      )
    : false;
  const effectiveSetChanged =
    tracksCandidates &&
    effectiveCandidates !== null &&
    effectiveCandidatesChanged(
      input.previous.mdxEffectiveCandidateRanges,
      input.transaction.changes,
      effectiveCandidates,
    );
  const existingMdxTouched = checkStructure
    ? mdxRecordsIntersectChangedRanges(input.previous.mdxRecords, input.oldChangedRanges) ||
      mdxRecordsIntersectChangedRanges(input.previous.mdxRecords, input.newChangedRanges)
    : false;
  const contextAffected = contextEditAffected(input, active);
  const mdxAffected =
    checkStructure &&
    (modeChanged ||
      candidateAffected ||
      effectiveSetChanged ||
      existingMdxTouched ||
      contextAffected);
  const requiresCompleteParse =
    mdxAffected ||
    ((input.codeBoundaryChanged || input.htmlBoundaryChanged) &&
      (active || input.previous.mdxModeActive));
  return {
    scan,
    candidates,
    effectiveCandidates,
    tags,
    active,
    modeChanged,
    candidateAffected,
    effectiveSetChanged,
    contextAffected,
    requiresCompleteParse,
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
  // 纯正文、代码内容输入、只编辑合法 br 或组件块之外的输入继续走增量路径。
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
