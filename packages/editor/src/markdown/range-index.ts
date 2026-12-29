/**
 * @file range-index.ts
 * @description Markdown 文档语法范围索引（Range Index）核心模块。
 *
 * ## 架构角色
 * Range Index 是 WYSIWYG 渲染管道的结构化骨架：
 * 1. 在 Lezer AST 解析树之上构建块级与内联语法范围记录（`MarkdownRangeRecord`）；
 * 2. 维护区间前缀最大值数组（`#prefixMaximumEnds`），通过二分查找实现 O(log N + K) 的点查与重叠查询；
 * 3. 作为 CodeMirror `StateField` 运行，并在文档发生编辑时，通过脏区间合并（Dirty Blocks）
 *    与不可变映射（`mapRecord`）提供毫秒级的高效增量重建。
 *
 * 各语法类型的深度提取逻辑已拆分至 `extractors/` 子模块（代码块、表格、警示块、Frontmatter、MDX 等）。
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  Facet,
  StateEffect,
  StateField,
  type EditorState,
  type Text,
  type Transaction,
} from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { findFrontmatterSourceRange } from "@md-editor/markdown-fidelity";
import { getWysiwygDiagnostics } from "../diagnostics.ts";
import type { MdxDocumentProjection } from "./mdx-parse.ts";
import { SyntaxPluginRegistry } from "@md-editor/plugin-sdk/syntax";
import type {
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  MarkdownSyntaxKind,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import { freezeSourceRange, sourceRangeContains, sourceRangesOverlap } from "./range-types.ts";
import {
  insertRecord,
  mapRange,
  mergeRanges,
  rangesTouch,
  touchesAny,
} from "./extractors/common.ts";
import { coverageOfTree, projectCoverage } from "./coverage.ts";
import { mergeSortedRecords } from "./record-merge.ts";
import { createFrontmatterRecord } from "./extractors/frontmatter.ts";
import {
  collectMdxProjection,
  collectMdxScanState,
  createMdxRecord,
  filterMdxElementsByCandidates,
  filterMdxElementsByRanges,
  updateMdxScanState,
  type MdxTagRange,
} from "./extractors/mdx.ts";
import {
  collectMdxContextRangesFromTree,
  contextRangesFromRecords,
  filterMdxCandidatesByContext,
  filtersMdxContextKind,
  mdxRangesChanged,
  updateMdxContextRanges,
  type MdxContextRange,
} from "./mdx-context.ts";
import { hasMdxModuleStart } from "./mdx-module-ranges.ts";
import {
  mdxRecordsAlignWithElements,
  mdxRecordsIntersectChangedRanges,
  mdxRecordsTouched,
  planMdxUpdate,
  previousMdxScanState,
  requiresCompleteTreeParse,
  type MdxUpdatePlan,
} from "./mdx-update.ts";
import { mapRecord } from "./range-map.ts";
import { visitParserNode } from "./range-visitor.ts";
import * as reference from "./reference-definition-sync.ts";
import {
  collectChangedRanges,
  computeNewDirtyRanges,
  expandOldDirtyRange,
  findFirstCandidate,
  getTopLevelRanges,
} from "./range-dirty.ts";

/**
 * 构建 Markdown 范围索引的配置选项。
 */
export interface MarkdownRangeIndexBuildOptions {
  /** 语法树解析覆盖范围与完整度标记 */
  readonly coverage?: MarkdownParseCoverage;
  /** 索引版本号（单调递增） */
  readonly version?: number;
  /** 仅针对指定的脏区间执行局部重解析（增量构建时使用） */
  readonly includeRanges?: readonly SourceRange[];
  /** MDX 模式：大写 JSX 标签（如 `<Callout/>`）按组件解析，纯 Markdown 下作为普通 HTML */
  readonly mdxMode?: boolean;
  /** `.md` 自动 MDX 模式：仅在存在真实大写组件候选时启用 MDX 解析。 */
  readonly mdxAutoMode?: boolean;
  /** 外部语法扩展插件注册中心 */
  readonly pluginRegistry?: SyntaxPluginRegistry;
  /** 增量构建复用/更新后的 MDX 大写标签候选起点；非 MDX 为 null。 */
  readonly mdxCandidateRanges?: readonly SourceRange[] | null;
  /** 增量构建复用/更新后的有效 MDX 候选（排除代码范围与未覆盖位置）。 */
  readonly mdxEffectiveCandidateRanges?: readonly SourceRange[] | null;
  /** 增量构建复用/更新后的 MDX 大写标签范围（含合法 br）。 */
  readonly mdxTagRanges?: readonly MdxTagRange[] | null;
  /** 已知的 MDX 元素和源码保留范围，供增量构建复用。 */
  readonly mdxProjection?: MdxDocumentProjection;
  /** 增量为保留的既有 mdx-jsx 记录范围：重建脏区时跳过覆盖它们的 HTML 节点。 */
  readonly mdxProtectedRanges?: readonly SourceRange[];
  /** 已解析的代码/HTML 上下文范围（增量路径复用，避免 build 再遍历整树）。 */
  readonly mdxContextRanges?: readonly MdxContextRange[];
  /** 增量构建时复用/预计算的引用定义上下文（缺省时从当前语法树全量采集）。 */
  readonly referenceContext?: reference.ReferenceBuildContext;
}

