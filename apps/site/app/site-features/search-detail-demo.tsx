"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import type { SiteFeaturesCopy } from "./copy";
import {
  getSampleFilename,
  getSampleMarkdown,
  MDX_SHOWCASE_SAMPLE,
  SHOWCASE_SAMPLES,
} from "./showcase-samples";
import {
  findLineMatches,
  getDocLines,
  searchWorkspace,
  type WorkspaceSearchDoc,
} from "./workspace-search";

export interface SearchDetailDemoProps {
  readonly copy: SiteFeaturesCopy;
}

function renderHighlightedLine(
  line: string,
  ranges: readonly { start: number; end: number }[],
  activeColumn: number | undefined,
) {
  if (ranges.length === 0) return line;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      parts.push(line.slice(cursor, range.start));
    }
    parts.push(
      <mark
        key={index}
        className="sf-mark"
        data-current={range.start === activeColumn || undefined}
      >
        {line.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  });
  if (cursor < line.length) {
    parts.push(line.slice(cursor));
  }
  return parts;
}

function locateLine(container: HTMLDivElement | null, line: number) {
  const target = container?.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (!container || !target) return;
  container.scrollTop +=
    target.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    (container.clientHeight - target.clientHeight) / 2;
}

/**
 * 搜索细节：在示例工作区的真实文稿里按行匹配，点击结果在文稿预览中定位并高亮。
 * 快捷键按仓库实际工作区搜索绑定（Mac：⌘⇧F）。
 */
export function SearchDetailDemo({ copy }: SearchDetailDemoProps) {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.search;

  const docs = useMemo<readonly WorkspaceSearchDoc[]>(
    () =>
      [...SHOWCASE_SAMPLES, MDX_SHOWCASE_SAMPLE].map((sample) => ({
        id: sample.id,
        filename: getSampleFilename(sample, locale),
        markdown: getSampleMarkdown(sample, locale),
      })),
    [locale],
  );

  const [query, setQuery] = useState(visual.defaultQuery);
  const result = useMemo(() => searchWorkspace(docs, query), [docs, query]);
  const [activeKey, setActiveKey] = useState("");
  const active = result.flat.find((match) => match.id === activeKey) ?? result.flat[0] ?? null;
  const activeDoc = active ? (docs.find((doc) => doc.id === active.docId) ?? null) : null;
  const previewRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (active) locateLine(previewRef.current, active.line);
  }, [active]);

  const summary =
    result.total === 1
      ? visual.resultSummaryOne
      : visual.resultSummary.replace("{count}", String(result.total));
  const hasQuery = query.trim().length > 0;
  const lines = activeDoc ? getDocLines(activeDoc.markdown) : [];

  return (
    <div
      className="sf-search"
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.shiftKey &&
          !event.altKey &&
          event.code === "KeyF" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      }}
    >
      <div className="sf-search__bar">
        <MagnifyingGlassIcon className="sf-search__icon" aria-hidden="true" />
        <input
          ref={inputRef}
          className="sf-search__input"
          type="search"
          value={query}
          placeholder={visual.placeholder}
          aria-label={visual.inputAria}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveKey("");
          }}
        />
        <kbd className="sf-keycap">{visual.shortcut}</kbd>
      </div>

      {!hasQuery ? (
        <p className="sf-search__empty">{visual.emptyHint}</p>
      ) : result.total === 0 ? (
        <p className="sf-search__empty">{visual.noResults}</p>
      ) : (
        <>
          <p className="sf-search__meta">{summary}</p>
          <div className="sf-search__body">
            <ul className="sf-search__results" aria-label={visual.resultsAria}>
              {result.groups.map((group) => (
                <li key={group.docId} className="sf-search__group">
                  <p className="sf-search__file">{group.filename}</p>
                  <ul className="sf-search__group-list">
                    {group.matches.map((match) => {
                      const isActive = active?.id === match.id;
                      return (
                        <li key={match.id}>
                          <button
                            type="button"
                            className="sf-search__result"
                            data-active={isActive ? "true" : undefined}
                            aria-current={isActive ? "true" : undefined}
                            onClick={() => {
                              if (isActive) locateLine(previewRef.current, match.line);
                              else setActiveKey(match.id);
                            }}
                          >
                            <span className="sf-search__line">
                              {visual.lineFormat.replace("{line}", String(match.line))}
                            </span>
                            <span className="sf-search__snippet">
                              {match.prefix}
                              <mark className="sf-mark">{match.hit}</mark>
                              {match.suffix}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>

            {active && activeDoc ? (
              <div className="sf-search__locator">
                <p className="sf-search__locator-label">
                  {activeDoc.filename} · {visual.lineFormat.replace("{line}", String(active.line))}
                </p>
                <div
                  className="sf-search__preview"
                  ref={previewRef}
                  aria-label={visual.previewAria}
                  tabIndex={0}
                >
                  {lines.map((line, index) => {
                    const lineNumber = index + 1;
                    const isActive = lineNumber === active.line;
                    const ranges = findLineMatches(line, query);
                    return (
                      <div
                        key={lineNumber}
                        className="sf-search__preview-line"
                        data-line={lineNumber}
                        data-active={isActive ? "true" : undefined}
                      >
                        <span className="sf-search__line-no" aria-hidden="true">
                          {String(lineNumber).padStart(2, "0")}
                        </span>
                        <span className="sf-search__line-text">
                          {renderHighlightedLine(
                            line,
                            ranges,
                            isActive ? active.column : undefined,
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
