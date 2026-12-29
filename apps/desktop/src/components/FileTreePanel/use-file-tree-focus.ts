import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { desktopPathStyle } from "../../app/files/workspace-path";
import { captureSidebarFocusOwner } from "../AppSidebar/sidebar-focus-ownership";
import {
  createFileTreeFocusLookup,
  findFileTreeAncestor,
  resolveFileTreeFocusFallback,
  type VisibleFileTreeRow,
} from "./file-tree-keyboard";

/** Space reserved for the sidebar fade and dock. */
export const FILE_TREE_BOTTOM_OCCLUSION_PX = 52;
export const FILE_TREE_TOP_MARGIN_PX = 4;

export type FileTreeFocusLease = ReturnType<typeof captureSidebarFocusOwner>;

export type FileTreeFocusRequest = (
  | {
      readonly kind: "rows";
      readonly candidates: readonly string[];
      readonly exact?: boolean;
      readonly showRevealFocus?: boolean;
    }
  | { readonly kind: "new-file-button" }
  | { readonly kind: "tab-stop" }
) & {
  readonly lease?: FileTreeFocusLease;
  readonly onSettled?: (focusedPath: string | null) => void;
};

export interface FileTreeFocusMemory {
  readonly workspaceKey: string;
  readonly path: string;
}

interface UseFileTreeFocusOptions {
  readonly visibleRows: readonly VisibleFileTreeRow[];
  readonly indexByPath: ReadonlyMap<string, number>;
  readonly workspaceKey: string;
  readonly activeFilePath: string | null;
  readonly editingActive: boolean;
  readonly editingPath?: string;
  readonly memory: RefObject<FileTreeFocusMemory | null>;
  readonly removalFocus: RefObject<FileTreeFocusLease | null>;
}

export function ensureFileTreeElementVisible(container: HTMLElement, element: HTMLElement): void {
  const containerRect = container.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  if (containerRect.height <= 0 || elementRect.height <= 0) return;

  const topLimit = containerRect.top + FILE_TREE_TOP_MARGIN_PX;
  const bottomLimit = Math.max(topLimit, containerRect.bottom - FILE_TREE_BOTTOM_OCCLUSION_PX);
  if (elementRect.top < topLimit) {
    container.scrollTop -= topLimit - elementRect.top;
  } else if (elementRect.bottom > bottomLimit) {
    container.scrollTop += elementRect.bottom - bottomLimit;
  }
}