/**
 * Markdown 文档结构化范围索引。
 * 维护全文档所有语法块及原子标记的有序记录，提供快速空间范围查找。
 */
export class MarkdownRangeIndex {
  /** 所有解析生成的语法范围记录（已排序并冻结） */
  readonly records: readonly MarkdownRangeRecord[];
  /** 解析覆盖情况 */
  readonly coverage: MarkdownParseCoverage;
  /** 构建时文档的总长度 */
  readonly documentLength: number;
  /** 索引版本号 */
  readonly version: number;
  /** 用于二分搜索的前缀最大右边界数组 */
  readonly #prefixMaximumEnds: readonly number[];
  /** ID 到记录的快速映射表 */
  readonly #recordsById: ReadonlyMap<string, MarkdownRangeRecord>;
  /** 原始 MDX 大写标签候选起点缓存（仅词法扫描）；非 MDX 模式为 null。 */
  readonly mdxCandidateRanges: readonly SourceRange[] | null;
  /** 有效 MDX 候选（排除代码块/行内代码与语法树未覆盖位置）；非 MDX 模式为 null。 */
  readonly mdxEffectiveCandidateRanges: readonly SourceRange[] | null;
  /** 解析后的代码/HTML 上下文范围（供增量更新映射与边界比较）。 */
  readonly mdxContextRanges: readonly MdxContextRange[];
  /** MDX 大写标签范围缓存（候选标签 + 合法 br 标签）；非 MDX 模式为 null。 */
  readonly mdxTagRanges: readonly MdxTagRange[] | null;
  /** 当前文档的有效 MDX 模式（显式模式或自动模式存在候选）。 */
  readonly mdxModeActive: boolean;
  /** 已排序记录中的 MDX 组件记录子集（增量更新避免每键全表扫描 kind）。 */
  readonly mdxRecords: readonly MarkdownRangeRecord[];
  readonly mdxSourceOnlyCallouts: readonly SourceRange[];
  /** JavaScript ranges whose contents can change the safety of later Callout projections. */
  readonly mdxCodeRanges: readonly SourceRange[];
  /** Existing footnote definitions, collected during indexing without a second document pass. */
  readonly footnoteDefinitions: readonly MarkdownRangeRecord[];
  constructor(
    records: readonly MarkdownRangeRecord[],
    coverage: MarkdownParseCoverage,
    documentLength: number,
    version: number,
    mdxCandidateRanges: readonly SourceRange[] | null = null,
    mdxTagRanges: readonly MdxTagRange[] | null = null,
    mdxModeActive = false,
    mdxEffectiveCandidateRanges: readonly SourceRange[] | null = null,
    mdxContextRanges: readonly MdxContextRange[] | null = null,
    mdxProjection?: MdxDocumentProjection,
  ) {
    this.records = Object.freeze([...records]);
    this.coverage = Object.freeze({ ...coverage });
    this.documentLength = documentLength;
    this.version = version;
    this.mdxCandidateRanges = mdxCandidateRanges ? Object.freeze([...mdxCandidateRanges]) : null;
    this.mdxEffectiveCandidateRanges = mdxEffectiveCandidateRanges
      ? Object.freeze([...mdxEffectiveCandidateRanges])
      : null;
    this.mdxTagRanges = mdxTagRanges
      ? Object.freeze(mdxTagRanges.map((tag) => Object.freeze({ ...tag })))
      : null;
    this.mdxModeActive = mdxModeActive;
    this.mdxRecords = Object.freeze(this.records.filter((record) => record.kind === "mdx-jsx"));
    this.mdxSourceOnlyCallouts = Object.freeze(
      mdxProjection?.sourceOnlyCallouts.map(freezeSourceRange) ?? [],
    );
    this.mdxCodeRanges = Object.freeze(mdxProjection?.codeRanges.map(freezeSourceRange) ?? []);
    const contextRanges = mdxContextRanges ?? contextRangesFromRecords(this.records);
    this.mdxContextRanges = Object.freeze(contextRanges.map((range) => Object.freeze(range)));
    const prefixMaximumEnds: number[] = [];
    const recordsById = new Map<string, MarkdownRangeRecord>();
    const footnoteDefinitions: MarkdownRangeRecord[] = [];
    let maximumEnd = 0;
    for (const record of this.records) {
      maximumEnd = Math.max(maximumEnd, record.fullRange.to);
      prefixMaximumEnds.push(maximumEnd);
      recordsById.set(record.id, record);
      if (record.kind === "footnote" && record.nodeName === "FootnoteDefinition") {
        footnoteDefinitions.push(record);
      }
    }
    this.#prefixMaximumEnds = Object.freeze(prefixMaximumEnds);
    this.#recordsById = recordsById;
    this.footnoteDefinitions = Object.freeze(footnoteDefinitions);
    Object.freeze(this);
  }

