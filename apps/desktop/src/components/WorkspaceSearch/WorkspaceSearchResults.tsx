import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from "react";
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
import { protectButtonEditing } from "../../lib/protect-button-editing";
import { SearchRenameRow, type SearchRenameRowProps } from "./SearchRenameRow";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";

const row =
  "flex w-full min-w-0 items-center gap-1 rounded-lg border-0 px-2 py-1 text-left text-[13px] text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-primary)]";

export interface WorkspaceSearchRenameHandle {
  requestRename(workspaceSession: number, sourcePath: string): boolean;
}

export interface WorkspaceSearchRenamePort {
  readonly renameResultItem: SearchRenameRowProps["renameResultItem"];
  readonly sourceIsCurrent: SearchRenameRowProps["sourceIsCurrent"];
  readonly sessionIsCurrent: SearchRenameRowProps["sessionIsCurrent"];
  readonly onFailureAfterExit: SearchRenameRowProps["onFailureAfterExit"];
  readonly busyMessage: string;
  readonly staleMessage: string;
}

interface RenameState {
  readonly workspaceSession: number;
  readonly inputVersion: number;
  readonly node: SearchResultNode;
  readonly index: number;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly rootPath: string;
}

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
  readonly onFileContextMenu?: (
    event: MouseEvent<HTMLButtonElement>,
    node: SearchResultNode,
  ) => void;
  readonly onEscape: () => void;
  readonly renamePort?: WorkspaceSearchRenamePort;
  readonly renameRef?: Ref<WorkspaceSearchRenameHandle>;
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
    onFileContextMenu,
    onEscape,
    renamePort,
    renameRef,
  } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<RenameState | null>(null);
  const pendingFocus = useRef<{ state: RenameState; affectedPath: string | null } | null>(null);
  const latestSearch = useRef({ query, caseSensitive, rootPath });
  latestSearch.current = { query, caseSensitive, rootPath };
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
  // Filename search ignores outer whitespace. Content matches use the original query.
  const filenameQuery = query.trim();
  const names = useMemo(() => {
    if (!filenameQuery) return [];
    const matches = collectSearchResults(tree, filenameQuery.toLowerCase());
    return caseSensitive
      ? matches.filter((node) => `${node.name}\n${node.path}`.includes(filenameQuery))
      : matches;
  }, [tree, filenameQuery, caseSensitive]);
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
  useImperativeHandle(
    renameRef,
    () => ({
      requestRename(workspaceSession, sourcePath) {
        const index = visibleNames.findIndex((node) => node.path === sourcePath);
        const node = visibleNames[index];
        if (
          !namesOpen ||
          !renamePort ||
          !node ||
          !renamePort.sourceIsCurrent(workspaceSession, sourcePath)
        )
          return false;
        setEditing({
          workspaceSession,
          inputVersion: useWorkspaceSearchUiStore.getState().inputVersion,
          node,
          index,
          query,
          caseSensitive,
          rootPath,
        });
        return true;
      },
    }),
    [visibleNames, namesOpen, renamePort, query, caseSensitive, rootPath],
  );
  const editingIsCurrent = (state: RenameState) =>
    Boolean(renamePort?.sessionIsCurrent(state.workspaceSession)) &&
    useWorkspaceSearchUiStore.getState().inputVersion === state.inputVersion &&
    latestSearch.current.query === state.query &&
    latestSearch.current.caseSensitive === state.caseSensitive &&
    latestSearch.current.rootPath === state.rootPath;
  const activeEditing = editing && editingIsCurrent(editing) ? editing : null;
  if (editing && !activeEditing) {
    // Retire the edit when the search changes so revisiting a query cannot resurrect it.
    setEditing(null);
  }
  const displayedNames =
    activeEditing && !visibleNames.some((node) => node.path === activeEditing.node.path)
      ? [
          ...visibleNames.slice(0, activeEditing.index),
          activeEditing.node,
          ...visibleNames.slice(activeEditing.index),
        ]
      : visibleNames;
  const finishRename = (state: RenameState, affectedPath: string | null, restore: boolean) => {
    pendingFocus.current = restore ? { state, affectedPath } : null;
    setEditing(null);
  };
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (editing || !pending) return;
    pendingFocus.current = null;
    if (!editingIsCurrent(pending.state) || document.activeElement !== document.body) return;
    const rows = Array.from(
      rootRef.current?.querySelectorAll<HTMLButtonElement>("button[data-search-path]") ?? [],
    );
    const destination =
      rows.find((item) => item.dataset.searchPath === pending.affectedPath) ??
      rows[pending.state.index] ??
      rows[pending.state.index - 1];
    if (destination) destination.focus();
    else onEscape();
  });
  const failures = progress?.issueCounts["read-failed"] ?? 0;
  const skipped = progress
    ? Object.values(progress.issueCounts).reduce((sum, count) => sum + count, 0) - failures
    : 0;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    protectButtonEditing(event);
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
    const index = rows.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next =
      event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : Math.max(0, index - 1);
    event.preventDefault();
    rows[next]?.focus();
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
      {(names.length > 0 || activeEditing) && (
        <section>
          {header(`${t("sidebar.workspaceFileNames")} ${names.length}`, namesOpen, () => {
            if (namesOpen) setEditing(null);
            setNamesOpen(!namesOpen);
          })}
          {namesOpen && (
            <>
              {displayedNames.map((node) =>
                activeEditing && node.path === activeEditing.node.path && renamePort ? (
                  <SearchRenameRow
                    key={node.path}
                    workspaceSession={activeEditing.workspaceSession}
                    sourcePath={node.path}
                    originalName={node.name}
                    label={`${t("fileTree.contextMenu.rename")} ${node.name}`}
                    busyMessage={renamePort.busyMessage}
                    staleMessage={renamePort.staleMessage}
                    renameResultItem={renamePort.renameResultItem}
                    sourceIsCurrent={renamePort.sourceIsCurrent}
                    sessionIsCurrent={renamePort.sessionIsCurrent}
                    interactionIsCurrent={() => editingIsCurrent(activeEditing)}
                    onFailureAfterExit={renamePort.onFailureAfterExit}
                    onCancel={(restore) => finishRename(activeEditing, node.path, restore)}
                    onComplete={(result, restore) =>
                      finishRename(
                        activeEditing,
                        result.kind === "applied" ? result.affectedPath : node.path,
                        restore,
                      )
                    }
                  />
                ) : (
                  <button
                    key={node.path}
                    data-search-row
                    data-search-path={node.path}
                    type="button"
                    className={cx(
                      row,
                      node.path === activePath &&
                        "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
                    )}
                    title={node.path}
                    aria-current={node.path === activePath ? "page" : undefined}
                    onClick={() => onOpenFile(node)}
                    onContextMenu={(event) => onFileContextMenu?.(event, node)}
                  >
                    <span className="min-w-0 truncate">{displayPath(node.path)}</span>
                  </button>
                ),
              )}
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
