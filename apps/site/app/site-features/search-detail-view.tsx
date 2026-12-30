"use client";

import { useMemo, type KeyboardEventHandler, type RefObject } from "react";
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
  type WorkspaceSearchMatch,
} from "./workspace-search";

function renderHighlightedLine(
  line: string,
  ranges: readonly { start: number; end: number }[],
  activeColumn: number | undefined,
) {
  if (ranges.length === 0) return line;
  const parts: React.ReactNode[] = [];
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

export interface SearchDetailModel {
  readonly docs: readonly WorkspaceSearchDoc[];
  readonly result: ReturnType<typeof searchWorkspace>;
  readonly active: WorkspaceSearchMatch | null;
  readonly activeDoc: WorkspaceSearchDoc | null;
  readonly summary: string;
  readonly hasQuery: boolean;
  readonly lines: readonly string[];
}

/** Pure state projection shared by the live search demo and its loading placeholder. */
export function createSearchDetailModel(
  copy: SiteFeaturesCopy,
  query: string,
  activeKey: string,
): SearchDetailModel {
  const locale = copy.locale;
  const visual = copy.sections.details.visuals.search;
  const docs: WorkspaceSearchDoc[] = [...SHOWCASE_SAMPLES, MDX_SHOWCASE_SAMPLE].map((sample) => ({
    id: sample.id,
    filename: getSampleFilename(sample, locale),
    markdown: getSampleMarkdown(sample, locale),
  }));
  const result = searchWorkspace(docs, query);
  const active = result.flat.find((match) => match.id === activeKey) ?? result.flat[0] ?? null;
  const activeDoc = active ? (docs.find((doc) => doc.id === active.docId) ?? null) : null;
  const summary =
    result.total === 1
      ? visual.resultSummaryOne
      : visual.resultSummary.replace("{count}", String(result.total));

  return {
    docs,
    result,
    active,
    activeDoc,
    summary,
    hasQuery: query.trim().length > 0,
    lines: activeDoc ? getDocLines(activeDoc.markdown) : [],
  };
}

export function useSearchDetailModel(copy: SiteFeaturesCopy, query: string, activeKey: string) {
  return useMemo(() => createSearchDetailModel(copy, query, activeKey), [copy, query, activeKey]);
}

export interface SearchDetailViewProps {
  readonly copy: SiteFeaturesCopy;
  readonly query: string;
  readonly model: SearchDetailModel;
  readonly interactive: boolean;
  readonly previewRef?: RefObject<HTMLDivElement | null>;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  readonly onQueryChange?: (query: string) => void;
  readonly onMatchClick?: (match: WorkspaceSearchMatch, isActive: boolean) => void;
}

/** The complete search card markup; placeholders render the same shell inert. */
export function SearchDetailView({
  copy,
  query,
  model,
  interactive,
  previewRef,
  inputRef,
  onKeyDown,
  onQueryChange,
  onMatchClick,
}: SearchDetailViewProps) {
  const visual = copy.sections.details.visuals.search;
  const { result, active, activeDoc, summary, hasQuery, lines } = model;

  return (
    <div
      className="sf-search"
      data-search-placeholder={interactive ? undefined : "true"}
      aria-hidden={interactive ? undefined : "true"}
      inert={interactive ? undefined : true}
      onKeyDown={interactive ? onKeyDown : undefined}
    >
      <div className="sf-search__bar">
        <MagnifyingGlassIcon className="sf-search__icon" aria-hidden="true" />
        {interactive ? (
          <input
            ref={inputRef}
            className="sf-search__input"
            type="search"
            value={query}
            placeholder={visual.placeholder}
            aria-label={visual.inputAria}
            onChange={(event) => {
              onQueryChange?.(event.target.value);
            }}
          />
        ) : (
          // Mirror the input as plain text so loading placeholders expose no focusable duplicate.
          <div className="sf-search__input">{query}</div>
        )}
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
            <ul
              className="sf-search__results"
              aria-label={interactive ? visual.resultsAria : undefined}
            >
              {result.groups.map((group) => (
                <li key={group.docId} className="sf-search__group">
                  <p className="sf-search__file">{group.filename}</p>
                  <ul className="sf-search__group-list">
                    {group.matches.map((match) => {
                      const isActive = active?.id === match.id;
                      const content = (
                        <>
                          <span className="sf-search__line">
                            {visual.lineFormat.replace("{line}", String(match.line))}
                          </span>
                          <span className="sf-search__snippet">
                            {match.prefix}
                            <mark className="sf-mark">{match.hit}</mark>
                            {match.suffix}
                          </span>
                        </>
                      );
                      return (
                        <li key={match.id}>
                          {interactive ? (
                            <button
                              type="button"
                              className="sf-search__result"
                              data-active={isActive ? "true" : undefined}
                              aria-current={isActive ? "true" : undefined}
                              onClick={() => {
                                onMatchClick?.(match, isActive);
                              }}
                            >
                              {content}
                            </button>
                          ) : (
                            <span
                              className="sf-search__result"
                              data-active={isActive ? "true" : undefined}
                            >
                              {content}
                            </span>
                          )}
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
                  aria-label={interactive ? visual.previewAria : undefined}
                  tabIndex={interactive ? 0 : undefined}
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

/** Inert copy of the initial search card: same responsive shell and typography, no behavior. */
export function SearchDetailPlaceholder({ copy }: { readonly copy: SiteFeaturesCopy }) {
  const query = copy.sections.details.visuals.search.defaultQuery;
  const model = useSearchDetailModel(copy, query, "");
  return <SearchDetailView copy={copy} query={query} model={model} interactive={false} />;
}
