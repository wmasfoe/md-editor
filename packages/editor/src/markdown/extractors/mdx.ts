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
import { parseMdxJsxElements, type MdxJsxElement } from "../mdx-parse.ts";
import { freezeRecord, lineRangeForSource, mapRange, touchesAny } from "./common.ts";

/**
 * 判断 `[<]` 后（可选 `/` 后）的首字符是否为 ASCII 大写字母（MDX 组件名候选预筛）。
 * 与既有 `/</?[A-Z]/` 预筛范围一致，但只扫描给定区间，不复制 HTML 规则。
 */
function isAsciiUppercase(code: number): boolean {
  return code >= 65 && code <= 90; // A-Z
}

/**
 * 扫描源码中可能触发 MDX 解析的标签候选起点（仅记录**不是**合法 `<br>` 换行标签的
 * 大写标签 / 闭合大写标签）。合法换行标签复用 `@md-editor/shared/internals` 的
 * `matchLineBreakHtmlTagPrefix` 识别完整标签（含 `<Br/>`、`<BR />`、带属性的 `<br title="a>b">`），
 * 扫描到合法标签后整段跳过，避免其内部文本被误判为组件。
 */
export function collectMdxCandidateRanges(
  source: string,
  ranges?: readonly SourceRange[],
): SourceRange[] {
  const candidates: SourceRange[] = [];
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
          cursor = angle + rawTag.length;
          continue;
        }
      }
      candidates.push({ from: angle, to: Math.min(angle + 1, to) });
      cursor = angle + 1;
    }
  };
  if (ranges) {
    for (const range of ranges) {
      scan(range.from, range.to);
    }
  } else {
    scan(0, source.length);
  }
  return candidates;
}

function mergeMdxCandidateRanges(
  carried: readonly SourceRange[],
  fresh: readonly SourceRange[],
): SourceRange[] {
  const byFrom = new Map<number, SourceRange>();
  for (const candidate of [...carried, ...fresh]) {
    if (!byFrom.has(candidate.from)) {
      byFrom.set(candidate.from, candidate);
    }
  }
  return [...byFrom.values()].toSorted((left, right) => left.from - right.from);
}

/**
 * 增量更新 MDX 候选起点：先映射脏区外旧候选（落在脏区内或失效的丢弃），再只扫描
 * 新脏区补入新候选；不逐键扫描全文。若缺少上一轮候选缓存（`null`），保守整扫一次。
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
  const carried: SourceRange[] = [];
  for (const candidate of previous) {
    const mapped = mapRange(candidate, changes);
    if (!mapped || touchesAny(mapped, dirtyRanges)) {
      continue;
    }
    carried.push(mapped);
  }
  return mergeMdxCandidateRanges(carried, collectMdxCandidateRanges(source, dirtyRanges));
}

/**
 * 收集 MDX 组件元素。候选预筛只对**非合法换行标签**的大写标签触发 MDX 解析：
 * 纯 `<Br/>` / `<BR />` 文档不调用整文 micromark 解析；includeRanges 存在时只保留
 * 与 dirty 区间相交的元素，支持增量重建。
 *
 * @param source - Markdown/MDX 源码
 * @param includeRanges - 增量构建的脏区间过滤列表（若为 null 则全量收集）
 * @param candidateRanges - 调用方已算好的候选起点（增量路径复用，避免重复全文扫描）
 */
export function collectMdxElements(
  source: string,
  includeRanges: readonly SourceRange[] | null,
  candidateRanges?: readonly SourceRange[],
): readonly MdxJsxElement[] {
  const candidates = candidateRanges ?? collectMdxCandidateRanges(source);
  if (candidates.length === 0) {
    return [];
  }
  const elements = parseMdxJsxElements(source);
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
