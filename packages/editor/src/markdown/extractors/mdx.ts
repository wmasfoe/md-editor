/**
 * @file mdx.ts
 * @description MDX JSX 元素收集与范围索引记录创建器。
 * 支持预筛选、脏区间交集优化、自定义属性与子节点提取。
 */

import type { ChangeDesc } from "@codemirror/state";
import { matchLineBreakHtmlTagPrefix } from "@md-editor/shared/internals";
import type {
  MarkdownMdxBlockMetadata,
  MarkdownParseCoverage,
  MarkdownRangeRecord,
  MarkdownRangeSegment,
  SourceRange,
} from "@md-editor/plugin-sdk/syntax";
import { fingerprintSource, freezeSourceRange, sourceRangesOverlap } from "../range-types.ts";
import { parseMdxDocument, type MdxDocumentProjection, type MdxJsxElement } from "../mdx-parse.ts";
import {
  freezeRecord,
  insertMergedRange,
  lineRangeForSource,
  mapRange,
  mergeRanges,
  touchesAny,
} from "./common.ts";

/** 扩展到 range 所在完整行（含边界换行/空行，避免 lineRangeForSource 对开头换行的夹取）。 */
function lineRangeForScan(source: string, range: SourceRange): SourceRange {
  const fromPos = Math.max(0, Math.min(range.from, source.length));
  const toPos = Math.max(fromPos, Math.min(range.to, source.length));
  const from = fromPos === 0 ? 0 : source.lastIndexOf("\n", fromPos - 1) + 1;
  const newline = source.indexOf("\n", toPos);
  return { from, to: newline < 0 ? source.length : newline + 1 };
}

/**
 * 判断 `[<]` 后（可选 `/` 后）的首字符是否为 ASCII 大写字母（MDX 组件名候选预筛）。
 * 与既有 `/</?[A-Z]/` 预筛范围一致，但只扫描给定区间，不复制 HTML 规则。
 */
function isAsciiUppercase(code: number): boolean {
  return code >= 65 && code <= 90; // A-Z
}

/**
 * 大写标签的完整源码范围。
 *
 * - `candidate`：非合法 `<br>` 的大写开始/闭合标签，进入 MDX 候选集；
 * - `br`：被 `matchLineBreakHtmlTagPrefix` 确认的合法换行标签（`<Br/>`、`<BR />`、带属性），
 *   不进入候选集，但必须保留范围，否则标签内部局部编辑（`<Br>` → `<Box>`）时
 *   增量扫描会漏掉标签起点 `<`。
 */
export interface MdxTagRange extends SourceRange {
  readonly kind: "candidate" | "br";
}

/** 增量候选扫描需要随索引携带的最小状态（候选起点 + 大写标签范围）。 */
export interface MdxScanState {
  readonly candidates: readonly SourceRange[];
  readonly tags: readonly MdxTagRange[];
}

/** 一次候选扫描的诊断结果：扫描范围已按变更行/标签上下文扩展，不是全文扫描。 */
export interface MdxScanUpdate {
  readonly state: MdxScanState;
  readonly scannedChars: number;
  readonly fullScan: boolean;
}

/**
 * 从 `<` 起寻找标签结束位置（引号内的 `>` 不算结束）。
 * 未闭合时返回文档末尾，仍然覆盖整个潜在标签上下文，供后续编辑重扫。
 */
function findTagEnd(source: string, angle: number): number {
  let quote = 0;
  for (let index = angle + 1; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (quote !== 0) {
      if (code === quote) quote = 0;
      continue;
    }
    if (code === 34 /* " */ || code === 39 /* ' */) {
      quote = code;
      continue;
    }
    if (code === 62 /* > */) {
      return index + 1;
    }
  }
  return source.length;
}

/**
 * 扫描源码中可能触发 MDX 解析的标签起点（仅记录**不是**合法 `<br>` 换行标签的
 * 大写标签 / 闭合大写标签），同时记录所有大写标签范围（含合法 br 与候选标签），
 * 供下一轮增量编辑扩展到相交标签上下文。合法换行标签复用 `@md-editor/shared/internals`
 * 的 `matchLineBreakHtmlTagPrefix` 识别完整标签（含 `<Br/>`、`<BR />`、带属性的
 * `<br title="a>b">`），扫描到合法标签后整段跳过，避免其内部文本被误判为组件。
 */
