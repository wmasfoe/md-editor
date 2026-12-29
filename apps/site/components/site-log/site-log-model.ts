/**
 * @file site-log-model.ts
 * @module site/components/site-log
 * @description
 * 日志页专属模块的纯数据模型与交互规则。
 *
 * 这里集中放「与 React/DOM 无关」的逻辑：统一桌面端/Web/模型三端数据、倒序、
 * 分页步进（首屏 5 条，手动追加 10 条后开启滚动追加 10 条）、搜索、深链解析与滚动保护。
 * 组件层只负责把这里的规则映射到界面，测试可直接覆盖分页、搜索和深链边界。
 */

import type { ChangelogEntry, ChangelogItem } from "@md-editor/changelog";
import {
  asDisplayText,
  asJsonRecord,
  asJsonRecordArray,
  asPrNumbers,
} from "../../lib/model-changelog";

export type SiteLogSource = "desktop" | "web" | "model";

export const SITE_LOG_SOURCES: readonly SiteLogSource[] = ["desktop", "web", "model"];

/** 首屏与切换来源后固定展示的最新版本数量。 */
export const INITIAL_VISIBLE_VERSIONS = 5;
/** 手动点击或触底滚动时每次追加的版本数量。 */
export const LOAD_MORE_STEP = 10;
/** 滚动触底判定距离（px）。 */
export const AUTO_LOAD_THRESHOLD_PX = 240;
/** 深链定位时与吸顶顶栏保留的安全间距（px）。 */
export const DEEP_LINK_TOP_GAP_PX = 24;

export interface SiteLogMarkdownItem {
  text: string;
  items?: SiteLogMarkdownItem[];
}

export interface SiteLogModelItem {
  type?: string;
  title?: string;
  description?: string;
}

export interface SiteLogModelSection {
  title?: string;
  items: SiteLogModelItem[];
}

export interface SiteLogEntry {
  /** 跨来源唯一的 React key。 */
  key: string;
  /** 规范化后的版本号（不含 v 前缀），历史条目缺失时可能为空串。 */
  version: string;
  date: string;
  sourcePR: number[];
  latest: boolean;
  impact?: string;
  summary?: string;
  sections?: SiteLogModelSection[];
  items?: SiteLogMarkdownItem[];
  /** 归一化后的搜索文本（版本号、正文、PR 编号）。 */
  searchText: string;
}

export interface SiteLogSourceData {
  status: "ok" | "error";
  entries: SiteLogEntry[];
}

export type SiteLogSourcesData = Record<SiteLogSource, SiteLogSourceData>;

/** 去掉版本号前的 v/V 前缀。 */
export function stripVersionPrefix(version: string): string {
  return version.trim().replace(/^v/iu, "");
}

/** 搜索与深链匹配共用的文本归一化。 */
export function normalizeSearchValue(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function buildSearchText(parts: readonly (string | number | null | undefined)[]): string {
  return normalizeSearchValue(
    parts.filter((part) => part !== null && part !== undefined).join(" "),
  );
}

function cloneMarkdownItems(items: readonly ChangelogItem[]): SiteLogMarkdownItem[] {
  return items.map((item) => ({
    text: item.text,
    ...(item.items && item.items.length > 0 ? { items: cloneMarkdownItems(item.items) } : {}),
  }));
}

function collectMarkdownTexts(items: readonly SiteLogMarkdownItem[], bucket: string[]): void {
  for (const item of items) {
    bucket.push(item.text);
    if (item.items && item.items.length > 0) {
      collectMarkdownTexts(item.items, bucket);
    }
  }
}

function parseEntryDate(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/u.test(date)) {
    return null;
  }
  const time = Date.parse(date);
  return Number.isNaN(time) ? null : time;
}

/**
 * 按日期倒序排列（新版本在前）。
 * 缺失或非法日期的条目保留原始相对顺序，避免把没有日期的日志条目排乱。
 */
