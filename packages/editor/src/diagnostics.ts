import { Facet, type EditorState, type Extension } from "@codemirror/state";

export type WysiwygWidgetKind =
  "task" | "image" | "thematic-break" | "default" | "frontmatter" | "code-block" | "table" | "html";

export interface WidgetLifecycleCounts {
  readonly create: number;
  readonly update: number;
  readonly destroy: number;
}

export interface WysiwygDiagnosticsSnapshot {
  readonly fullIndexBuildCount: number;
  readonly dirtyBlockRebuildCount: number;
  readonly mappedRangeCount: number;
  readonly selectionDeltaUpdateCount: number;
  /** 进入“无激活增量但需冻结新投影”的选区子分支次数（行内标记显形点集的失效见证）。 */
  readonly selectionFreezeWithoutDeltaCount: number;
  readonly layoutDecorationReplaceCount: number;
  readonly fullProjectionBuildCount: number;
  readonly projectionMapSkipCount: number;
  readonly compositionMapSkipCount: number;
  readonly visibleMarkMapSkipCount: number;
  readonly visibleRangeLimitedBuildCount: number;
  readonly dirtyCodeBlockRebuildCount: number;
  readonly lastDirtyBlockRanges: readonly { readonly from: number; readonly to: number }[];
  readonly languageLoadAttemptCount: number;
  readonly languageLoadSuccessCount: number;
  readonly languageLoadFailureCount: number;
  readonly visibleMarkBuildCount: number;
  readonly parseCoverageRefreshCount: number;
  /** MDX 候选扫描次数（全文创建/刷新 + 增量扫描）。 */
  readonly mdxCandidateScanCount: number;
  /** 其中回退为全文扫描（首次创建/刷新/缺少缓存）的次数。 */
  readonly mdxCandidateFullScanCount: number;
  /** 候选扫描累计字符数，用于核对增量路径只扫有限范围。 */
  readonly mdxCandidateScannedChars: number;
  /** 触发 micromark 全量 MDX 组件提取的事务次数。 */
  readonly mdxExtractionCount: number;
  /** 因 MDX 受影响事务而强制完整 Lezer 语法树的次数。 */
  readonly mdxCompleteParseCount: number;
  /** MDX 整文解析结果全局变化触发完整范围索引重建的次数。 */
  readonly mdxGlobalRebuildCount: number;
  readonly codeBlockLineNumbersToggleCount: number;
  readonly codeBlockCopyInvocationCount: number;
  readonly codeBlockCopySuccessCount: number;
  readonly codeBlockCopyFailureCount: number;
  readonly protectedChangeRejectionCount: number;
  readonly widgetLifecycleCounts: Readonly<Record<WysiwygWidgetKind, WidgetLifecycleCounts>>;
  readonly safeFallbackDiagnosticCounts: Readonly<Record<string, number>>;
  readonly safeFallbackDiagnosticCodes: readonly string[];
}

type MutableWidgetLifecycleCounts = {
  create: number;
  update: number;
  destroy: number;
};

const WIDGET_KINDS: readonly WysiwygWidgetKind[] = [
  "task",
  "image",
  "thematic-break",
  "default",
  "frontmatter",
  "code-block",
  "table",
  "html",
];

function createWidgetCounts(): Record<WysiwygWidgetKind, MutableWidgetLifecycleCounts> {
  return {
    task: { create: 0, update: 0, destroy: 0 },
    image: { create: 0, update: 0, destroy: 0 },
    "thematic-break": { create: 0, update: 0, destroy: 0 },
    default: { create: 0, update: 0, destroy: 0 },
    frontmatter: { create: 0, update: 0, destroy: 0 },
    "code-block": { create: 0, update: 0, destroy: 0 },
    table: { create: 0, update: 0, destroy: 0 },
    html: { create: 0, update: 0, destroy: 0 },
  };
}