  /**
   * 查询包含指定字符偏移量的所有记录。
   *
   * @param position - 文档中的字符偏移位置
   * @returns 覆盖该位置的记录列表
   */
  at(position: number): readonly MarkdownRangeRecord[] {
    return this.overlapping(position, position);
  }

  /**
   * 空间区间重叠查询：检索与指定 [from, to] 区间存在重叠的所有语法记录。
   * 利用二分查找定位首个可能相交的记录，实现次线性时间开销。
   *
   * @param from - 查询区间起始点
   * @param to - 查询区间结束点
   * @returns 相交记录数组
   */
  overlapping(from: number, to: number): readonly MarkdownRangeRecord[] {
    const query = { from, to };
    const records: MarkdownRangeRecord[] = [];
    const firstCandidate = findFirstCandidate(this.#prefixMaximumEnds, from);
    for (let index = firstCandidate; index < this.records.length; index += 1) {
      const record = this.records[index];
      if (record.fullRange.from > to || (from !== to && record.fullRange.from >= to)) {
        break;
      }
      if (
        from === to
          ? sourceRangeContains(record.fullRange, from)
          : sourceRangesOverlap(record.fullRange, query)
      ) {
        records.push(record);
      }
    }
    return Object.freeze(records);
  }

  /**
   * 闭区间“触及”查询：检索与 `[from, to]` **闭区间**相交或相邻的一切记录。
   *
   * 与 `overlapping()` 的差别（二者语义必须并存，不得合并）：
   * - `overlapping()` 对范围查询用**严格重叠**（`sourceRangesOverlap`），并在
   *   `record.fullRange.from >= to` 处提前 break——这是**全局激活契约**（atomic /
   *   protected ranges / link reveal 共用），一字不得改。
   * - `touching()` 用**闭区间**（`record.fullRange.from <= to && record.fullRange.to >= from`），
   *   使“光标/选区紧贴记录首尾外侧”也命中，专供四类内置行内标记的**源码显形**判定。
   * - 折叠光标下两者等价（都退化为 `sourceRangeContains`），差别只在范围选区贴边。
   *
   * 仅与 `overlapping()` 共享候选定位 helper `findFirstCandidate`（`prefixMaximumEnds`
   * 保证所有可能触及的候选都在该下标之后），循环体各自独立，以免一处修改影响两处。
   */
  touching(from: number, to: number): readonly MarkdownRangeRecord[] {
    const records: MarkdownRangeRecord[] = [];
    const firstCandidate = findFirstCandidate(this.#prefixMaximumEnds, from);
    for (let index = firstCandidate; index < this.records.length; index += 1) {
      const record = this.records[index];
      // 闭区间：记录起点超过查询终点才可能越过，此处不含 `>=` 提前 break。
      if (record.fullRange.from > to) {
        break;
      }
      if (record.fullRange.to >= from) {
        records.push(record);
      }
    }
    return Object.freeze(records);
  }

  /**
   * 按语法种类（kind）过滤记录。
   *
   * @param kind - 语法种类（如 'code-block'、'table'、'frontmatter' 等）
   */
  byKind(kind: MarkdownSyntaxKind): readonly MarkdownRangeRecord[] {
    return Object.freeze(this.records.filter((record) => record.kind === kind));
  }

  /**
   * 根据唯一 record ID 检索单条记录。
   */
  get(id: string): MarkdownRangeRecord | null {
    return this.#recordsById.get(id) ?? null;
  }
}

/**
 * 触发强制刷新 Markdown 语法树覆盖度的 StateEffect。
 */
export const refreshMarkdownParseCoverageEffect = StateEffect.define<null>();

/**
 * 文档是否为 MDX 模式的 Facet。
 * MDX 模式下大写标签(`<Callout/>`)按组件解析；纯 Markdown 模式下大写标签保持 HTML 路径。
 */
export const mdxModeFacet = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
});

/**
 * `.md` 自动 MDX 模式的 Facet：候选状态由编辑器增量维护，仅在存在真实大写组件候选时
 * 启用 MDX 解析（与显式 `mdxModeFacet` 取并集）。
 */
export const mdxAutoModeFacet = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
});

/**
 * 当前状态是否处于有效 MDX 模式。
 * 自动模式读取索引里维护的候选状态（`mdxModeActive`），不重复扫描源码。
 */
