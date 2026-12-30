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
import { ArrowPathIcon, ChevronRightIcon } from "@heroicons/react/24/outline";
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
import { searchGroupKey, searchMatchKey } from "../../app/stores/workspace-search-keys";
import { useWorkspaceSearchSelectionStore } from "../../app/stores/workspace-search-selection-store";
import { useWorkspaceSearchUiStore } from "../../app/stores/workspace-search-ui-store";

const row =
  "flex w-full min-w-0 items-center gap-1 rounded-lg border-0 px-2 py-1 text-left text-[13px] text-[var(--theme-control-text)] hover:bg-[var(--theme-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--theme-primary)]";

function isActivationKey(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Enter" || event.key === " " || event.key === "Spacebar" || event.code === "Space"
  );
}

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
  /** A prior completed view is retained for a first-save recheck; all rows stay inert. */
  readonly reverifying?: boolean;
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
    reverifying = false,
    onOpenFile,
    onOpenMatch,
    onFileContextMenu,
    onEscape,
    renamePort,
    renameRef,
  } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const reverifyingRef = useRef(reverifying);
  reverifyingRef.current = reverifying;
  const pendingMatch = useWorkspaceSearchSelectionStore((state) => state.pendingMatch);
  const selectedMatch = useWorkspaceSearchSelectionStore((state) => state.selectedMatch);
  const defaultOpenId = useRef<string | undefined>(undefined);
  const visibleAnchors = useRef<readonly { key: string; top: number }[]>([]);
  const captureAnchor = (root: HTMLDivElement) => {
    const bounds = root.getBoundingClientRect();
    const visible = [];
    for (const element of root.querySelectorAll<HTMLElement>("[data-search-anchor]")) {
      const { top, bottom } = element.getBoundingClientRect();
      if (top >= bounds.bottom) break;
      if (bottom > bounds.top && element.dataset.searchAnchor)
        visible.push({ key: element.dataset.searchAnchor, top: top - bounds.top });
    }
    visibleAnchors.current = visible;
  };
  const [editing, setEditing] = useState<RenameState | null>(null);
  const pendingFocus = useRef<{ state: RenameState; affectedPath: string | null } | null>(null);
  useEffect(() => {
    if (!reverifying) return;
    pendingFocus.current = null;
    setEditing(null);
  }, [reverifying]);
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
  useLayoutEffect(() => {
    defaultOpenId.current = undefined;
    visibleAnchors.current = [];
  }, [query, caseSensitive, rootPath]);
  useLayoutEffect(() => {
    const first = groups[0];
    if (
      first &&
      (!defaultOpenId.current ||
        !groups.some((group) => searchGroupKey(group) === defaultOpenId.current))
    )
      defaultOpenId.current = searchGroupKey(first);
    const root = rootRef.current;
    if (!root) return;
    if (visibleAnchors.current.length && root.scrollTop > 0) {
      const byKey = new Map(
        Array.from(
          root.querySelectorAll<HTMLElement>("[data-search-anchor]"),
          (element) => [element.dataset.searchAnchor, element] as const,
        ),
      );
      for (const anchor of visibleAnchors.current) {
        const element = byKey.get(anchor.key);
        if (!element) continue;
        root.scrollTop +=
          element.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.top;
        break;
      }
    }
    captureAnchor(root);
  }, [groups]);
  useEffect(() => {
    if (
      status === "complete" &&
      selectedMatch &&
      !groups.some((group) =>
        group.matches.some((match) => searchMatchKey(group, match) === selectedMatch),
      )
    ) {
      useWorkspaceSearchSelectionStore.getState().forgetMatch(selectedMatch);
    }
  }, [groups, selectedMatch, status]);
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
  const defaultOpenKey =
    defaultOpenId.current && groups.some((group) => searchGroupKey(group) === defaultOpenId.current)
      ? defaultOpenId.current
      : groups[0]
        ? searchGroupKey(groups[0])
        : undefined;
  const initialNames = height < 260 ? 1 : height < 380 ? 2 : 3;
  const visibleNames = groups.length && !expandedNames ? names.slice(0, initialNames) : names;
  useImperativeHandle(
    renameRef,
    () => ({
      requestRename(workspaceSession, sourcePath) {
        if (reverifyingRef.current) return false;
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
    !reverifyingRef.current &&
    Boolean(renamePort?.sessionIsCurrent(state.workspaceSession)) &&
    useWorkspaceSearchUiStore.getState().inputVersion === state.inputVersion &&
    latestSearch.current.query === state.query &&
    latestSearch.current.caseSensitive === state.caseSensitive &&
    latestSearch.current.rootPath === state.rootPath;
  const activeEditing = !reverifying && editing && editingIsCurrent(editing) ? editing : null;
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

  const preventRetainedMouseDown = (event: MouseEvent<HTMLButtonElement>) => {
    if (!reverifyingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const activate = (event: MouseEvent<HTMLButtonElement>, action: () => void) => {
    if (reverifyingRef.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    action();
  };
  const contextMenu = (event: MouseEvent<HTMLButtonElement>, action?: () => void) => {
    if (reverifyingRef.current) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    action?.();
  };
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    protectButtonEditing(event);
    if (isComposingKeyboardEvent(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const rows = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-search-row]"),
      );
      const index = rows.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      const next =
        event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : Math.max(0, index - 1);
      event.preventDefault();
      rows[next]?.focus();
      return;
    }
    if (reverifyingRef.current && isActivationKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function onKeyUp(event: KeyboardEvent<HTMLDivElement>) {
    if (!reverifyingRef.current || !isActivationKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  function header(
    label: string,
    open: boolean,
    toggle: () => void,
    current = false,
    anchor?: string,
  ) {
    return (
      <button
        type="button"
        data-search-row
        data-search-anchor={anchor}
        className={cx(row, "font-medium text-[var(--theme-title)]")}
        aria-expanded={open}
        aria-current={current ? "page" : undefined}
        aria-disabled={reverifying || undefined}
        onMouseDown={preventRetainedMouseDown}
        onClick={(event) => activate(event, toggle)}
        onContextMenu={(event) => contextMenu(event)}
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
      onKeyUp={onKeyUp}
      onScroll={(event) => captureAnchor(event.currentTarget)}
      className="file-tree-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-14 pt-1 [overflow-anchor:none]"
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
                    data-search-anchor={`name:${node.path}`}
                    type="button"
                    className={cx(
                      row,
                      node.path === activePath &&
                        "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
                    )}
                    title={node.path}
                    aria-current={node.path === activePath ? "page" : undefined}
                    aria-disabled={reverifying || undefined}
                    onMouseDown={preventRetainedMouseDown}
                    onClick={(event) => activate(event, () => onOpenFile(node))}
                    onContextMenu={(event) =>
                      contextMenu(event, () => onFileContextMenu?.(event, node))
                    }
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
                  aria-disabled={reverifying || undefined}
                  onMouseDown={preventRetainedMouseDown}
                  onClick={(event) => activate(event, () => setExpandedNames(true))}
                  onContextMenu={(event) => contextMenu(event)}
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
              const groupKey = searchGroupKey(group);
              const open =
                folded.get(groupKey) ??
                (defaultOpenKey ? groupKey === defaultOpenKey : index === 0);
              const name = group.path ? displayPath(group.path) : t("sidebar.workspaceUntitled");
              return (
                <div key={groupKey}>
                  {header(
                    `${name} · ${group.totalMatches}`,
                    open,
                    () => setFolded((previous) => new Map(previous).set(groupKey, !open)),
                    group.path === activePath,
                    `group:${groupKey}`,
                  )}
                  {open &&
                    group.matches.map((match) => {
                      const key = searchMatchKey(group, match);
                      const pending = !reverifying && pendingMatch?.key === key;
                      const selected = selectedMatch === key;
                      const current = selected || (!selectedMatch && group.path === activePath);
                      const slow = pending && pendingMatch.slow;
                      const start = Math.max(0, match.from - match.context.from);
                      const end = Math.min(
                        match.context.text.length,
                        match.to - match.context.from,
                      );
                      return (
                        <button
                          key={key}
                          type="button"
                          data-search-row
                          data-search-anchor={key}
                          aria-busy={slow || undefined}
                          aria-label={t("sidebar.workspaceMatchLabel", {
                            name,
                            line: match.line,
                            snippet: match.context.text,
                          })}
                          aria-current={current ? "location" : undefined}
                          aria-disabled={reverifying || undefined}
                          onMouseDown={preventRetainedMouseDown}
                          onContextMenu={(event) => contextMenu(event)}
                          className={cx(
                            row,
                            "pl-6 active:bg-[var(--theme-control-active)]",
                            (current || pending) &&
                              "bg-[var(--theme-primary-soft)] text-[var(--theme-primary)]",
                          )}
                          onClick={(event) => activate(event, () => onOpenMatch(group, match))}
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
                          {slow && (
                            <ArrowPathIcon
                              aria-hidden="true"
                              className="ms-auto size-3 shrink-0 motion-safe:animate-spin"
                            />
                          )}
                        </button>
                      );
                    })}
                </div>
              );
            })}
        </section>
      )}
      <div
        aria-live="polite"
        aria-busy={reverifying || undefined}
        className="px-2 py-1 text-[12px] text-[var(--theme-control-subtle)]"
      >
        {!reverifying && progress && (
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
