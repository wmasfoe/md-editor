import { describe, expect, it } from "vitest";
import type { ChangelogEntry } from "@md-editor/changelog";
import { getSiteLogCopy, isChineseLocale } from "../components/site-log/site-log-copy";
import {
  appendOlderVersions,
  computeDockScrollTop,
  createLoadMoreGuard,
  findEntryForVersion,
  getEntryAnchorId,
  getInitialVisibleCount,
  getVisibleCountForIndex,
  hasOlderVersions,
  normalizeChangelogEntries,
  normalizeModelChangelog,
  parseSiteLogLocation,
  parseVersionHash,
  searchEntries,
  sortEntriesNewestFirst,
  type SiteLogEntry,
  type SiteLogSourcesData,
} from "../components/site-log/site-log-model";
import { makeEntries, makeSources } from "./site-log-fixtures";

describe("site-log pagination (5 / 15 / 25 / tail / short list)", () => {
  it("shows the latest 5 and nothing older for a 5-entry list", () => {
    expect(getInitialVisibleCount(5)).toBe(5);
    expect(hasOlderVersions(5, 5)).toBe(false);
    expect(appendOlderVersions(5, 5)).toBe(5);
    expect(getInitialVisibleCount(0)).toBe(0);
  });

  it("appends 10 on the first manual load so 15 entries show all", () => {
    expect(getInitialVisibleCount(15)).toBe(5);
    expect(hasOlderVersions(5, 15)).toBe(true);
    expect(appendOlderVersions(5, 15)).toBe(15);
    expect(hasOlderVersions(15, 15)).toBe(false);
    expect(appendOlderVersions(15, 15)).toBe(15);
  });

  it("goes 5 -> 15 -> 25 for a 25-entry list with scroll increments of 10", () => {
    const first = appendOlderVersions(getInitialVisibleCount(25), 25);
    expect(first).toBe(15);
    expect(hasOlderVersions(first, 25)).toBe(true);
    const second = appendOlderVersions(first, 25);
    expect(second).toBe(25);
    expect(hasOlderVersions(second, 25)).toBe(false);
  });

  it("shows the whole tail when fewer than 10 entries remain", () => {
    expect(appendOlderVersions(5, 19)).toBe(15);
    expect(appendOlderVersions(15, 19)).toBe(19);
    expect(appendOlderVersions(5, 12)).toBe(12);
    expect(appendOlderVersions(15, 23)).toBe(23);
  });

  it("shows short lists completely without an older-versions step", () => {
    for (const total of [0, 1, 3, 4]) {
      expect(getInitialVisibleCount(total)).toBe(total);
      expect(hasOlderVersions(total, total)).toBe(false);
      expect(appendOlderVersions(total, total)).toBe(total);
    }
  });

  it("computes the chunk needed to auto-reveal a deep-linked version", () => {
    expect(getVisibleCountForIndex(0, 25)).toBe(5);
    expect(getVisibleCountForIndex(4, 25)).toBe(5);
    expect(getVisibleCountForIndex(5, 25)).toBe(15);
    expect(getVisibleCountForIndex(14, 25)).toBe(15);
    expect(getVisibleCountForIndex(15, 25)).toBe(25);
    expect(getVisibleCountForIndex(99, 100)).toBe(100);
    expect(getVisibleCountForIndex(24, 23)).toBe(5);
  });

  it("guards scroll loading: disabled before manual click, one trigger per bottom entry", () => {
    const guard = createLoadMoreGuard();
    expect(guard.onScroll(true)).toBe(false);

    guard.enableAfterManualAppend();
    expect(guard.onScroll(false)).toBe(false);
    expect(guard.onScroll(true)).toBe(true);
    // 同一轮触底事件重复触发、或未离开底部都不会再次触发。
    expect(guard.onScroll(true)).toBe(false);
    expect(guard.onScroll(true)).toBe(false);

    guard.releaseLock();
    // 仍停留在底部时不重复触发。
    expect(guard.onScroll(true)).toBe(false);
    // 离开底部后再次触底才允许下一批。
    expect(guard.onScroll(false)).toBe(false);
    expect(guard.onScroll(true)).toBe(true);

    guard.reset();
    expect(guard.onScroll(true)).toBe(false);

    // 带滚动位置时：同一位置重复事件不重复触发；追加内容后滚动到底部的新位置可继续触发。
    const positioned = createLoadMoreGuard();
    positioned.enableAfterManualAppend();
    expect(positioned.onScroll(true, 1200)).toBe(true);
    positioned.releaseLock();
    expect(positioned.onScroll(true, 1200)).toBe(false);
    expect(positioned.onScroll(true, 1200)).toBe(false);
    expect(positioned.onScroll(true, 2400)).toBe(true);
  });
});