export function useFileTreeFocus({
  visibleRows,
  indexByPath,
  workspaceKey,
  activeFilePath,
  editingActive,
  editingPath,
  memory,
  removalFocus,
}: UseFileTreeFocusOptions) {
  const [focusNonce, setFocusNonce] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const newFileButtonRef = useRef<HTMLButtonElement>(null);
  const rowElements = useRef(new Map<string, HTMLElement>());
  const tabStop = useRef<string | null>(null);
  const committedEditingPath = useRef<string | undefined>(undefined);
  const previousRows = useRef<readonly VisibleFileTreeRow[]>([]);
  const previousWorkspace = useRef(workspaceKey);
  const request = useRef<(FileTreeFocusRequest & { lease: FileTreeFocusLease }) | null>(null);
  const rowOwner = useRef<FileTreeFocusLease | null>(null);
  const frame = useRef<number | null>(null);
  const committedWorkspace = useRef(workspaceKey);
  const revealedFocus = useRef<{ path: string; clear: () => void } | null>(null);

  const showRevealFocus = useCallback((path: string) => {
    const element = rowElements.current.get(path);
    if (!element || element !== document.activeElement) return;
    revealedFocus.current?.clear();
    const clear = () => {
      element.removeAttribute("data-file-tree-reveal-focus");
      element.removeEventListener("blur", clear);
      element.removeEventListener("pointerdown", clear);
      revealedFocus.current = null;
    };
    // Explicit location gets a visible handoff even when initiated with the mouse.
    element.setAttribute("data-file-tree-reveal-focus", "");
    element.addEventListener("blur", clear);
    element.addEventListener("pointerdown", clear);
    revealedFocus.current = { path, clear };
  }, []);

  const updateTabStop = useCallback((path: string | null) => {
    const before = tabStop.current;
    if (before && before !== path) {
      const old = rowElements.current.get(before);
      if (old?.tabIndex === 0) old.tabIndex = -1;
    }
    tabStop.current = path;
    const next = path ? rowElements.current.get(path) : undefined;
    if (next) {
      const desired = path === committedEditingPath.current ? -1 : 0;
      if (next.tabIndex !== desired) next.tabIndex = desired;
    }
  }, []);

  const registerRow = useCallback((path: string, element: HTMLElement | null) => {
    if (element) rowElements.current.set(path, element);
    else rowElements.current.delete(path);
  }, []);

  const revealRow = useCallback((element: HTMLElement) => {
    const container = containerRef.current;
    // The focused treeitem also contains descendants. Its rectangle is not the row.
    const row = element.firstElementChild;
    if (container && row instanceof HTMLElement && row.hasAttribute("data-file-tree-node")) {
      ensureFileTreeElementVisible(container, row);
    }
  }, []);

  const registerFocus = useCallback(
    (path: string) => {
      const element = rowElements.current.get(path);
      if (!element) return;
      memory.current = { workspaceKey: committedWorkspace.current, path };
      updateTabStop(path);

      rowOwner.current?.release();
      const lease = captureSidebarFocusOwner(element);
      rowOwner.current = lease;
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = window.requestAnimationFrame(() => {
        frame.current = null;
        if (lease.ownsFocus() && element === document.activeElement) revealRow(element);
      });
    },
    [memory, revealRow, updateTabStop],
  );

  const moveFocusTo = useCallback(
    (path: string): boolean => {
      const element = rowElements.current.get(path);
      if (!element) return false;
      element.focus({ preventScroll: true });
      if (element !== document.activeElement) return false;
      revealRow(element);
      return true;
    },
    [revealRow],
  );

  const requestFocus = useCallback((next: FileTreeFocusRequest) => {
    const lease = next.lease ?? captureSidebarFocusOwner();
    const previous = request.current;
    request.current = { ...next, lease };
    previous?.lease.release();
    previous?.onSettled?.(null);
    setFocusNonce((nonce) => nonce + 1);
  }, []);

  const restoreMenuRowFocus = useCallback(
    (sourcePath: string | null) => {
      const style = desktopPathStyle();
      const paths: string[] = [];
      for (const [path, element] of rowElements.current) {
        if (element.isConnected && !element.closest("[inert]")) paths.push(path);
      }
      const findPath = createFileTreeFocusLookup(paths, style);
      const remembered = tabStop.current;
      const root = containerRef.current?.dataset.fileTreeRoot;
      const target =
        findFileTreeAncestor(findPath, sourcePath, style) ??
        (remembered ? findPath(remembered) : undefined) ??
        (root ? findPath(root) : undefined);
      // A focus handler may synchronously take over. The selected row gets one attempt.
      if (target) moveFocusTo(target);
    },
    [moveFocusTo],
  );

  useLayoutEffect(() => {
    committedWorkspace.current = workspaceKey;
    committedEditingPath.current = editingPath;
    const oldRows = previousRows.current;
    previousRows.current = visibleRows;
    const sameWorkspace = previousWorkspace.current === workspaceKey;
    previousWorkspace.current = workspaceKey;
    const revealed = revealedFocus.current;
    if (revealed && (!sameWorkspace || !indexByPath.has(revealed.path))) {
      revealed.clear();
    }
    const remembered = memory.current?.workspaceKey === workspaceKey ? memory.current.path : null;
    const focusedRow = rowElements.current.get(remembered ?? "");
    const treeOwnsFocus =
      rowOwner.current?.ownsFocus() === true || focusedRow === document.activeElement;
    const currentRequest = request.current;
    request.current = null;

    let completedPath: string | null = null;
    if (sameWorkspace && currentRequest?.lease.ownsFocus()) {
      if (currentRequest.kind === "new-file-button") {
        const button = newFileButtonRef.current;
        if (button) {
          button.focus({ preventScroll: true });
          if (containerRef.current && button === document.activeElement) {
            ensureFileTreeElementVisible(containerRef.current, button);
          }
        }
      } else if (!editingActive) {
        const requested =
          currentRequest.kind === "tab-stop"
            ? remembered && indexByPath.has(remembered)
              ? remembered
              : null
            : currentRequest.candidates.find((path) => indexByPath.has(path));
        const candidate =
          requested ??
          (currentRequest.kind === "rows" && currentRequest.exact
            ? null
            : resolveFileTreeFocusFallback({
                rows: visibleRows,
                previousRows: oldRows,
                lostPath: remembered,
                activeFilePath,
                preferredPaths:
                  currentRequest.kind === "rows" ? currentRequest.candidates : undefined,
              }));
        if (candidate && moveFocusTo(candidate)) {
          completedPath = candidate;
          if (currentRequest.kind === "rows" && currentRequest.showRevealFocus)
            showRevealFocus(candidate);
        }
      }
    }

    const next =
      completedPath ??
      (remembered && indexByPath.has(remembered)
        ? remembered
        : resolveFileTreeFocusFallback({
            rows: visibleRows,
            previousRows: oldRows,
            lostPath: remembered,
            activeFilePath,
          }));
    updateTabStop(next);

    if (
      !currentRequest &&
      !editingActive &&
      next &&
      treeOwnsFocus &&
      !removalFocus.current?.ownsFocus() &&
      (visibleRows !== oldRows || !sameWorkspace)
    ) {
      moveFocusTo(next);
    }

    currentRequest?.lease.release();
    currentRequest?.onSettled?.(completedPath);
  }, [
    activeFilePath,
    editingActive,
    editingPath,
    focusNonce,
    indexByPath,
    memory,
    moveFocusTo,
    removalFocus,
    showRevealFocus,
    updateTabStop,
    visibleRows,
    workspaceKey,
  ]);

  useLayoutEffect(
    () => () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      rowOwner.current?.release();
      revealedFocus.current?.clear();
      request.current?.lease.release();
      request.current?.onSettled?.(null);
    },
    [],
  );

  return {
    containerRef,
    newFileButtonRef,
    registerRow,
    registerFocus,
    moveFocusTo,
    restoreMenuRowFocus,
    requestFocus,
  };
}