export function isMdxModeActive(
  state: EditorState,
  index = state.field(markdownRangeIndexField, false),
): boolean {
  if (state.facet(mdxModeFacet)) return true;
  if (!state.facet(mdxAutoModeFacet)) return false;
  return index?.mdxModeActive ?? false;
}

/**
 * 语法插件注册中心 Facet，用于向 Range Index 注入自定义节点策略与元数据解析器。
 * @internal
 */
export const syntaxPluginRegistryFacet = Facet.define<SyntaxPluginRegistry, SyntaxPluginRegistry>({
  combine: (values) => values[0] ?? new SyntaxPluginRegistry(),
});

/**
 * CodeMirror StateField：维护当前编辑器状态的 `MarkdownRangeIndex` 单例。
 * 在文档修改或语法树覆盖度刷新时自动更新。
 * @internal
 */
export const markdownRangeIndexField = StateField.define<MarkdownRangeIndex>({
  create(state) {
    const diagnostics = getWysiwygDiagnostics(state);
    diagnostics?.recordFullIndexBuild();
    const mdxMode = state.facet(mdxModeFacet);
    const mdxAutoMode = state.facet(mdxAutoModeFacet);
    if (mdxMode || mdxAutoMode) {
      diagnostics?.recordMdxCandidateScan({ fullScan: true, scannedChars: state.doc.length });
    }
    const tree = ensureSyntaxTree(state, state.doc.length, 5_000) ?? syntaxTree(state);
    return buildMarkdownRangeIndex(state.doc.toString(), tree, {
      // 覆盖度必须由**这棵** tree 推导（不能回头读 syntaxTree 快照）。
      coverage: coverageOfTree(tree, state.doc.length),
      mdxMode,
      mdxAutoMode,
      pluginRegistry: state.facet(syntaxPluginRegistryFacet),
    });
  },
  update(previous, transaction) {
    const diagnostics = getWysiwygDiagnostics(transaction.state);
    if (transaction.docChanged) {
      return updateMarkdownRangeIndex(previous, transaction);
    }

    if (transaction.effects.some((effect) => effect.is(refreshMarkdownParseCoverageEffect))) {
      diagnostics?.recordParseCoverageRefresh();
      diagnostics?.recordFullIndexBuild();
      const mdxMode = transaction.state.facet(mdxModeFacet);
      const mdxAutoMode = transaction.state.facet(mdxAutoModeFacet);
      if (mdxMode || mdxAutoMode) {
        diagnostics?.recordMdxCandidateScan({
          fullScan: true,
          scannedChars: transaction.state.doc.length,
        });
      }
      const tree =
        ensureSyntaxTree(transaction.state, transaction.state.doc.length, 5_000) ??
        syntaxTree(transaction.state);
      return buildMarkdownRangeIndex(transaction.newDoc.toString(), tree, {
        coverage: coverageOfTree(tree, transaction.state.doc.length),
        version: previous.version + 1,
        mdxMode,
        mdxAutoMode,
        pluginRegistry: transaction.state.facet(syntaxPluginRegistryFacet),
      });
    }

    return previous;
  },
});

/**
 * 全量或指定区间构建 MarkdownRangeIndex。
 *
 * @param source - Markdown 文档源文本
 * @param tree - Lezer 语法分析树
 * @param options - 构建选项
 * @returns 构造完成的不可变索引对象
 */
