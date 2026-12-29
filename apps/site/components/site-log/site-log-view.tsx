"use client";

/**
 * @file site-log-view.tsx
 * @module site/components/site-log
 * @description
 * 日志页交互视图：来源切换（桌面端 / Web / 模型）、全历史搜索、
 * 首屏 5 条 + 手动追加 10 条后滚动追加 10 条、版本直链自动加载定位、
 * 旧 #desktop/#web/#model 兼容、历史返回同步、加载失败重试、焦点与读屏播报。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { getSiteLogCopy } from "./site-log-copy";
import { SiteLogEntryView } from "./site-log-entry";
import {
  AUTO_LOAD_THRESHOLD_PX,
  DEEP_LINK_TOP_GAP_PX,
  SITE_LOG_SOURCES,
  appendOlderVersions,
  computeDockScrollTop,
  createLoadMoreGuard,
  findEntryForVersion,
  getEntryAnchorId,
  getInitialVisibleCount,
  getVisibleCountForIndex,
  hasOlderVersions,
  parseSiteLogLocation,
  parseVersionHash,
  searchEntries,
  type SiteLogSource,
  type SiteLogSourcesData,
} from "./site-log-model";
import styles from "./site-log.module.css";

export interface SiteLogViewProps {
  locale: string;
  sources: SiteLogSourcesData;
}

export function SiteLogView({ locale, sources }: SiteLogViewProps) {
  const copy = useMemo(() => getSiteLogCopy(locale), [locale]);
  const [source, setSource] = useState<SiteLogSource>("desktop");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(() =>
    getInitialVisibleCount(sources.desktop.entries.length),
  );
  const [scrollEnabled, setScrollEnabled] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const [targetKey, setTargetKey] = useState<string | null>(null);

  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const copyRef = useRef(copy);
  copyRef.current = copy;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const visibleCountRef = useRef(visibleCount);
  visibleCountRef.current = visibleCount;
  const appendLockRef = useRef(false);
  const pendingSummaryFocusRef = useRef(false);
  const pendingTargetRef = useRef<{ key: string; version: string } | null>(null);
  const guardRef = useRef<ReturnType<typeof createLoadMoreGuard> | null>(null);
  if (guardRef.current === null) {
    guardRef.current = createLoadMoreGuard();
  }
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<SiteLogSource, HTMLButtonElement | null>>({
    desktop: null,
    web: null,
    model: null,
  });

  const sourceData = sources[source];
  const entries = sourceData.entries;
  const total = entries.length;
  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;
  const filteredEntries = useMemo(
    () => (isSearching ? searchEntries(entries, query) : entries),
    [entries, isSearching, query],
  );
  const visibleEntries = isSearching ? filteredEntries : filteredEntries.slice(0, visibleCount);
  const showLoadMore =
    sourceData.status === "ok" && !isSearching && hasOlderVersions(visibleCount, total);
  const showTotalCount = sourceData.status === "ok" && !isSearching && !showLoadMore && total > 0;

  const announce = useCallback((message: string) => {
    setLiveMessage(message);
  }, []);

  const appendMore = useCallback(() => {
    if (appendLockRef.current) {
      return false;
    }
    const current = visibleCountRef.current;
    const currentTotal = sourcesRef.current[sourceRef.current]?.entries.length ?? 0;
    if (query.trim() || current >= currentTotal) {
      return false;
    }
    const next = appendOlderVersions(current, currentTotal);
    if (next === current) {
      return false;
    }
    appendLockRef.current = true;
    visibleCountRef.current = next;
    setVisibleCount(next);
    announce(copy.loadedMoreAnnouncement(next, currentTotal));
    if (next >= currentTotal) {
      pendingSummaryFocusRef.current = true;
    }
    return true;
  }, [announce, copy, query]);

  const resetSourceState = useCallback(
    (
      nextSource: SiteLogSource,
      options: {
        announceSwitch?: boolean;
        focusTab?: boolean;
      } = {},
    ) => {
      const nextEntries = sources[nextSource].entries;
      const nextVisible = getInitialVisibleCount(nextEntries.length);
      visibleCountRef.current = nextVisible;
      appendLockRef.current = false;
      guardRef.current?.reset();
      pendingSummaryFocusRef.current = false;
      pendingTargetRef.current = null;
      setSource(nextSource);
      setVisibleCount(nextVisible);
      setQuery("");
      setScrollEnabled(false);
      setTargetKey(null);
      if (options.announceSwitch) {
        announce(
          copy.sourceSwitchedAnnouncement(
            copy.sources[nextSource],
            getInitialVisibleCount(nextEntries.length),
          ),
        );
      }
      if (options.focusTab) {
        requestAnimationFrame(() => tabRefs.current[nextSource]?.focus());
      }
    },
    [announce, copy, sources],
  );

  function selectSource(nextSource: SiteLogSource, moveFocus = false) {
    if (nextSource === source) {
      if (moveFocus) {
        tabRefs.current[nextSource]?.focus();
      }
      return;
    }

    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.hash = nextSource;
      url.searchParams.delete("tab");
      url.searchParams.delete("source");
      url.searchParams.delete("q");
      url.searchParams.delete("search");
      url.searchParams.delete("version");
      url.searchParams.delete("v");
      window.history.pushState(null, "", url.toString());
    }

    resetSourceState(nextSource, { announceSwitch: true, focusTab: moveFocus });
  }

  function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const currentIndex = SITE_LOG_SOURCES.indexOf(source);
    let nextIndex: number;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = SITE_LOG_SOURCES.length - 1;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + SITE_LOG_SOURCES.length) % SITE_LOG_SOURCES.length;
    } else {
      nextIndex = (currentIndex + 1) % SITE_LOG_SOURCES.length;
    }
    selectSource(SITE_LOG_SOURCES[nextIndex], true);
  }

  function handleQueryChange(nextQuery: string) {
    setQuery(nextQuery);
    setTargetKey(null);
    pendingTargetRef.current = null;

    if (nextQuery.trim()) {
      const count = searchEntries(entries, nextQuery).length;
      announce(count > 0 ? copy.searchResults(count) : copy.searchEmpty);
    } else {
      announce(copy.searchCleared);
    }

    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (parseVersionHash(url.hash)) {
        url.hash = source;
      }
      if (nextQuery.trim()) {
        url.searchParams.set("q", nextQuery);
      } else {
        url.searchParams.delete("q");
      }
      url.searchParams.delete("search");
      window.history.replaceState(null, "", url.toString());
    }
  }

  function clearSearch() {
    handleQueryChange("");
    searchInputRef.current?.focus();
  }

  function handleLoadMoreClick() {
    guardRef.current?.enableAfterManualAppend();
    if (!scrollEnabled) {
      setScrollEnabled(true);
    }
    appendMore();
  }

  // 同步浏览器地址栏的旧参数与 hash：#desktop/#web/#model/#client、版本直链、?q 搜索深链与后退/前进。
  useEffect(() => {
    const applyFromLocation = (initial: boolean) => {
      const currentSources = sourcesRef.current;
      const currentCopy = copyRef.current;
      const parsed = parseSiteLogLocation({
        hash: window.location.hash,
        search: window.location.search,
      });
      const target = parsed.targetVersion
        ? findEntryForVersion(currentSources, parsed.targetVersion, parsed.source ?? "desktop")
        : null;
      const nextSource: SiteLogSource = target ? target.source : (parsed.source ?? "desktop");
      let nextQuery = parsed.query;
      if (target && nextQuery.trim() && searchEntries([target.entry], nextQuery).length === 0) {
        nextQuery = "";
      }
      const nextEntries = currentSources[nextSource].entries;
      const nextVisible = target
        ? getVisibleCountForIndex(target.index, nextEntries.length)
        : getInitialVisibleCount(nextEntries.length);
      const previousSource = sourceRef.current;

      visibleCountRef.current = nextVisible;
      appendLockRef.current = false;
      guardRef.current?.reset();
      pendingSummaryFocusRef.current = false;
      pendingTargetRef.current = target
        ? { key: target.entry.key, version: target.entry.version }
        : null;
      setSource(nextSource);
      setVisibleCount(nextVisible);
      setQuery(nextQuery);
      setScrollEnabled(false);
      setTargetKey(target?.entry.key ?? null);

      if (initial) {
        return;
      }
      if (target) {
        // 定位与播报由滚动 effect 完成。
        return;
      }
      if (nextQuery.trim()) {
        const count = searchEntries(nextEntries, nextQuery).length;
        announce(count > 0 ? currentCopy.searchResults(count) : currentCopy.searchEmpty);
      } else if (previousSource !== nextSource) {
        announce(
          currentCopy.sourceSwitchedAnnouncement(
            currentCopy.sources[nextSource],
            getInitialVisibleCount(nextEntries.length),
          ),
        );
      }
    };

    applyFromLocation(true);
    const handleHistoryChange = () => applyFromLocation(false);
    window.addEventListener("popstate", handleHistoryChange);
    window.addEventListener("hashchange", handleHistoryChange);
    return () => {
      window.removeEventListener("popstate", handleHistoryChange);
      window.removeEventListener("hashchange", handleHistoryChange);
    };
  }, [announce]);

  // 手动追加后开启触底滚动加载；守卫保证只有「离开底部再回到触底」才触发下一次。
  useEffect(() => {
    if (!scrollEnabled) {
      return;
    }
    if (query.trim() || visibleCount >= total) {
      return;
    }
    const handleScroll = () => {
      const nearBottom =
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - AUTO_LOAD_THRESHOLD_PX;
      if (guardRef.current?.onScroll(nearBottom, window.scrollY)) {
        appendMore();
      }
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [appendMore, query, scrollEnabled, total, visibleCount]);

  // 提交后释放防重复锁；全部加载完毕后若按钮消失，将焦点交给末尾总数。
  useEffect(() => {
    appendLockRef.current = false;
    guardRef.current?.releaseLock();
    if (pendingSummaryFocusRef.current && !showLoadMore) {
      pendingSummaryFocusRef.current = false;
      summaryRef.current?.focus();
    }
  }, [showLoadMore, source, visibleCount]);

  // 深链目标加载到可见后，避开吸顶顶栏滚动定位并把焦点交给该条目。
  useEffect(() => {
    const pending = pendingTargetRef.current;
    if (!pending) {
      return;
    }
    if (!visibleEntries.some((entry) => entry.key === pending.key)) {
      return;
    }
    const anchorId = getEntryAnchorId(pending.version);
    const anchor = anchorId ? document.getElementById(anchorId) : null;
    const target = anchor && anchor.dataset.entryKey === pending.key ? anchor : null;
    if (!target) {
      return;
    }
    pendingTargetRef.current = null;
    const headerOffset = getStickyHeaderBottom();
    const entryTop = target.getBoundingClientRect().top + window.scrollY;
    target.style.scrollMarginTop = `${headerOffset + DEEP_LINK_TOP_GAP_PX}px`;
    window.scrollTo({ top: computeDockScrollTop(entryTop, headerOffset), behavior: "instant" });
    target.focus({ preventScroll: true });
    announce(copy.locatedAnnouncement(pending.version));
  }, [announce, copy, query, source, visibleCount, visibleEntries]);

  const showError = sourceData.status === "error";
  const showSearchCount =
    !showError && isSearching && filteredEntries.length > 0 && entries.length > 0;

  return (
    <main className={styles.root} data-site-log>
      <div className={styles.inner}>
        <div className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
          {liveMessage}
        </div>

        <header className={styles.header}>
          <h1 className={styles.title}>{copy.title}</h1>
          <p className={styles.description}>{copy.description}</p>

          <div className={styles.toolbar}>
            <div
              className={styles.tabs}
              role="tablist"
              aria-label={copy.tabsAria}
              onKeyDown={handleTabListKeyDown}
            >
              {SITE_LOG_SOURCES.map((sourceName) => {
                const active = sourceName === source;
                return (
                  <button
                    key={sourceName}
                    ref={(node) => {
                      tabRefs.current[sourceName] = node;
                    }}
                    type="button"
                    role="tab"
                    id={`site-log-tab-${sourceName}`}
                    aria-selected={active}
                    aria-controls="site-log-panel"
                    tabIndex={active ? 0 : -1}
                    className={[styles.tab, active ? styles.tabActive : ""]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={() => selectSource(sourceName)}
                  >
                    {copy.sources[sourceName]}
                  </button>
                );
              })}
            </div>

            <form
              className={styles.searchField}
              role="search"
              onSubmit={(event) => event.preventDefault()}
            >
              <SearchIcon />
              <input
                ref={searchInputRef}
                className={styles.searchInput}
                type="search"
                value={query}
                placeholder={copy.searchPlaceholder}
                aria-label={copy.searchLabel}
                autoComplete="off"
                spellCheck={false}
                enterKeyHint="search"
                onChange={(event) => handleQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    clearSearch();
                  }
                }}
              />
              {query ? (
                <button
                  type="button"
                  className={styles.clearButton}
                  aria-label={copy.clearSearch}
                  onClick={clearSearch}
                >
                  ×
                </button>
              ) : null}
            </form>
          </div>
        </header>

        {showSearchCount ? (
          <p className={styles.searchSummary}>{copy.searchResults(filteredEntries.length)}</p>
        ) : null}

        {source === "model" && !showError && entries.length > 0 && copy.modelOriginalLanguage ? (
          <p className={styles.modelNote}>{copy.modelOriginalLanguage}</p>
        ) : null}

        <div
          id="site-log-panel"
          role="tabpanel"
          aria-labelledby={`site-log-tab-${source}`}
          className={styles.panel}
        >
          {showError ? (
            <div className={styles.errorState} role="alert">
              <p className={styles.errorText}>{copy.loadError}</p>
              <button
                type="button"
                className={styles.retryButton}
                onClick={() => window.location.reload()}
              >
                {copy.retry}
              </button>
            </div>
          ) : entries.length === 0 ? (
            <p className={styles.emptyState}>{copy.empty}</p>
          ) : isSearching && filteredEntries.length === 0 ? (
            <p className={styles.emptyState}>{copy.searchEmpty}</p>
          ) : (
            <>
              <ol className={styles.list} aria-label={copy.listAria}>
                {visibleEntries.map((entry) => (
                  <li key={entry.key}>
                    <SiteLogEntryView
                      entry={entry}
                      source={source}
                      copy={copy}
                      targeted={targetKey === entry.key}
                    />
                  </li>
                ))}
              </ol>

              {!isSearching ? (
                <div className={styles.footer}>
                  {showLoadMore ? (
                    <>
                      <button
                        type="button"
                        className={styles.loadMoreButton}
                        onClick={handleLoadMoreClick}
                      >
                        {copy.loadOlder}
                      </button>
                      <p className={styles.countText}>{copy.shownCount(visibleCount, total)}</p>
                    </>
                  ) : showTotalCount ? (
                    <p ref={summaryRef} tabIndex={-1} className={styles.totalCount}>
                      {copy.totalCount(total)}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className={styles.backWrap}>
          <a className={styles.backLink} href="/">
            <span aria-hidden>←</span>
            {copy.backHome}
          </a>
        </div>
      </div>
    </main>
  );
}

function SearchIcon() {
  return (
    <svg
      className={styles.searchIcon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  );
}

/** 仅计算站点吸顶顶栏（排除日志条目自身的 header），用于深链定位避让。 */
function getStickyHeaderBottom(): number {
  if (typeof window === "undefined") {
    return 0;
  }
  let bottom = 0;
  for (const header of Array.from(document.querySelectorAll("header"))) {
    if (header.closest("[data-site-log]")) {
      continue;
    }
    const style = window.getComputedStyle(header);
    if (style.position !== "sticky" && style.position !== "fixed") {
      continue;
    }
    const rect = header.getBoundingClientRect();
    if (rect.bottom > 0 && rect.top <= 4) {
      bottom = Math.max(bottom, rect.bottom);
    }
  }
  return bottom;
}
