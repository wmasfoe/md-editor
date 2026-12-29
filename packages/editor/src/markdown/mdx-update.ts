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

import type { Text, Transaction } from "@codemirror/state";
import type {
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import type { MdxScanState, MdxScanUpdate, MdxTagRange } from "./extractors/mdx.ts";
import { mapRange, rangesTouch, touchesAny } from "./extractors/common.ts";
import { hasCompleteMdxExpression, type MdxJsxElement } from "./mdx-parse.ts";
import { hasMdxModuleStart } from "./mdx-module-ranges.ts";
import { fingerprintSource } from "./range-types.ts";
import {
  filtersMdxContextKind,
  isRangeInsideContext,
  mdxRangesChanged,
  resolveEffectiveMdxCandidates,
  type MdxContextRange,
} from "./mdx-context.ts";

/** A bounded, standalone expression can be rechecked without reparsing later blocks. */
export function mdxCodeBoundariesChanged(
  transaction: Transaction,
  edits: readonly { readonly oldRange: SourceRange; readonly newRange: SourceRange }[],
  codeRanges: readonly SourceRange[],
  mayHaveCode: boolean,
): boolean {
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.newDoc;
  return edits.some(({ oldRange, newRange }) => {
    const code = codeRanges.find((range) => rangesTouch(range, oldRange));
    if (!code) {
      return (
        mayHaveCode &&
        (touchesMdxCodeBoundary(oldDoc, oldRange) || touchesMdxCodeBoundary(newDoc, newRange))
      );
    }
    const line = oldDoc.lineAt(code.from);
    // A range that reaches EOF may represent an unclosed expression. Avoid the
    // fast path for containers, ESM, or Markdown/JSX syntax that can hide tags.
    if (
      code.to === oldDoc.length ||
      code.from !== line.from ||
      code.to !== line.to ||
      !line.text.startsWith("{") ||
      /[<`]/u.test(line.text) ||
      oldRange.from <= code.from ||
      oldRange.to >= code.to ||
      !/^[\p{L}\p{N}_ ]*$/u.test(
        oldDoc.sliceString(oldRange.from, oldRange.to) +
          newDoc.sliceString(newRange.from, newRange.to),
      )
    )
      return true;
    const mapped = mapRange(code, transaction.changes);
    return !mapped || !hasCompleteMdxExpression(newDoc.sliceString(mapped.from, mapped.to));
  });
}

function touchesMdxCodeBoundary(doc: Text, { from, to }: SourceRange): boolean {
  return (
    /[{}<>"'$`\\/*()[\];\r\n\u2028\u2029]/u.test(doc.sliceString(from, to)) ||
    hasMdxModuleStart(doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to), true)
  );
}

/** 决策所需的最小上一轮索引视图（避免与 range-index 形成运行期依赖环）。 */
export interface PreviousMdxIndex {
  readonly mdxModeActive: boolean;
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
}

/** 一次文档事务的 MDX 更新决策结果。 */
export interface MdxUpdatePlan {
  readonly scan: MdxScanState | null;
  /** 有效候选（排除代码范围与未覆盖位置，用于自动 MDX 判定与解析触发）。 */
  readonly effectiveCandidates: readonly SourceRange[] | null;
  /** 当前状态的有效 MDX 模式（显式或自动模式存在有效候选）。 */
  readonly active: boolean;
  /** 是否需要完整 Lezer 语法树（覆盖度投影与 MDX 记录重建需要）。 */
  readonly requiresCompleteParse: boolean;
  /** 是否需要调用全量 micromark MDX 解析（仅受影响事务）。 */
  readonly extractElements: boolean;
}

/** Find edits hitting candidate tags verified by the Markdown tree. */
function touchesEffectiveTag(
  tags: readonly MdxTagRange[] | null,
  effectiveCandidates: readonly SourceRange[] | null,
  edits: readonly SourceRange[],
): boolean {
  if (!tags || !effectiveCandidates?.length) return false;
  const starts = new Set(effectiveCandidates.map((candidate) => candidate.from));
  return tags.some(
    (tag) => tag.kind === "candidate" && starts.has(tag.from) && touchesAny(tag, edits),
  );
}

function contextEditAffected(
  input: MdxUpdateInput,
  nextCodeRanges: readonly SourceRange[],
): boolean {
  const previousCodeRanges = filtersMdxContextKind(input.previous.mdxContextRanges, "code");
  const insideUnchangedCode =
    !input.codeBoundaryChanged &&
    input.oldChangedRanges.every((range) => isRangeInsideContext(range, previousCodeRanges)) &&
    input.newChangedRanges.every((range) => isRangeInsideContext(range, nextCodeRanges));
  if (insideUnchangedCode) return false;

  if (input.codeBoundaryChanged || input.htmlBoundaryChanged) return true;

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
  mdxRecords: readonly MarkdownRangeRecord[],
  transaction: Transaction,
  oldDirty: readonly SourceRange[],
  newDirty: readonly SourceRange[],
): boolean {
  for (const record of mdxRecords) {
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
  mdxRecords: readonly MarkdownRangeRecord[],
  changedRanges: readonly SourceRange[],
): boolean {
  for (const record of mdxRecords) {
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
  const scan = input.scan?.state ?? null;
  const codeRanges = filtersMdxContextKind(input.contextRanges, "code");
  const effectiveCandidates =
    scan === null
      ? null
      : resolveEffectiveMdxCandidates({
          candidates: scan.candidates,
          codeRanges,
          parsedBoundary: input.parsedBoundary,
          previousEffectiveCandidates: input.previous.mdxEffectiveCandidateRanges,
          changes: input.transaction.changes,
        });
  const effectiveCount = effectiveCandidates?.length ?? 0;
  const active = input.mdxMode || (input.mdxAutoMode && effectiveCount > 0);
  const { previous, oldChangedRanges, newChangedRanges } = input;
  const mdxAffected =
    active &&
    effectiveCandidates !== null &&
    effectiveCount > 0 &&
    (active !== previous.mdxModeActive ||
      touchesEffectiveTag(
        previous.mdxTagRanges,
        previous.mdxEffectiveCandidateRanges,
        oldChangedRanges,
      ) ||
      touchesEffectiveTag(scan?.tags ?? null, effectiveCandidates, newChangedRanges) ||
      mdxRangesChanged(
        previous.mdxEffectiveCandidateRanges ?? [],
        input.transaction.changes,
        effectiveCandidates,
      ) ||
      mdxRecordsIntersectChangedRanges(previous.mdxRecords, oldChangedRanges) ||
      mdxRecordsIntersectChangedRanges(previous.mdxRecords, newChangedRanges) ||
      contextEditAffected(input, codeRanges));
  const requiresCompleteParse =
    mdxAffected ||
    ((input.codeBoundaryChanged || input.htmlBoundaryChanged) &&
      (active || input.previous.mdxModeActive));
  return {
    scan,
    effectiveCandidates,
    active,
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
  readonly mdxRecords: readonly MarkdownRangeRecord[];
  readonly changes: Transaction["changes"];
  readonly oldDirty: readonly SourceRange[];
  readonly newDirty: readonly SourceRange[];
  readonly elements: readonly MdxJsxElement[];
  readonly source: string;
}): boolean {
  const mappedKeys = new Set<string>();
  for (const record of input.mdxRecords) {
    if (touchesAny(record.blockRange, input.oldDirty)) {
      continue;
    }
    const mapped = mapRange(record.fullRange, input.changes);
    if (!mapped || touchesAny(mapped, input.newDirty)) {
      continue;
    }
    mappedKeys.add(mdxElementKey(mapped.from, mapped.to, record.sourceFingerprint));
  }
  const elementKeys = new Set<string>();
  for (const element of input.elements) {
    if (touchesAny(element, input.newDirty)) continue;
    const { from, to } = element;
    const key = mdxElementKey(from, to, fingerprintSource(input.source.slice(from, to)));
    if (!mappedKeys.has(key)) return false;
    elementKeys.add(key);
  }
  return mappedKeys.size === elementKeys.size;
}