export function buildMarkdownRangeIndex(
  source: string,
  tree: Tree,
  options: MarkdownRangeIndexBuildOptions = {},
): MarkdownRangeIndex {
  const coverage = options.coverage ?? {
    to: Math.min(tree.length, source.length),
    complete: tree.length >= source.length,
  };
  const frontmatter = findFrontmatterSourceRange(source);
  const pass = reference.pass(source, tree, options.referenceContext);
  const records: MarkdownRangeRecord[] = [];
  // MDX 组件(micromark 无 acorn)优先于 CM6 HTMLBlock/HTMLTag:
  // `<Callout>` 会被 lang-markdown 当成 HTML 节点,由 mdx-jsx record 接管。
  // 仅 MDX 模式（显式或 `.md` 自动模式存在候选）启用;纯 Markdown 下大写标签是合法 HTML。
  const trackMdxCandidates = options.mdxMode === true || options.mdxAutoMode === true;
  let mdxCandidateRanges: readonly SourceRange[] | null = null;
  let mdxEffectiveCandidateRanges: readonly SourceRange[] | null = null;
  let mdxTagRanges: readonly MdxTagRange[] | null = null;
  let mdxContextRanges: readonly MdxContextRange[] = [];
  if (trackMdxCandidates) {
    mdxContextRanges = options.mdxContextRanges ?? collectMdxContextRangesFromTree(tree);
    if (options.mdxCandidateRanges !== undefined || options.mdxTagRanges !== undefined) {
      mdxCandidateRanges = options.mdxCandidateRanges ?? [];
      mdxTagRanges = options.mdxTagRanges ?? [];
    } else {
      const scan = collectMdxScanState(source);
      mdxCandidateRanges = scan.candidates;
      mdxTagRanges = scan.tags;
    }
    if (options.mdxEffectiveCandidateRanges !== undefined) {
      mdxEffectiveCandidateRanges = options.mdxEffectiveCandidateRanges ?? [];
    } else {
      mdxEffectiveCandidateRanges = filterMdxCandidatesByContext(
        mdxCandidateRanges ?? [],
        filtersMdxContextKind(mdxContextRanges, "code"),
        Math.min(tree.length, source.length),
      );
    }
  }
  const mdxModeActive =
    options.mdxMode === true ||
    (options.mdxAutoMode === true && (mdxEffectiveCandidateRanges?.length ?? 0) > 0);
  const includeRanges = options.includeRanges ?? null;
  // 显式 .mdx 保留整文解析器语义；自动 .md 只用有效候选（排除代码内标签）触发/过滤。
  const parseCandidates =
    options.mdxMode === true ? mdxCandidateRanges : mdxEffectiveCandidateRanges;
  const mdxProjection =
    options.mdxProjection ??
    (mdxModeActive
      ? collectMdxProjection(source, parseCandidates, mdxEffectiveCandidateRanges, mdxTagRanges)
      : { elements: [], sourceOnlyCallouts: [], codeRanges: [] });
  const parsedElements = filterMdxElementsByRanges(mdxProjection.elements, includeRanges);
  const mdxElements =
    options.mdxMode === true
      ? parsedElements
      : filterMdxElementsByCandidates(parsedElements, mdxEffectiveCandidateRanges ?? []);
  const mdxSkipRanges: readonly SourceRange[] = [
    ...mdxElements.map((element) => ({ from: element.from, to: element.to })),
    ...(options.mdxProtectedRanges ?? []),
  ];
  visitParserNode(
    tree.topNode,
    source,
    frontmatter,
    coverage,
    options.includeRanges ?? null,
    { from: 0, to: Math.min(tree.length, source.length) },
    records,
    { skipRanges: mdxSkipRanges, sourceOnlyRanges: mdxProjection.sourceOnlyCallouts },
    pass,
    options.pluginRegistry,
  );
  if (frontmatter) {
    insertRecord(records, createFrontmatterRecord(frontmatter, source, coverage));
  }
  for (const element of mdxElements) {
    insertRecord(records, createMdxRecord(element, source, coverage));
  }
  const index = new MarkdownRangeIndex(
    records,
    coverage,
    source.length,
    options.version ?? 1,
    mdxCandidateRanges,
    mdxTagRanges,
    mdxModeActive,
    mdxEffectiveCandidateRanges,
    trackMdxCandidates ? mdxContextRanges : null,
    mdxProjection,
  );
  return reference.attach(index, pass.finish());
}

/**
 * 增量更新 MarkdownRangeIndex：
 * 1. 搜集变更区间并扩展旧/新脏区间（dirty ranges）；
 * 2. 复用未变动的历史记录（通过 `mapRecord` 进行偏移调整并验证指纹）；
 * 3. 仅对脏区间进行语法节点重解析并合并。
 */
