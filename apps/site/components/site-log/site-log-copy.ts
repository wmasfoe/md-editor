/**
 * @file site-log-copy.ts
 * @module site/components/site-log
 * @description
 * 日志页专属模块内的中英文文案。
 *
 * 约定：locale 以 zh 开头使用中文，其余语言统一使用英文；不依赖站点的共享 i18n 字典，
 * 这样模块可以在新站点 shell 中独立挂载、独立测试。
 */

import type { SiteLogSource } from "./site-log-model";

export interface SiteLogCopy {
  title: string;
  description: string;
  tabsAria: string;
  sources: Record<SiteLogSource, string>;
  searchLabel: string;
  searchPlaceholder: string;
  clearSearch: string;
  searchResults: (count: number) => string;
  searchEmpty: string;
  searchCleared: string;
  listAria: string;
  latestBadge: string;
  importantBadge: string;
  pullRequestAria: (number: number) => string;
  modelOriginalLanguage: string | null;
  loadOlder: string;
  shownCount: (shown: number, total: number) => string;
  totalCount: (total: number) => string;
  loadedMoreAnnouncement: (shown: number, total: number) => string;
  sourceSwitchedAnnouncement: (label: string, shown: number) => string;
  locatedAnnouncement: (version: string) => string;
  empty: string;
  loadError: string;
  retry: string;
  downloadVersion: string;
  downloadShort: string;
  downloadAria: (version: string) => string;
  directDownloads: string;
  allArchitectures: string;
  backHome: string;
  itemTypes: Record<string, string>;
}

const ZH_COPY: SiteLogCopy = {
  title: "更新记录",
  description: "Inkpoint 桌面端、Web 版与本地模型的全部版本更新，按时间从新到旧排列。",
  tabsAria: "选择更新记录类型",
  sources: {
    desktop: "桌面端",
    web: "Web 版",
    model: "模型",
  },
  searchLabel: "搜索更新记录",
  searchPlaceholder: "搜索版本号或更新内容",
  clearSearch: "清除搜索",
  searchResults: (count) => `找到 ${count} 个版本`,
  searchEmpty: "没有找到匹配的版本。",
  searchCleared: "已清除搜索",
  listAria: "更新记录列表",
  latestBadge: "最新",
  importantBadge: "重点更新",
  pullRequestAria: (number) => `查看关联 Pull Request #${number}`,
  modelOriginalLanguage: null,
  loadOlder: "加载更早版本 ↓",
  shownCount: (shown, total) => `已显示 ${shown} / 共 ${total} 个版本`,
  totalCount: (total) => `共 ${total} 个版本`,
  loadedMoreAnnouncement: (shown, total) =>
    shown >= total ? `已显示全部 ${total} 个版本` : `已显示 ${shown} / 共 ${total} 个版本`,
  sourceSwitchedAnnouncement: (label, shown) =>
    shown > 0 ? `已切换到${label}，显示最新 ${shown} 个版本` : `已切换到${label}，暂无版本`,
  locatedAnnouncement: (version) => `已定位到 v${version}`,
  empty: "暂无更新记录。",
  loadError: "更新记录加载失败，请检查网络后重试。",
  retry: "重试",
  downloadVersion: "下载此版本",
  downloadShort: "下载",
  downloadAria: (version) => `下载 v${version}`,
  directDownloads: "直链下载",
  allArchitectures: "查看全部架构",
  backHome: "返回首页",
  itemTypes: {
    feat: "新增",
    perf: "优化",
    fix: "修复",
    refactor: "重构",
    breaking: "重点变更",
    other: "其他",
  },
};

const EN_COPY: SiteLogCopy = {
  title: "Changelog",
  description:
    "Every update to Inkpoint Desktop, Web Playground, and the local models, newest first.",
  tabsAria: "Select changelog source",
  sources: {
    desktop: "Desktop",
    web: "Web",
    model: "Models",
  },
  searchLabel: "Search changelog",
  searchPlaceholder: "Search versions or release notes",
  clearSearch: "Clear search",
  searchResults: (count) => `${count} ${count === 1 ? "version" : "versions"} found`,
  searchEmpty: "No matching versions found.",
  searchCleared: "Search cleared",
  listAria: "Changelog entries",
  latestBadge: "Latest",
  importantBadge: "Major update",
  pullRequestAria: (number) => `View pull request #${number}`,
  modelOriginalLanguage: "Model release notes are published in Chinese.",
  loadOlder: "Load older versions ↓",
  shownCount: (shown, total) => `${shown} of ${total} versions shown`,
  totalCount: (total) => `${total} versions in total`,
  loadedMoreAnnouncement: (shown, total) =>
    shown >= total ? `All ${total} versions shown` : `Showing ${shown} of ${total} versions`,
  sourceSwitchedAnnouncement: (label, shown) =>
    shown > 0
      ? `Switched to ${label}, showing the latest ${shown} ${shown === 1 ? "version" : "versions"}`
      : `Switched to ${label}, no versions yet`,
  locatedAnnouncement: (version) => `Jumped to v${version}`,
  empty: "No updates yet.",
  loadError: "Couldn't load the release notes. Check your connection and try again.",
  retry: "Retry",
  downloadVersion: "Download this version",
  downloadShort: "Download",
  downloadAria: (version) => `Download v${version}`,
  directDownloads: "Direct downloads",
  allArchitectures: "View all architectures",
  backHome: "Back to home",
  itemTypes: {
    feat: "Added",
    perf: "Improved",
    fix: "Fixed",
    refactor: "Refactored",
    breaking: "Breaking",
    other: "Other",
  },
};

/** 以 zh 前缀判定中文，其余一律走英文。 */
export function isChineseLocale(locale: string): boolean {
  return typeof locale === "string" && locale.trim().toLowerCase().startsWith("zh");
}

export function getSiteLogCopy(locale: string): SiteLogCopy {
  return isChineseLocale(locale) ? ZH_COPY : EN_COPY;
}