describe("site-log data normalization", () => {
  it("normalizes desktop changelog entries newest-first and keeps nested searchable text", () => {
    const entries: ChangelogEntry[] = [
      {
        version: "v0.2.0",
        date: "2026-01-01",
        sourcePR: [12],
        items: [
          {
            text: "修复 **列表** 嵌套",
            items: [{ text: "补丁直链定位" }],
          },
        ],
      },
      { version: "0.3.0", date: "2026-02-01", items: [{ text: "新增搜索" }] },
      { version: "0.2.5", date: "2026-01-15", items: [{ text: "优化滚动" }] },
    ];
    const normalized = normalizeChangelogEntries(entries, "desktop");
    expect(normalized.map((entry) => entry.version)).toEqual(["0.3.0", "0.2.5", "0.2.0"]);
    expect(normalized[0].latest).toBe(true);
    expect(normalized[1].latest).toBe(false);
    expect(normalized[2].sourcePR).toEqual([12]);
    expect(normalized[2].items?.[0].items?.[0].text).toBe("补丁直链定位");
    expect(searchEntries(normalized, "补丁直链定位")).toHaveLength(1);
    expect(searchEntries(normalized, "#12")).toHaveLength(1);
  });

  it("keeps original order for entries without a valid date", () => {
    const sorted = sortEntriesNewestFirst([
      { date: "", id: "a" },
      { date: "2026-03-01", id: "b" },
      { date: "unknown", id: "c" },
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("normalizes model changelog payloads permissively", () => {
    const normalized = normalizeModelChangelog({
      latestVersion: "1.4.0",
      releases: [
        {
          version: "v1.4.0",
          date: "2026-10-25",
          impact: "major",
          summary: "模型摘要",
          sourcePR: [2],
          sections: [
            {
              title: "架构升级",
              items: [
                { type: "feat", title: "新基座", description: "描述文本" },
                { type: "unknown", title: "保留标题" },
              ],
            },
          ],
        },
        { version: "", date: "2026-10-01", sections: [] },
      ],
    });

    expect(normalized).toHaveLength(1);
    expect(normalized[0].version).toBe("1.4.0");
    expect(normalized[0].impact).toBe("major");
    expect(normalized[0].latest).toBe(true);
    expect(normalized[0].sourcePR).toEqual([2]);
    expect(searchEntries(normalized, "架构升级 新基座")).toHaveLength(1);
  });
});

describe("site-log full-history search", () => {
  const entries = makeEntries("desktop", 25);

  it("searches hidden older versions and body text, not just the visible 5", () => {
    expect(searchEntries(entries, "1.19.0").map((entry) => entry.version)).toEqual(["1.19.0"]);
    expect(searchEntries(entries, "v1.19").map((entry) => entry.version)).toEqual(["1.19.0"]);

    const withHiddenBody: SiteLogEntry[] = entries.map((entry, index) =>
      index === 19
        ? {
            ...entry,
            items: [{ text: "被折叠在历史里的关键字" }],
            searchText: "被折叠在历史里的关键字",
          }
        : entry,
    );
    expect(searchEntries(withHiddenBody, "被折叠在历史里").map((entry) => entry.version)).toEqual([
      "1.6.0",
    ]);
    expect(searchEntries(entries, "不存在的内容")).toEqual([]);
    expect(searchEntries(entries, "  ")).toHaveLength(25);
  });

  it("supports multi-term AND search and is case-insensitive", () => {
    const withEnglish = makeEntries("desktop", 3, { items: [{ text: "Fix Layout Shift" }] });
    expect(searchEntries(withEnglish, "fix layout")).toHaveLength(3);
    expect(searchEntries(withEnglish, "fix layout 1.2")).toHaveLength(1);
    expect(searchEntries(withEnglish, "FIX missing")).toEqual([]);
  });
});

describe("site-log deep links, legacy hashes and back navigation state", () => {
  const sources: SiteLogSourcesData = {
    ...makeSources({ desktop: 25, web: 19, model: 6 }),
    model: {
      status: "ok",
      entries: makeEntries("model", 6).map((entry) => ({
        ...entry,
        version: `2.${entry.version.split(".")[1]}.0`,
      })),
    },
  };

  it("parses legacy #desktop / #client / #web / #model and tab/source params", () => {
    expect(parseSiteLogLocation({ hash: "#desktop", search: "" }).source).toBe("desktop");
    expect(parseSiteLogLocation({ hash: "#client", search: "" }).source).toBe("desktop");
    expect(parseSiteLogLocation({ hash: "#web", search: "" }).source).toBe("web");
    expect(parseSiteLogLocation({ hash: "#model", search: "" }).source).toBe("model");
    expect(parseSiteLogLocation({ hash: "", search: "?tab=web" }).source).toBe("web");
    expect(parseSiteLogLocation({ hash: "", search: "?source=model" }).source).toBe("model");
  });

  it("parses version deep links and search query deep links", () => {
    expect(parseVersionHash("#v1.19.0")).toBe("1.19.0");
    expect(parseVersionHash("#1.19.0")).toBe("1.19.0");
    expect(parseVersionHash("#version-1.19.0")).toBe("1.19.0");
    expect(parseVersionHash("#web")).toBeNull();
    expect(parseVersionHash("#not-a-release")).toBeNull();

    expect(parseSiteLogLocation({ hash: "#v1.19.0", search: "" })).toEqual({
      source: null,
      query: "",
      targetVersion: "1.19.0",
    });
    expect(parseSiteLogLocation({ hash: "", search: "?q=%E4%BF%AE%E5%A4%8D" })).toEqual({
      source: null,
      query: "修复",
      targetVersion: null,
    });
    expect(parseSiteLogLocation({ hash: "#v1.4.0", search: "?tab=web&q=测试" })).toEqual({
      source: "web",
      query: "测试",
      targetVersion: "1.4.0",
    });
    expect(parseSiteLogLocation({ hash: "", search: "?version=1.2.3" }).targetVersion).toBe(
      "1.2.3",
    );
  });

  it("finds a version across sources and computes the required visible chunk", () => {
    const desktopTarget = findEntryForVersion(sources, "1.19.0", "desktop");
    expect(desktopTarget?.source).toBe("desktop");
    expect(desktopTarget?.index).toBe(6);
    expect(getVisibleCountForIndex(desktopTarget!.index, sources.desktop.entries.length)).toBe(15);

    const modelTarget = findEntryForVersion(sources, "v2.4.0", "desktop");
    expect(modelTarget?.source).toBe("model");
    expect(modelTarget?.entry.version).toBe("2.4.0");

    const legacyHashTarget = parseSiteLogLocation({ hash: "#web", search: "" });
    expect(legacyHashTarget.source).toBe("web");
    expect(findEntryForVersion(sources, "1.1.0", legacyHashTarget.source)?.source).toBe("web");
  });

  it("keeps old download URLs and scroll positioning helpers deterministic", () => {
    expect(getEntryAnchorId("v1.19.0")).toBe("v1.19.0");
    expect(getEntryAnchorId("")).toBeNull();
    expect(computeDockScrollTop(600, 56)).toBe(520);
    expect(computeDockScrollTop(600, 0)).toBe(576);
    expect(computeDockScrollTop(40, 56)).toBe(0);
  });
});

describe("site-log module copy", () => {
  it("uses Chinese for zh-prefixed locales and English otherwise", () => {
    expect(isChineseLocale("zh")).toBe(true);
    expect(isChineseLocale("zh-Hant")).toBe(true);
    expect(isChineseLocale("ZH-cn")).toBe(true);
    expect(isChineseLocale("en")).toBe(false);
    expect(isChineseLocale("ja")).toBe(false);
    expect(isChineseLocale("")).toBe(false);

    expect(getSiteLogCopy("zh").loadOlder).toBe("加载更早版本 ↓");
    expect(getSiteLogCopy("zh-Hant").title).toBe("更新记录");
    expect(getSiteLogCopy("en").loadOlder).toBe("Load older versions ↓");
    expect(getSiteLogCopy("ja").title).toBe("Changelog");
    expect(getSiteLogCopy("zh").modelOriginalLanguage).toBeNull();
    expect(getSiteLogCopy("en").modelOriginalLanguage).toContain("Chinese");
    expect(getSiteLogCopy("zh").totalCount(25)).toBe("共 25 个版本");
    expect(getSiteLogCopy("zh").shownCount(15, 25)).toBe("已显示 15 / 共 25 个版本");
    expect(getSiteLogCopy("zh").loadedMoreAnnouncement(25, 25)).toBe("已显示全部 25 个版本");
  });
});