export function collectMdxScanState(source: string, ranges?: readonly SourceRange[]): MdxScanState {
  const candidates: SourceRange[] = [];
  const tags: MdxTagRange[] = [];
  const scan = (from: number, to: number): void => {
    let cursor = from;
    while (cursor < to) {
      const angle = source.indexOf("<", cursor);
      if (angle < 0 || angle >= to) {
        break;
      }
      let nameStart = angle + 1;
      const closing = source.charCodeAt(nameStart) === 47; // '/'
      if (closing) {
        nameStart += 1;
      }
      if (!isAsciiUppercase(source.charCodeAt(nameStart))) {
        cursor = angle + 1;
        continue;
      }
      if (!closing && source.charCodeAt(angle + 1) === 66 /* 'B' */) {
        const rawTag = matchLineBreakHtmlTagPrefix(source.slice(angle));
        if (rawTag !== null) {
          const end = Math.min(angle + rawTag.length, source.length);
          tags.push({ from: angle, to: end, kind: "br" });
          cursor = angle + rawTag.length;
          continue;
        }
      }
      tags.push({ from: angle, to: findTagEnd(source, angle), kind: "candidate" });
      candidates.push({ from: angle, to: angle + 1 });
      cursor = angle + 1;
    }
  };
  if (ranges) {
    for (const range of mergeRanges(ranges)) {
      scan(range.from, range.to);
    }
  } else {
    scan(0, source.length);
  }
  return { candidates, tags };
}

/**
 * 收集 MDX 候选起点（供预筛/测试使用的纯函数入口）。
 */
export function collectMdxCandidateRanges(
  source: string,
  ranges?: readonly SourceRange[],
): SourceRange[] {
  return [...collectMdxScanState(source, ranges).candidates];
}

function dedupeSortedCandidates(ranges: readonly SourceRange[]): SourceRange[] {
  const byKey = new Map<string, SourceRange>();
  for (const range of ranges) {
    byKey.set(`${range.from}:${range.to}`, range);
  }
  return [...byKey.values()].toSorted((left, right) => left.from - right.from);
}

function dedupeSortedTags(ranges: readonly MdxTagRange[]): MdxTagRange[] {
  const byKey = new Map<string, MdxTagRange>();
  for (const range of ranges) {
    byKey.set(`${range.kind}:${range.from}:${range.to}`, range);
  }
  return [...byKey.values()].toSorted(
    (left, right) =>
      left.from - right.from || left.to - right.to || left.kind.localeCompare(right.kind),
  );
}

/**
 * 增量更新候选扫描状态。
 *
 * 变更范围先扩展到**完整所在行**，上一轮与变更相交的大写标签范围（含合法 br）
 * 再映射到新文档并扩展到整行：局部编辑 `<Br>` → `<Box>`、多行 `<Br\n …>` 属性编辑、
 * 合并/删除/撤销后都会重扫整个相交标签上下文，而不是只扫脏区里的字符。
 * 未与扫描范围相交的旧候选/标签只做位置映射并原样复用，因此增量结果与
 * `collectMdxScanState(newSource)` 一致，且常规编辑仍是有限范围扫描。
 */