/** Internal mutable counter sink; callers can expose only immutable snapshots. */
export class WysiwygDiagnostics {
  #fullIndexBuildCount = 0;
  #dirtyBlockRebuildCount = 0;
  #mappedRangeCount = 0;
  #selectionDeltaUpdateCount = 0;
  #selectionFreezeWithoutDeltaCount = 0;
  #layoutDecorationReplaceCount = 0;
  #fullProjectionBuildCount = 0;
  #projectionMapSkipCount = 0;
  #compositionMapSkipCount = 0;
  #visibleMarkMapSkipCount = 0;
  #visibleRangeLimitedBuildCount = 0;
  #dirtyCodeBlockRebuildCount = 0;
  #lastDirtyBlockRanges: readonly { readonly from: number; readonly to: number }[] = [];
  #languageLoadAttemptCount = 0;
  #languageLoadSuccessCount = 0;
  #languageLoadFailureCount = 0;
  #visibleMarkBuildCount = 0;
  #parseCoverageRefreshCount = 0;
  #mdxCandidateScanCount = 0;
  #mdxCandidateFullScanCount = 0;
  #mdxCandidateScannedChars = 0;
  #mdxExtractionCount = 0;
  #mdxCompleteParseCount = 0;
  #mdxGlobalRebuildCount = 0;
  #codeBlockLineNumbersToggleCount = 0;
  #codeBlockCopyInvocationCount = 0;
  #codeBlockCopySuccessCount = 0;
  #codeBlockCopyFailureCount = 0;
  #protectedChangeRejectionCount = 0;
  readonly #widgetLifecycleCounts = createWidgetCounts();
  readonly #safeFallbackDiagnosticCounts = new Map<string, number>();

  recordFullIndexBuild(): void {
    this.#fullIndexBuildCount += 1;
  }