export function sortEntriesNewestFirst<T extends { date: string }>(entries: readonly T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index, time: parseEntryDate(entry.date) }))
    .toSorted((left, right) => {
      if (left.time !== null && right.time !== null && left.time !== right.time) {
        return right.time - left.time;
      }
      return left.index - right.index;
    })
    .map(({ entry }) => entry);
}

function markLatest(entries: SiteLogEntry[]): SiteLogEntry[] {
  return entries.map((entry, index) => ({ ...entry, latest: index === 0 }));
}

/** 把桌面端/Web 的 CHANGELOG 条目转成日志页统一模型。 */
export function normalizeChangelogEntries(
  entries: readonly ChangelogEntry[],
  source: Extract<SiteLogSource, "desktop" | "web">,
): SiteLogEntry[] {
  const normalized: SiteLogEntry[] = [];

  entries.forEach((entry, index) => {
    const version = stripVersionPrefix(entry.version);
    if (!version) {
      return;
    }

    const date = entry.date.trim();
    const sourcePR = entry.sourcePR ? [...entry.sourcePR] : [];
    const items = cloneMarkdownItems(entry.items);
    const textParts: string[] = [];
    collectMarkdownTexts(items, textParts);
    const searchText = buildSearchText([
      version,
      `v${version}`,
      date,
      ...sourcePR.map((number) => `#${number}`),
      ...textParts,
    ]);

    normalized.push({
      key: `${source}:${version}:${index}`,
      version,
      date,
      sourcePR,
      latest: false,
      items,
      searchText,
    });
  });

  return markLatest(sortEntriesNewestFirst(normalized));
}

/** 把远端模型 changelog.json 转成日志页统一模型；字段缺失时按容错方式跳过。 */
export function normalizeModelChangelog(payload: unknown): SiteLogEntry[] {
  const root = asJsonRecord(payload);
  if (!root) {
    return [];
  }

  const normalized: SiteLogEntry[] = [];

  asJsonRecordArray(root.releases).forEach((release, index) => {
    const rawVersion = asDisplayText(release.version) ?? "";
    const version = stripVersionPrefix(rawVersion);
    const date = asDisplayText(release.date) ?? "";
    const summary = asDisplayText(release.summary) ?? undefined;
    const impact = asDisplayText(release.impact) ?? undefined;
    const sourcePR = asPrNumbers(release.sourcePR ?? release.sourcePr);
    const sections: SiteLogModelSection[] = asJsonRecordArray(release.sections)
      .map((section) => {
        const title = asDisplayText(section.title) ?? undefined;
        const items: SiteLogModelItem[] = asJsonRecordArray(section.items)
          .map((item) => ({
            type: asDisplayText(item.type) ?? undefined,
            title: asDisplayText(item.title) ?? undefined,
            description: asDisplayText(item.description) ?? undefined,
          }))
          .filter((item) => Boolean(item.type || item.title || item.description));
        return { ...(title ? { title } : {}), items };
      })
      .filter((section) => Boolean(section.title) || section.items.length > 0);

    if (!version && !summary && sections.length === 0) {
      return;
    }

    const textParts: string[] = [];
    if (summary) textParts.push(summary);
    for (const section of sections) {
      if (section.title) textParts.push(section.title);
      for (const item of section.items) {
        if (item.type) textParts.push(item.type);
        if (item.title) textParts.push(item.title);
        if (item.description) textParts.push(item.description);
      }
    }

    normalized.push({
      key: `model:${version || "release"}:${index}`,
      version,
      date,
      sourcePR,
      latest: false,
      ...(impact ? { impact } : {}),
      ...(summary ? { summary } : {}),
      sections,
      searchText: buildSearchText([
        version,
        version ? `v${version}` : "",
        date,
        ...sourcePR.map((number) => `#${number}`),
        ...textParts,
      ]),
    });
  });

  return markLatest(sortEntriesNewestFirst(normalized));
}