export function updateMdxScanState(
  previous: MdxScanState | null,
  changes: ChangeDesc,
  oldChangedRanges: readonly SourceRange[],
  source: string,
  newChangedRanges: readonly SourceRange[],
): MdxScanUpdate {
  if (previous === null) {
    return {
      state: collectMdxScanState(source),
      scannedChars: source.length,
      fullScan: true,
    };
  }
  const scanRanges: SourceRange[] = [];
  for (const range of newChangedRanges) {
    insertMergedRange(scanRanges, lineRangeForScan(source, range));
  }
  // 任意与扫描范围相交的旧标签都要把扫描起点扩到标签所在行：例如编辑发生在
  // `<Br\n/>` 第二行末尾时，仅从第二行行首扫描看不到第一行的 `<`，而该标签
  // 可能与行内其他 `<` 文本共享上下文；扩展到完整标签上下文后再统一重扫。
  const processedTags = new Set<MdxTagRange>();
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const tag of previous.tags) {
      if (processedTags.has(tag)) continue;
      const mapped = mapRange(tag, changes);
      if (!mapped) continue;
      if (touchesAny(tag, oldChangedRanges) || touchesAny(mapped, scanRanges)) {
        insertMergedRange(scanRanges, lineRangeForScan(source, mapped));
        processedTags.add(tag);
        expanded = true;
      }
    }
  }
  const coveredByScan = (position: number): boolean =>
    scanRanges.some(
      (range) =>
        position >= range.from &&
        (position < range.to || (range.from === range.to && position === range.from)),
    );

  const carriedCandidates: SourceRange[] = [];
  for (const candidate of previous.candidates) {
    const mapped = mapRange(candidate, changes);
    if (!mapped || coveredByScan(mapped.from)) {
      continue;
    }
    carriedCandidates.push(mapped);
  }
  const carriedTags: MdxTagRange[] = [];
  for (const tag of previous.tags) {
    const mapped = mapRange(tag, changes);
    if (!mapped || coveredByScan(mapped.from)) {
      continue;
    }
    carriedTags.push({ ...mapped, kind: tag.kind });
  }

  const fresh = collectMdxScanState(source, scanRanges);
  const state: MdxScanState = {
    candidates: dedupeSortedCandidates([...carriedCandidates, ...fresh.candidates]),
    tags: dedupeSortedTags([...carriedTags, ...fresh.tags]),
  };
  let scannedChars = 0;
  for (const range of scanRanges) {
    scannedChars += Math.max(0, range.to - range.from);
  }
  return { state, scannedChars, fullScan: false };
}

/**
 * 兼容旧内部入口：无标签状态时退回全文扫描，否则复用增量状态更新。
 * 索引热路径使用 {@link updateMdxScanState} 并持久化标签范围。
 */
export function updateMdxCandidateRanges(
  previous: readonly SourceRange[] | null,
  changes: ChangeDesc,
  source: string,
  dirtyRanges: readonly SourceRange[],
): SourceRange[] {
  if (previous === null) {
    return collectMdxCandidateRanges(source);
  }
  // 兼容入口没有上一轮标签状态：以新文档的行范围为本，再局部回找跨行标签起点。
  const lineRanges = mergeRanges(dirtyRanges.map((range) => lineRangeForScan(source, range)));
  const scanRanges: SourceRange[] = [];
  for (const lineRange of lineRanges) {
    let from = lineRange.from;
    let to = lineRange.to;
    let search = lineRange.from - 1;
    while (search >= 0) {
      const angle = source.lastIndexOf("<", search);
      if (angle < 0) break;
      let nameStart = angle + 1;
      if (source.charCodeAt(nameStart) === 47) nameStart += 1;
      if (isAsciiUppercase(source.charCodeAt(nameStart))) {
        const rawTag =
          source.charCodeAt(angle + 1) === 66
            ? matchLineBreakHtmlTagPrefix(source.slice(angle))
            : null;
        const end = rawTag !== null ? angle + rawTag.length : findTagEnd(source, angle);
        if (end >= lineRange.from) {
          from = Math.min(from, angle);
          to = Math.max(to, end);
          break;
        }
      }
      search = angle - 1;
    }
    insertMergedRange(scanRanges, { from, to });
  }
  return [
    ...updateMdxScanState(
      { candidates: previous, tags: [] },
      changes,
      dirtyRanges,
      source,
      scanRanges,
    ).state.candidates,
  ];
}

/**
 * 候选预筛只对非换行标签触发整文解析，并保留不能交给 HTML 投影的 Callout 范围。
 */