function updateMarkdownRangeIndex(
  previous: MarkdownRangeIndex,
  transaction: Transaction,
): MarkdownRangeIndex {
  const diagnostics = getWysiwygDiagnostics(transaction.state);
  const oldDoc = transaction.startState.doc;
  const newDoc = transaction.newDoc;
  const oldSource = oldDoc.toString();
  const newSource = newDoc.toString();
  const changedRanges = collectChangedRanges(transaction);
  const oldChangedRanges = changedRanges.map(({ oldRange }) => oldRange);
  const newChangedRanges = changedRanges.map(({ newRange }) => newRange);
  const mdxMode = transaction.state.facet(mdxModeFacet);
  const mdxAutoMode = transaction.state.facet(mdxAutoModeFacet);
  const tracksMdxCandidates = mdxMode || mdxAutoMode;
  const mayHaveCallouts =
    tracksMdxCandidates && (oldSource.includes("<Callout") || newSource.includes("<Callout"));
  const oldFrontmatter = mayHaveCallouts ? findFrontmatterSourceRange(oldSource) : null;
  const newFrontmatter = mayHaveCallouts ? findFrontmatterSourceRange(newSource) : null;
  // The MDX code scan starts after frontmatter. Compare that starting point in new
  // coordinates so typing within an unchanged fence leaves the MDX index incremental.
  const frontmatterBoundaryChanged =
    oldFrontmatter?.status !== newFrontmatter?.status ||
    (oldFrontmatter !== null &&
      transaction.changes.mapPos(oldFrontmatter.fullRange.to, -1) !== newFrontmatter?.fullRange.to);
  const oldDirty = mergeRanges(
    oldChangedRanges.map((oldRange) =>
      expandOldDirtyRange(transaction.startState.doc, oldRange, previous.records),
    ),
  );
  const preliminaryTree = syntaxTree(transaction.state);
  const preliminaryTopLevelRanges = getTopLevelRanges(preliminaryTree);
  const newDirtyInput = {
    oldSource,
    newSource,
    oldChangedRanges: changedRanges,
    newChangedRanges,
    oldDirty,
    doc: transaction.newDoc,
    changes: transaction.changes,
  };
  const preliminaryNewDirty = computeNewDirtyRanges({
    ...newDirtyInput,
    topLevelRanges: preliminaryTopLevelRanges,
  });
  const scanUpdate = tracksMdxCandidates
    ? updateMdxScanState(
        previousMdxScanState(previous),
        transaction.changes,
        oldChangedRanges,
        newSource,
        newChangedRanges,
      )
    : null;
  if (scanUpdate) {
    diagnostics?.recordMdxCandidateScan({
      fullScan: scanUpdate.fullScan,
      scannedChars: scanUpdate.scannedChars,
    });
  }
  const planForTree = (
    treeForMdx: Tree,
    dirty: readonly SourceRange[],
    fullContext: boolean,
  ): { readonly plan: MdxUpdatePlan; readonly contextRanges: readonly MdxContextRange[] } => {
    const contextRanges = tracksMdxCandidates
      ? fullContext
        ? collectMdxContextRangesFromTree(treeForMdx)
        : updateMdxContextRanges(
            previous.mdxContextRanges,
            transaction.changes,
            oldDirty,
            dirty,
            treeForMdx,
          )
      : [];
    const previousCode = filtersMdxContextKind(previous.mdxContextRanges, "code");
    const nextCode = filtersMdxContextKind(contextRanges, "code");
    const previousHtml = filtersMdxContextKind(previous.mdxContextRanges, "html");
    const nextHtml = filtersMdxContextKind(contextRanges, "html");
    const codeBoundaryChanged =
      tracksMdxCandidates && mdxRangesChanged(previousCode, transaction.changes, nextCode);
    const htmlBoundaryChanged =
      tracksMdxCandidates && mdxRangesChanged(previousHtml, transaction.changes, nextHtml);
    return {
      contextRanges,
      plan: planMdxUpdate({
        previous,
        transaction,
        mdxMode,
        mdxAutoMode,
        scan: scanUpdate,
        contextRanges,
        parsedBoundary: Math.min(treeForMdx.length, newSource.length),
        codeBoundaryChanged,
        htmlBoundaryChanged,
        oldChangedRanges,
        newChangedRanges,
      }),
    };
  };
  // MDX 候选按「变更完整所在行 + 相交大写标签上下文」增量更新；是否触发完整树/MDX
  // 解析由 planMdxUpdate 按受影响结构判定，无候选/无关编辑保持增量路径。
  const preliminaryMdx = planForTree(preliminaryTree, preliminaryNewDirty, false);
  const preliminaryMdxPlan = preliminaryMdx.plan;
  // Keep ordinary typing incremental. CodeMirror parses the changed viewport as needed,
  // while table and MDX edits need the complete tree to preserve structural boundaries.
  //
  // 判定结果复用到下方的覆盖度选择：一旦在这里做了全量解析，覆盖度就必须重新
  // **测量**（树已是完整的），不能再走投影分支（投影会保留旧的 `complete: false`）。
  const parsedCompletely = requiresCompleteTreeParse(
    transaction,
    previous,
    preliminaryMdxPlan.requiresCompleteParse ||
      (preliminaryMdxPlan.active && frontmatterBoundaryChanged) ||
      (!preliminaryMdxPlan.active && previous.mdxSourceOnlyCallouts.length > 0),
  );
  // 全量解析时**必须拿 ensureSyntaxTree 的返回值**建索引：
  // `syntaxTree(transaction.state)` 是 update 期 takeTree() 截下的快照，
  // 不会随 ensureSyntaxTree 推进（见 coverage.ts 文件头）。
  const parsedTree = parsedCompletely
    ? ensureSyntaxTree(transaction.state, transaction.state.doc.length, 5_000)
    : null;
  const tree = parsedTree ?? preliminaryTree;
  const newTopLevelRanges = parsedCompletely ? getTopLevelRanges(tree) : preliminaryTopLevelRanges;
  const newDirty = parsedCompletely
    ? computeNewDirtyRanges({ ...newDirtyInput, topLevelRanges: newTopLevelRanges })
    : preliminaryNewDirty;
  const finalMdx = parsedCompletely ? planForTree(tree, newDirty, true) : preliminaryMdx;
  const mdxPlan = finalMdx.plan;
  const mdxContextRanges = finalMdx.contextRanges;
  const mayHaveCode =
    mayHaveCallouts &&
    (oldSource.includes("{") ||
      newSource.includes("{") ||
      hasMdxModuleStart(oldSource, true) ||
      hasMdxModuleStart(newSource, true));
  const codeBoundariesChanged =
    mdxPlan.active &&
    (mayHaveCode || previous.mdxCodeRanges.length > 0) &&
    changedRanges.some(
      ({ oldRange, newRange }) =>
        !preservesSpacing(oldDoc, newDoc, oldRange, newRange) &&
        (previous.mdxCodeRanges.some((range) => rangesTouch(range, oldRange)) ||
          (mayHaveCode &&
            (touchesMdxCodeBoundary(oldDoc, oldRange) ||
              touchesMdxCodeBoundary(newDoc, newRange)))),
    );
  let mdxExtractionNeeded =
    mdxPlan.extractElements ||
    (mdxPlan.active && frontmatterBoundaryChanged) ||
    codeBoundariesChanged ||
    previous.mdxSourceOnlyCallouts.some((range) => touchesAny(range, oldChangedRanges));
  if (
    !mdxExtractionNeeded &&
    mdxPlan.active &&
    (mdxPlan.effectiveCandidates?.length ?? 0) > 0 &&
    parsedCompletely &&
    (!previous.coverage.complete ||
      mdxRecordsTouched(previous.mdxRecords, transaction, oldDirty, newDirty))
  ) {
    // 覆盖度恢复/表格补全迫使全树重建且脏区覆盖了既有 MDX 组件时，补一次组件提取。
    mdxExtractionNeeded = true;
  }
  const parseCandidates = mdxMode ? mdxPlan.candidates : mdxPlan.effectiveCandidates;
  const mapProjectionRanges = (ranges: readonly SourceRange[]) =>
    mdxPlan.active ? ranges.flatMap((range) => mapRange(range, transaction.changes) ?? []) : [];
  const previousSourceOnly = mapProjectionRanges(previous.mdxSourceOnlyCallouts);
  const parsedMdx =
    mdxExtractionNeeded && mdxPlan.active
      ? collectMdxProjection(newSource, parseCandidates, mdxPlan.effectiveCandidates, mdxPlan.tags)
      : null;
  const allMdxElements =
    parsedMdx && !mdxMode
      ? filterMdxElementsByCandidates(parsedMdx.elements, mdxPlan.effectiveCandidates ?? [])
      : (parsedMdx?.elements ?? null);
  const sourceOnlyCallouts = parsedMdx?.sourceOnlyCallouts ?? previousSourceOnly;
  const codeRanges = parsedMdx?.codeRanges ?? mapProjectionRanges(previous.mdxCodeRanges);
  const mdxProjection = { elements: allMdxElements ?? [], sourceOnlyCallouts, codeRanges };
  const rejectedRangesChanged =
    parsedMdx !== null &&
    (sourceOnlyCallouts.length !== previousSourceOnly.length ||
      sourceOnlyCallouts.some((range, index) => {
        const oldRange = previousSourceOnly[index];
        return oldRange?.from !== range.from || oldRange.to !== range.to;
      }));
  const fullMdxRebuild =
    (!mdxPlan.active && previous.mdxSourceOnlyCallouts.length > 0) ||
    rejectedRangesChanged ||
    (allMdxElements !== null &&
      !mdxRecordsAlignWithElements({
        mdxRecords: previous.mdxRecords,
        changes: transaction.changes,
        oldDirty,
        newDirty,
        elements: allMdxElements,
        source: newSource,
      }));
  if (mdxExtractionNeeded) {
    diagnostics?.recordMdxExtraction();
    if (mdxPlan.requiresCompleteParse || preliminaryMdxPlan.requiresCompleteParse) {
      diagnostics?.recordMdxCompleteParse();
    }
  }
  const version = previous.version + 1;
  const buildOptions = {
    version,
    mdxMode,
    mdxAutoMode,
    mdxCandidateRanges: mdxPlan.candidates,
    mdxEffectiveCandidateRanges: mdxPlan.effectiveCandidates,
    mdxTagRanges: mdxPlan.tags,
    mdxContextRanges,
    mdxProjection,
    pluginRegistry: transaction.state.facet(syntaxPluginRegistryFacet),
  };
  if (fullMdxRebuild) {
    // 整文 MDX 解析结果发生全局变化（fail-closed / 恢复合法）时，旧记录与 HTML 接管
    // 需要整体替换；这是受影响的单次事务，而非每个按键的常态路径。
    diagnostics?.recordFullIndexBuild();
    diagnostics?.recordMdxGlobalRebuild();
    return buildMarkdownRangeIndex(newSource, tree, {
      ...buildOptions,
      coverage: coverageOfTree(tree, newSource.length),
    });
  }
  const referenceUpdate = reference.sync(previous, transaction, tree, oldDirty, newDirty);
  diagnostics?.recordDirtyBlockRebuild(newDirty);

  // 复用未受影响的记录。
  //
  // ⚠️ 这里必须 `push` 而不是 `insertRecord`：`insertRecord` 是线性插入排序
  // （`while (index < records.length && compareRecords(...) <= 0) index++`），
  // 对 n 条记录逐条插入是 O(n²)。实测 3999 条记录时，仅 `insertRecord` +
  // `compareRecords` 就占每次按键 48ms 中的 **74%**（CPU profile），是本文件最大的热点。
  //
  // 可以安全追加的前提：`previous.records` 本身已按 `compareRecords` 全序排列
  // （`MarkdownRangeIndex` 的构造不变量），且 `mapRecord` 保持相对顺序不变
  // （单调映射 + 单点插入不会让两条记录的先后关系反转）。
  const mapped: MarkdownRangeRecord[] = [];
  const protectedMdxRanges: SourceRange[] = [];
  const preserveMdx = !mdxExtractionNeeded && (mdxMode || mdxPlan.active);
  const finalCodeRanges = filtersMdxContextKind(mdxContextRanges, "code");
  for (const record of previous.records) {
    if (record.kind === "mdx-jsx" && !preserveMdx && !mdxMode && !mdxPlan.active) {
      continue;
    }
    const unchangedMdx = preserveMdx && record.kind === "mdx-jsx";
    if (
      record.kind === "frontmatter" ||
      (!unchangedMdx && touchesAny(record.blockRange, oldDirty))
    ) {
      continue;
    }
    const nextRecord = mapRecord(record, transaction.changes, newSource);
    if (!nextRecord) continue;
    if (unchangedMdx) {
      const mappedRecordTouched =
        mdxRecordsIntersectChangedRanges([record], oldChangedRanges) ||
        mdxRecordsIntersectChangedRanges([nextRecord], newChangedRanges);
      const mappedOverlapsCode = finalCodeRanges.some(
        (range) => nextRecord.fullRange.from < range.to && range.from < nextRecord.fullRange.to,
      );
      if (mappedRecordTouched || mappedOverlapsCode) continue;
      mapped.push(nextRecord);
      protectedMdxRanges.push(nextRecord.fullRange);
      continue;
    }
    if (!touchesAny(nextRecord.blockRange, newDirty)) {
      mapped.push(nextRecord);
    }
  }

  // 已全量解析 ⇒ 直接测量；否则投影，但投影内部会核对语法树是否真覆盖全文
  // （`LanguageState.apply` 的 20ms 预算可能截断树，见 coverage.ts）。
  const coverage = parsedCompletely
    ? coverageOfTree(tree, newSource.length)
    : projectCoverage(previous.coverage, transaction.state);
  const rebuilt = buildMarkdownRangeIndex(newSource, tree, {
    ...buildOptions,
    coverage,
    includeRanges: newDirty,
    mdxProtectedRanges: protectedMdxRanges,
    referenceContext: referenceUpdate,
  });
  // 两段都已按 `compareRecords` 有序，做一次线性归并而不是逐条插入排序。
  const records = mergeSortedRecords(mapped, rebuilt.records);
  diagnostics?.recordMappedRanges(mapped.length);
  const index = new MarkdownRangeIndex(
    records,
    coverage,
    newSource.length,
    version,
    rebuilt.mdxCandidateRanges,
    rebuilt.mdxTagRanges,
    rebuilt.mdxModeActive,
    rebuilt.mdxEffectiveCandidateRanges,
    tracksMdxCandidates ? mdxContextRanges : null,
    mdxProjection,
  );
  return reference.attach(index, reference.of(rebuilt));
}

/** A retained intra-line space preserves JS token separation and Markdown indentation. */
function preservesSpacing(
  oldDoc: Text,
  newDoc: Text,
  oldRange: SourceRange,
  newRange: SourceRange,
): boolean {
  const { from, to } = oldRange;
  if (!/^ *$/u.test(oldDoc.sliceString(from, to) + newDoc.sliceString(newRange.from, newRange.to)))
    return false;
  const line = oldDoc.lineAt(from);
  const left = line.text.slice(0, from - line.from);
  const right = line.text.slice(to - line.from);
  return (left.endsWith(" ") || right.startsWith(" ")) && left.trim() !== "" && right.trim() !== "";
}

/** Existing JavaScript ranges track edits within code. These checks catch newly exposed openers. */
function touchesMdxCodeBoundary(doc: Text, { from, to }: SourceRange): boolean {
  return (
    /[{}<>"'$`\\/*()[\];\r\n\u2028\u2029]/u.test(doc.sliceString(from, to)) ||
    hasMdxModuleStart(doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to), true)
  );
}