export function getInitialVisibleCount(total: number): number {
  return Math.min(INITIAL_VISIBLE_VERSIONS, Math.max(0, total));
}

/** 从当前可见数量追加一批（最多 10 条）；不足 10 条时直接全部显示。 */
export function appendOlderVersions(current: number, total: number): number {
  const safeTotal = Math.max(0, total);
  const safeCurrent = Math.min(Math.max(0, current), safeTotal);
  if (safeCurrent >= safeTotal) {
    return safeTotal;
  }
  return Math.min(safeTotal, safeCurrent + LOAD_MORE_STEP);
}

export function hasOlderVersions(visible: number, total: number): boolean {
  return visible < total;
}

/**
 * 计算深链定位某个版本所需的最小可见数量：
 * 与手动加载保持 5 → 15 → 25 … 的同一节奏，不会一次性展开全部历史。
 */
export function getVisibleCountForIndex(index: number, total: number): number {
  const safeTotal = Math.max(0, total);
  if (index < 0 || index >= safeTotal) {
    return getInitialVisibleCount(safeTotal);
  }
  if (index < INITIAL_VISIBLE_VERSIONS) {
    return getInitialVisibleCount(safeTotal);
  }
  const steps = Math.ceil((index + 1 - INITIAL_VISIBLE_VERSIONS) / LOAD_MORE_STEP);
  return Math.min(safeTotal, INITIAL_VISIBLE_VERSIONS + steps * LOAD_MORE_STEP);
}

/** 在全历史（含尚未展开的版本）中按版本号或正文搜索，多词为 AND 关系。 */
export function searchEntries(entries: readonly SiteLogEntry[], query: string): SiteLogEntry[] {
  const terms = normalizeSearchValue(query).trim().split(/\s+/u).filter(Boolean);
  if (terms.length === 0) {
    return [...entries];
  }
  return entries.filter((entry) => terms.every((term) => entry.searchText.includes(term)));
}

/** 解析旧版兼容的来源参数：tab/source 与 #desktop/#web/#model/#client。 */
export function parseSourceValue(value: string | null | undefined): SiteLogSource | null {
  if (!value) {
    return null;
  }
  const normalized = value.trim().replace(/^#/u, "").toLowerCase();
  if (normalized === "desktop" || normalized === "client") {
    return "desktop";
  }
  if (normalized === "web") {
    return "web";
  }
  if (normalized === "model") {
    return "model";
  }
  return null;
}

/** 解析版本直链 hash，支持 #v0.31.0、#0.31.0、#version-0.31.0。 */
export function parseVersionHash(hash: string): string | null {
  let raw = hash.trim();
  if (raw.startsWith("#")) {
    raw = raw.slice(1);
  }
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // 非法转义按原始文本继续匹配。
  }
  raw = raw.trim();
  if (!raw || parseSourceValue(raw)) {
    return null;
  }

  let candidate = raw.replace(/^(?:version|release)[-_:]/iu, "");
  if (/^v(?=\d)/iu.test(candidate)) {
    candidate = candidate.slice(1);
  }
  // 只有形似版本号的 hash 才视为版本直链，普通锚点不影响当前列表。
  return /^\d/u.test(candidate) ? candidate : null;
}

export interface SiteLogLocationState {
  source: SiteLogSource | null;
  query: string;
  targetVersion: string | null;
}

export function parseSiteLogLocation(input: {
  hash: string;
  search: string;
}): SiteLogLocationState {
  const normalizedSearch = input.search.startsWith("?") ? input.search.slice(1) : input.search;
  const params = new URLSearchParams(normalizedSearch);
  const hashVersion = parseVersionHash(input.hash);
  const hashSource = parseSourceValue(input.hash);
  const querySource = parseSourceValue(params.get("tab") ?? params.get("source"));
  const queryVersionCandidate = params.get("version") ?? params.get("v");
  const queryVersion = queryVersionCandidate
    ? stripVersionPrefix(queryVersionCandidate) || null
    : null;
  const rawQuery = params.get("q") ?? params.get("search") ?? "";

  return {
    source: hashVersion ? querySource : (hashSource ?? querySource),
    query: rawQuery,
    targetVersion: hashVersion ?? queryVersion,
  };
}