export function collectMdxProjection(
  source: string,
  candidates: readonly SourceRange[] | null,
  effectiveCandidates: readonly SourceRange[] | null,
  tagRanges: readonly MdxTagRange[] | null,
): MdxDocumentProjection {
  if (!candidates?.length) return { elements: [], sourceOnlyCallouts: [], codeRanges: [] };
  const parsed = parseMdxDocument(source);
  if (parsed) {
    return {
      ...parsed,
      codeRanges: mergeRanges(parsed.codeRanges),
      sourceOnlyCallouts: mergeRanges(parsed.sourceOnlyCallouts),
    };
  }

  // A missing or failed AST gives no element boundaries. Keep the known opening/closing
  // tokens visible, including isolated closing tags in their own Lezer HTML block.
  const starts = new Set(effectiveCandidates?.map((candidate) => candidate.from));
  const open: SourceRange[] = [];
  const rejected: SourceRange[] = [];
  for (const tag of tagRanges ?? []) {
    if (!starts.has(tag.from)) continue;
    const raw = source.slice(tag.from, tag.to);
    if (/^<\/Callout(?=[\s>]|$)/u.test(raw)) {
      rejected.push({ from: open.pop()?.from ?? tag.from, to: tag.to });
    } else if (/^<Callout(?=[\s/>]|$)/u.test(raw)) {
      (raw.endsWith("/>") ? rejected : open).push(tag);
    }
  }
  return { elements: [], sourceOnlyCallouts: mergeRanges([...rejected, ...open]), codeRanges: [] };
}

/** 只保留起点属于指定候选集合的 MDX 元素（自动模式排除代码内的解析产物）。 */
export function filterMdxElementsByCandidates(
  elements: readonly MdxJsxElement[],
  candidates: readonly SourceRange[],
): readonly MdxJsxElement[] {
  if (candidates.length === 0) return [];
  const starts = new Set(candidates.map((candidate) => candidate.from));
  return elements.filter((element) => starts.has(element.from));
}

/** 按脏区过滤已解析的 MDX 元素（增量重建只保留与脏区相交的元素）。 */
export function filterMdxElementsByRanges(
  elements: readonly MdxJsxElement[],
  includeRanges: readonly SourceRange[] | null,
): readonly MdxJsxElement[] {
  if (!includeRanges) {
    return elements;
  }
  return elements.filter((element) =>
    includeRanges.some((range) =>
      sourceRangesOverlap(range, { from: element.from, to: element.to }),
    ),
  );
}

/**
 * 为单个 MdxJsxElement 创建对应的 MarkdownRangeRecord 记录。
 *
 * @param element - 解析得到的 MDX JSX 元素
 * @param source - 全量源码
 * @param coverage - 解析覆盖状态
 */
export function createMdxRecord(
  element: MdxJsxElement,
  source: string,
  coverage: MarkdownParseCoverage,
): MarkdownRangeRecord {
  const fullRange = freezeSourceRange({ from: element.from, to: element.to });
  const fingerprint = fingerprintSource(source.slice(element.from, element.to));
  const contentRange =
    element.childrenFrom >= 0
      ? freezeSourceRange({ from: element.childrenFrom, to: element.childrenTo })
      : null;
  const segments: MarkdownRangeSegment[] = contentRange
    ? [{ ...contentRange, role: "content" }]
    : [];
  const mdxBlock: MarkdownMdxBlockMetadata = {
    componentName: element.name,
    attributes: element.attributes,
  };
  return freezeRecord({
    id: `mdx-jsx:${element.from}:${element.to}:${fingerprint}`,
    kind: "mdx-jsx",
    nodeName: `mdx-jsx:${element.name}`,
    fullRange,
    lineRange: lineRangeForSource(source, fullRange),
    blockRange: fullRange,
    contentRange,
    markerRanges: [],
    segments,
    // 统一 mdx-widget;投影层按 registry 匹配决定渲染组件还是占位
    renderPolicy: "mdx-widget",
    editPolicy: "structured",
    interactionPolicy: "structured-block",
    priority: 30,
    sourceFingerprint: fingerprint,
    parserCoverage: fullRange.to <= coverage.to ? "complete" : "partial",
    mdxBlock,
  });
}