  recordDirtyBlockRebuild(
    ranges: readonly { readonly from: number; readonly to: number }[] = [],
  ): void {
    this.#dirtyBlockRebuildCount += 1;
    this.#lastDirtyBlockRanges = Object.freeze(
      ranges.map((range) => Object.freeze({ from: range.from, to: range.to })),
    );
  }

  recordMappedRanges(count: number): void {
    this.#mappedRangeCount += count;
  }

  recordSelectionDeltaUpdate(): void {
    this.#selectionDeltaUpdateCount += 1;
  }

  /**
   * 记录“进入 `changedIds.length === 0` 的冻结子返回”。
   *
   * 口径刻意不包含 reveal 是否变化：该分支的进入条件由 `lastSelectionDeltaIds` /
   * `typedBoundary` 决定，与显形点集无关；用 reveal 做口径会与“reveal 不变但确实
   * 命中该分支”的用例互斥。
   */
  recordSelectionFreezeWithoutDelta(): void {
    this.#selectionFreezeWithoutDeltaCount += 1;
  }

  recordLayoutDecorationReplace(count = 1): void {
    this.#layoutDecorationReplaceCount += count;
  }

  recordFullProjectionBuild(): void {
    this.#fullProjectionBuildCount += 1;
  }

  /** G004 P0-1:纯文本输入快速路径命中(投影装饰只 map 未重建) */
  recordProjectionMapSkip(): void {
    this.#projectionMapSkipCount += 1;
  }

  /** G004 P0-2:composition 输入事务装饰只 map 未重建 */
  recordCompositionMapSkip(): void {
    this.#compositionMapSkipCount += 1;
  }

  /** G004 P0-1:visible-marks 纯文本输入快速路径命中(行内标记装饰只 map 未重建) */
  recordVisibleMarkMapSkip(): void {
    this.#visibleMarkMapSkipCount += 1;
  }

  recordVisibleRangeLimitedBuild(): void {
    this.#visibleRangeLimitedBuildCount += 1;
  }

  recordDirtyCodeBlockRebuild(count = 1): void {
    this.#dirtyCodeBlockRebuildCount += count;
  }

  recordLanguageLoadAttempt(): void {
    this.#languageLoadAttemptCount += 1;
  }

  recordLanguageLoadSuccess(): void {
    this.#languageLoadSuccessCount += 1;
  }

  recordLanguageLoadFailure(): void {
    this.#languageLoadFailureCount += 1;
  }

  recordVisibleMarkBuild(): void {
    this.#visibleMarkBuildCount += 1;
  }

  recordParseCoverageRefresh(): void {
    this.#parseCoverageRefreshCount += 1;
  }

  recordMdxCandidateScan(scan: {
    readonly fullScan: boolean;
    readonly scannedChars: number;
  }): void {
    this.#mdxCandidateScanCount += 1;
    if (scan.fullScan) this.#mdxCandidateFullScanCount += 1;
    this.#mdxCandidateScannedChars += Math.max(0, scan.scannedChars);
  }

  recordMdxExtraction(): void {
    this.#mdxExtractionCount += 1;
  }

  recordMdxCompleteParse(): void {
    this.#mdxCompleteParseCount += 1;
  }

  recordMdxGlobalRebuild(): void {
    this.#mdxGlobalRebuildCount += 1;
  }

  recordCodeBlockLineNumbersToggle(): void {
    this.#codeBlockLineNumbersToggleCount += 1;
  }

  recordCodeBlockCopyInvocation(): void {
    this.#codeBlockCopyInvocationCount += 1;
  }

  recordCodeBlockCopySuccess(): void {
    this.#codeBlockCopySuccessCount += 1;
  }

  recordCodeBlockCopyFailure(): void {
    this.#codeBlockCopyFailureCount += 1;
  }

  recordProtectedChangeRejection(): void {
    this.#protectedChangeRejectionCount += 1;
  }

  recordWidgetLifecycle(kind: WysiwygWidgetKind, event: keyof MutableWidgetLifecycleCounts): void {
    this.#widgetLifecycleCounts[kind][event] += 1;
  }

  recordSafeFallback(code: string): void {
    this.#safeFallbackDiagnosticCounts.set(
      code,
      (this.#safeFallbackDiagnosticCounts.get(code) ?? 0) + 1,
    );
  }

  snapshot(): WysiwygDiagnosticsSnapshot {
    const widgetLifecycleCounts = Object.fromEntries(
      WIDGET_KINDS.map((kind) => [kind, Object.freeze({ ...this.#widgetLifecycleCounts[kind] })]),
    ) as Record<WysiwygWidgetKind, WidgetLifecycleCounts>;
    const safeFallbackDiagnosticCounts = Object.freeze(
      Object.fromEntries(this.#safeFallbackDiagnosticCounts),
    );

    return Object.freeze({
      fullIndexBuildCount: this.#fullIndexBuildCount,
      dirtyBlockRebuildCount: this.#dirtyBlockRebuildCount,
      mappedRangeCount: this.#mappedRangeCount,
      selectionDeltaUpdateCount: this.#selectionDeltaUpdateCount,
      selectionFreezeWithoutDeltaCount: this.#selectionFreezeWithoutDeltaCount,
      layoutDecorationReplaceCount: this.#layoutDecorationReplaceCount,
      fullProjectionBuildCount: this.#fullProjectionBuildCount,
      projectionMapSkipCount: this.#projectionMapSkipCount,
      compositionMapSkipCount: this.#compositionMapSkipCount,
      visibleMarkMapSkipCount: this.#visibleMarkMapSkipCount,
      visibleRangeLimitedBuildCount: this.#visibleRangeLimitedBuildCount,
      dirtyCodeBlockRebuildCount: this.#dirtyCodeBlockRebuildCount,
      lastDirtyBlockRanges: this.#lastDirtyBlockRanges,
      languageLoadAttemptCount: this.#languageLoadAttemptCount,
      languageLoadSuccessCount: this.#languageLoadSuccessCount,
      languageLoadFailureCount: this.#languageLoadFailureCount,
      visibleMarkBuildCount: this.#visibleMarkBuildCount,
      parseCoverageRefreshCount: this.#parseCoverageRefreshCount,
      mdxCandidateScanCount: this.#mdxCandidateScanCount,
      mdxCandidateFullScanCount: this.#mdxCandidateFullScanCount,
      mdxCandidateScannedChars: this.#mdxCandidateScannedChars,
      mdxExtractionCount: this.#mdxExtractionCount,
      mdxCompleteParseCount: this.#mdxCompleteParseCount,
      mdxGlobalRebuildCount: this.#mdxGlobalRebuildCount,
      codeBlockLineNumbersToggleCount: this.#codeBlockLineNumbersToggleCount,
      codeBlockCopyInvocationCount: this.#codeBlockCopyInvocationCount,
      codeBlockCopySuccessCount: this.#codeBlockCopySuccessCount,
      codeBlockCopyFailureCount: this.#codeBlockCopyFailureCount,
      protectedChangeRejectionCount: this.#protectedChangeRejectionCount,
      widgetLifecycleCounts: Object.freeze(widgetLifecycleCounts),
      safeFallbackDiagnosticCounts,
      safeFallbackDiagnosticCodes: Object.freeze(Object.keys(safeFallbackDiagnosticCounts)),
    });
  }
}

const wysiwygDiagnosticsFacet = Facet.define<WysiwygDiagnostics, WysiwygDiagnostics | null>({
  combine(values) {
    return values.at(-1) ?? null;
  },
});

export function provideWysiwygDiagnostics(diagnostics: WysiwygDiagnostics): Extension {
  return wysiwygDiagnosticsFacet.of(diagnostics);
}

export function getWysiwygDiagnostics(state: EditorState): WysiwygDiagnostics | null {
  return state.facet(wysiwygDiagnosticsFacet);
}
