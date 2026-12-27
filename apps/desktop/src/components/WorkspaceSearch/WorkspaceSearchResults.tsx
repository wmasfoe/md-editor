import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "@md-editor/i18n";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { searchRelativePath, shortestSearchPaths } from "./search-display-path";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceTextMatch,
} from "../../app/search/workspace-search-types";
import { collectSearchResults } from "../FileTreePanel/utils";
import type { SearchResultNode } from "../FileTreePanel/types";
import { cx } from "../../lib/cx";
import { isComposingKeyboardEvent } from "../../lib/keyboard";

const row =
  "flex w-full min-w-0 items-center gap-1 rounded-lg border-0 px-2 py-1 text-left text-[13px] text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-primary)]";

interface Props {
  readonly rootPath: string;
  readonly tree: MarkdownFileTreeNode;
  readonly activePath: string | null;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly progress: WorkspaceSearchProgress | null;
  readonly status: string;
  readonly onOpenFile: (node: SearchResultNode) => void;
  readonly onOpenMatch: (group: WorkspaceSearchGroup, match: WorkspaceTextMatch) => void;
  readonly onEscape: () => void;
}

export function WorkspaceSearchResults(props: Props) {
  const { t } = useTranslation();
  const {
    rootPath,
    tree,
    activePath,
    query,
    caseSensitive,
    groups,
    progress,
    status,
    onOpenFile,
    onOpenMatch,
    onEscape,
  } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(520);
  const [expandedNames, setExpandedNames] = useState(false);
  const [namesOpen, setNamesOpen] = useState(true);
  const [contentsOpen, setContentsOpen] = useState(true);
  const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    setExpandedNames(false);
    setNamesOpen(true);
    setContentsOpen(true);
    setFolded(new Map());
  }, [query, caseSensitive, rootPath]);
  useEffect(() => {
    const element = rootRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHeight(entry.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const names = useMemo(() => {
    if (!query) return [];
    if (!caseSensitive) return collectSearchResults(tree, query.toLowerCase());
    return collectSearchResults(tree, query.toLowerCase()).filter((node) =>
      `${node.name}\n${node.path}`.includes(query),
    );
  }, [tree, query, caseSensitive]);
  const displayPaths = useMemo(
    () =>
      shortestSearchPaths([
        ...names.map((node) => searchRelativePath(rootPath, node.path)),
        ...groups.flatMap((group) =>
          group.path === null ? [] : [searchRelativePath(rootPath, group.path)],
        ),
      ]),
    [names, groups, rootPath],
  );
  const displayPath = (path: string) => {
    const relative = searchRelativePath(rootPath, path);
    return displayPaths.get(relative) ?? relative;
  };
  const initialNames = height < 260 ? 1 : height < 380 ? 2 : 3;
  const visibleNames = groups.length && !expandedNames ? names.slice(0, initialNames) : names;
  const failures = progress?.issueCounts["read-failed"] ?? 0;
  const skipped = progress
    ? Object.values(progress.issueCounts).reduce((sum, count) => sum + count, 0) - failures
    : 0;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKeyboardEvent(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
    );
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : Math.max(0, index - 1);
    if (rows[next]) {
      event.preventDefault();
      rows[next].focus();
    }
  }
  function header(label: string, open: boolean, toggle: () => void, current = false) {
    return (
      <button
        type="button"
        data-search-row
        className={cx(row, "font-medium text-[var(--theme-title)]")}
        aria-expanded={open}
        aria-current={current ? "page" : undefined}
        onClick={toggle}
      >
        <ChevronRightIcon
          className={cx("size-3 shrink-0", open && "rotate-90")}
          aria-hidden="true"
        />
        {label}
      </button>
    );
  }
  return (
    <div
      ref={rootRef}
      onKeyDown={onKeyDown}
      className="file-tree-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-14 pt-1"
    >
      {names.length > 0 && (
        <section>
          {header(`${t("sidebar.workspaceFileNames")} ${names.length}`, namesOpen, () =>
            setNamesOpen(!namesOpen),
          )}
          {namesOpen && (
            <>
              {visibleNames.map((node) => (
                <button
                  key={node.path}
                  data-search-row
                  type="button"
                  className={cx(
                    row,
                    node.path === activePath &&
                      "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
                  )}
                  title={node.path}
                  aria-current={node.path === activePath ? "page" : undefined}
                  onClick={() => onOpenFile(node)}
                >
                  <span className="min-w-0 truncate">{displayPath(node.path)}</span>
                </button>
              ))}
              {visibleNames.length < names.length && (
                <button
                  type="button"
                  data-search-row
                  className={row}
                  onClick={() => setExpandedNames(true)}
                >
                  {t("sidebar.workspaceShowMore", { count: names.length - visibleNames.length })}
                </button>
              )}
            </>
          )}
        </section>
      )}
      {groups.length > 0 && (
        <section>
          {header(
            `${t("sidebar.workspaceContents")} ${t("sidebar.workspaceCounts", { files: progress?.matchedFiles ?? groups.length, matches: progress?.totalMatches ?? 0 })}`,
            contentsOpen,
            () => setContentsOpen(!contentsOpen),
          )}
          {contentsOpen &&
            groups.map((group, index) => {
              const open = folded.get(group.id) ?? index === 0;
              const name = group.path ? displayPath(group.path) : t("sidebar.workspaceUntitled");
              return (
                <div key={group.id}>
                  {header(
                    `${name} · ${group.totalMatches}`,
                    open,
                    () => setFolded((previous) => new Map(previous).set(group.id, !open)),
                    group.path === activePath,
                  )}
                  {open &&
                    group.matches.map((match) => {
                      const start = Math.max(0, match.from - match.context.from);
                      const end = Math.min(
                        match.context.text.length,
                        match.to - match.context.from,
                      );
                      return (
                        <button
                          key={`${match.from}:${match.to}`}
                          type="button"
                          data-search-row
                          aria-label={t("sidebar.workspaceMatchLabel", {
                            name,
                            line: match.line,
                            snippet: match.context.text,
                          })}
                          aria-current={group.path === activePath ? "location" : undefined}
                          className={cx(
                            row,
                            "pl-6",
                            group.path === activePath &&
                              "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
                          )}
                          onClick={() => onOpenMatch(group, match)}
                        >
                          <span className="shrink-0 tabular-nums">{match.line}</span>
                          <span className="min-w-0 truncate">
                            {match.context.leadingClipped ? "…" : ""}
                            {match.context.text.slice(0, start)}
                            <mark className="bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]">
                              {match.context.text.slice(start, end)}
                            </mark>
                            {match.context.text.slice(end)}
                            {match.context.trailingClipped ? "…" : ""}
                          </span>
                        </button>
                      );
                    })}
                </div>
              );
            })}
        </section>
      )}
      <div aria-live="polite" className="px-2 py-1 text-[12px] text-[var(--theme-control-subtle)]">
        {progress && (
          <span className="sr-only">
            {t("sidebar.workspaceFileNames")} {names.length}; {t("sidebar.workspaceContents")}{" "}
            {t("sidebar.workspaceCounts", {
              files: progress.matchedFiles,
              matches: progress.totalMatches,
            })}
          </span>
        )}
        {status === "loading" && t("sidebar.workspaceSearching")}
        {status === "failed" && t("sidebar.workspaceFailed")}
        {status === "query-too-long" && t("sidebar.workspaceQueryTooLong")}
        {status === "complete" &&
          !names.length &&
          !groups.length &&
          t("sidebar.workspaceNoResults")}
        {skipped > 0 && <p>{t("sidebar.workspaceSkipped", { count: skipped })}</p>}
        {failures > 0 && <p>{t("sidebar.workspaceReadFailures", { count: failures })}</p>}
        {(progress?.truncated || progress?.issuesTruncated) && <p>{t("sidebar.workspaceLimit")}</p>}
      </div>
    </div>
  );
}