export interface SiteLogTargetMatch {
  source: SiteLogSource;
  entry: SiteLogEntry;
  index: number;
}

/** 在三个来源中定位版本直链目标；优先当前来源，其次桌面端/Web/模型。 */
export function findEntryForVersion(
  sources: SiteLogSourcesData,
  version: string,
  preferredSource?: SiteLogSource | null,
): SiteLogTargetMatch | null {
  const wanted = stripVersionPrefix(version).toLowerCase();
  if (!wanted) {
    return null;
  }

  const order: SiteLogSource[] = preferredSource
    ? [preferredSource, ...SITE_LOG_SOURCES.filter((source) => source !== preferredSource)]
    : [...SITE_LOG_SOURCES];

  for (const source of order) {
    const entries = sources[source]?.entries ?? [];
    const index = entries.findIndex((entry) => entry.version.toLowerCase() === wanted);
    if (index >= 0) {
      return { source, entry: entries[index], index };
    }
  }
  return null;
}

/** 条目 DOM 锚点 id；空版本号不生成锚点。 */
export function getEntryAnchorId(version: string): string | null {
  const normalized = stripVersionPrefix(version);
  return normalized ? `v${normalized}` : null;
}

/** 计算避开吸顶顶栏后的目标滚动位置。 */
export function computeDockScrollTop(
  entryTop: number,
  stickyHeaderBottom: number,
  gap = DEEP_LINK_TOP_GAP_PX,
): number {
  return Math.max(0, Math.round(entryTop - Math.max(0, stickyHeaderBottom) - gap));
}

export interface LoadMoreGuard {
  reset(): void;
  enableAfterManualAppend(): void;
  onScroll(nearBottom: boolean, scrollTop?: number): boolean;
  releaseLock(): void;
}

/**
 * 滚动加载防重复触发守卫。
 * - 首次手动追加前，滚动永远不触发；
 * - 只有从「未触底」进入「触底」的那一次滚动会触发；
 * - lock 在 React 提交后释放，但必须离开底部再回来才会再次触发。
 */
export function createLoadMoreGuard(): LoadMoreGuard {
  let manualExpanded = false;
  let wasNearBottom = false;
  let locked = false;
  let lastTriggeredTop: number | null = null;

  return {
    reset() {
      manualExpanded = false;
      wasNearBottom = false;
      locked = false;
      lastTriggeredTop = null;
    },
    enableAfterManualAppend() {
      manualExpanded = true;
      wasNearBottom = false;
      locked = false;
      lastTriggeredTop = null;
    },
    onScroll(nearBottom: boolean, scrollTop?: number) {
      if (!manualExpanded) {
        wasNearBottom = nearBottom;
        return false;
      }
      if (!nearBottom) {
        wasNearBottom = false;
        return false;
      }
      if (locked) {
        wasNearBottom = true;
        return false;
      }
      // 未提供滚动位置时沿用「离开底部再回来」的保守规则；
      // 提供位置时，同一位置连续触发的重复事件直接忽略，新增内容后滚动到底部的新位置可触发下一批。
      if (scrollTop === undefined) {
        if (wasNearBottom) {
          wasNearBottom = true;
          return false;
        }
      } else if (lastTriggeredTop !== null && scrollTop === lastTriggeredTop) {
        wasNearBottom = true;
        return false;
      }
      wasNearBottom = true;
      locked = true;
      if (scrollTop !== undefined) {
        lastTriggeredTop = scrollTop;
      }
      return true;
    },
    releaseLock() {
      locked = false;
    },
  };
}
