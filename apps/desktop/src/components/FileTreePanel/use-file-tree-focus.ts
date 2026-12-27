/**
 * @file useFileTreeFocus.ts
 * @description
 * 文件树 roving tabindex 与焦点交接：单一 Tab 停靠点、焦点独立于打开文件、
 * 折叠/刷新/删除/重命名后的可见性回退与滚动定位。
 *
 * 结构变化（树节点刷新、折叠、删除、重命名）后由布局副作用统一对账：
 * 1. 聚焦行失效时回退到最近可见父行（或显式候选/下一行/当前文件/根行）；
 * 2. 只有焦点确实还在树内（或刚因行卸载掉回 body）时才把 DOM 焦点抢回来；
 * 3. 所有聚焦都滚入视口并避开底部 52px 渐隐层与工具按钮。
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  resolveFileTreeFocusFallback,
  resolveInitialFileTreeTabPath,
  type VisibleFileTreeRow,
} from "./file-tree-keyboard";

/** 底部 52px 渐隐层 + 悬浮工具按钮占据的不可用视口高度（DESIGN.md §5.3）。 */
export const FILE_TREE_BOTTOM_OCCLUSION_PX = 52;
/** 聚焦行顶部保留的呼吸间距。 */
export const FILE_TREE_TOP_MARGIN_PX = 4;

export type FileTreeFocusRequest =
  | {
      readonly kind: "rows";
      readonly candidates: readonly string[];
      readonly focusDom?: boolean;
    }
  | { readonly kind: "new-file-button" };

export interface UseFileTreeFocusOptions {
  readonly visibleRows: readonly VisibleFileTreeRow[];
  readonly activeFilePath: string | null;
  /** 重命名/新建输入框挂载期间不抢 DOM 焦点（输入框自己接管）。 */
  readonly editingActive: boolean;
}

export interface FileTreeFocusController {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly newFileButtonRef: RefObject<HTMLButtonElement | null>;
  readonly tabbablePath: string | null;
  readonly registerRow: (path: string, element: HTMLElement | null) => void;
  readonly registerFocus: (path: string) => void;
  readonly moveFocusTo: (path: string) => void;
  readonly requestFocus: (request: FileTreeFocusRequest) => void;
  readonly handleContainerFocus: (event: React.FocusEvent<HTMLElement>) => void;
  readonly handleContainerBlur: (event: React.FocusEvent<HTMLElement>) => void;
}

/**
 * 让元素在滚动容器内完整可见，并避开底部固定渐隐/工具层。
 * jsdom 无布局尺寸时安全 no-op（真实浏览器由 Playwright 验证）。
 */
export function ensureFileTreeElementVisible(container: HTMLElement, element: HTMLElement): void {
  const containerRect = container.getBoundingClientRect();
  const elementRect = element.getBoundingClientRect();
  if (containerRect.height <= 0 || elementRect.height <= 0) {
    return;
  }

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
  activeFilePath,
  editingActive,
}: UseFileTreeFocusOptions): FileTreeFocusController {
  const [focusedPath, setFocusedPathState] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const focusedPathRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const newFileButtonRef = useRef<HTMLButtonElement | null>(null);
  const rowElementsRef = useRef(new Map<string, HTMLElement>());
  const previousRowsRef = useRef<readonly VisibleFileTreeRow[]>([]);
  const focusRequestRef = useRef<FileTreeFocusRequest | null>(null);
  const treeFocusStaleRef = useRef(false);
  const focusVisibilityFrameRef = useRef<number | null>(null);
  const blurCheckFrameRef = useRef<number | null>(null);
  const editingActiveRef = useRef(editingActive);
  editingActiveRef.current = editingActive;

  const setFocusedPath = useCallback((path: string | null) => {
    focusedPathRef.current = path;
    setFocusedPathState(path);
  }, []);

  const treeRootElement = useCallback((): HTMLElement | null => {
    return containerRef.current?.querySelector<HTMLElement>('[role="tree"]') ?? null;
  }, []);

  const activeElementInTree = useCallback((): boolean => {
    const tree = treeRootElement();
    const active = document.activeElement;
    return Boolean(tree && active instanceof Node && tree.contains(active));
  }, [treeRootElement]);

  const isTreeFocusOwner = useCallback((): boolean => {
    if (activeElementInTree()) {
      return true;
    }
    const active = document.activeElement;
    return treeFocusStaleRef.current && (active === null || active === document.body);
  }, [activeElementInTree]);

  const ensureElementVisible = useCallback((element: HTMLElement) => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    ensureFileTreeElementVisible(container, element);
  }, []);

  const registerRow = useCallback((path: string, element: HTMLElement | null) => {
    if (element) {
      rowElementsRef.current.set(path, element);
      return;
    }
    rowElementsRef.current.delete(path);
  }, []);

  const moveFocusTo = useCallback(
    (path: string) => {
      setFocusedPath(path);
      const element = rowElementsRef.current.get(path);
      if (!element) {
        return;
      }
      element.focus({ preventScroll: true });
      ensureElementVisible(element);
    },
    [ensureElementVisible, setFocusedPath],
  );

  const scheduleFocusedVisibilityCheck = useCallback(
    (path: string) => {
      if (focusVisibilityFrameRef.current !== null) {
        window.cancelAnimationFrame(focusVisibilityFrameRef.current);
      }
      focusVisibilityFrameRef.current = window.requestAnimationFrame(() => {
        focusVisibilityFrameRef.current = null;
        if (!activeElementInTree()) {
          return;
        }
        const element = rowElementsRef.current.get(path);
        if (element) {
          ensureElementVisible(element);
        }
      });
    },
    [activeElementInTree, ensureElementVisible],
  );

  const registerFocus = useCallback(
    (path: string) => {
      treeFocusStaleRef.current = true;
      if (focusedPathRef.current !== path) {
        focusedPathRef.current = path;
        setFocusedPathState(path);
      }
      // 浏览器默认 Tab 聚焦只保证“进入滚动视口”，可能落在底部渐隐层下；
      // 聚焦后补一次可见性校正，保证聚焦行完整露出。
      scheduleFocusedVisibilityCheck(path);
    },
    [scheduleFocusedVisibilityCheck],
  );

  const requestFocus = useCallback((request: FileTreeFocusRequest) => {
    focusRequestRef.current = request;
    setFocusNonce((nonce) => nonce + 1);
  }, []);

  const handleContainerFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const target = event.target;
      const tree = treeRootElement();
      if (tree && target instanceof Node && tree.contains(target)) {
        treeFocusStaleRef.current = true;
      }
    },
    [treeRootElement],
  );

  const handleContainerBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const related = event.relatedTarget;
      if (related) {
        const tree = treeRootElement();
        treeFocusStaleRef.current = Boolean(
          tree && related instanceof Node && tree.contains(related),
        );
        return;
      }
      // 点击空白或聚焦行被卸载时 relatedTarget 为空：等本帧布局/副作用
      // 完成（可能触发焦点恢复）后再决定是否清除“树曾持焦”标记。
      if (blurCheckFrameRef.current !== null) {
        window.cancelAnimationFrame(blurCheckFrameRef.current);
      }
      blurCheckFrameRef.current = window.requestAnimationFrame(() => {
        blurCheckFrameRef.current = null;
        if (!activeElementInTree()) {
          treeFocusStaleRef.current = false;
        }
      });
    },
    [activeElementInTree, treeRootElement],
  );

  const tabbablePath = useMemo(() => {
    if (focusedPath && visibleRows.some((row) => row.path === focusedPath)) {
      return focusedPath;
    }
    return resolveInitialFileTreeTabPath(visibleRows, activeFilePath);
  }, [activeFilePath, focusedPath, visibleRows]);

  // 结构变化后的统一对账：消费显式焦点请求、回退失效焦点、保持刷新时的可见性。
  useLayoutEffect(() => {
    const rows = visibleRows;
    const visible = new Set(rows.map((row) => row.path));
    const request = focusRequestRef.current;
    focusRequestRef.current = null;
    const previousRows = previousRowsRef.current;
    previousRowsRef.current = rows;
    const previousFocused = focusedPathRef.current;
    const skipDomFocus = editingActiveRef.current;

    if (request?.kind === "new-file-button") {
      treeFocusStaleRef.current = false;
      const button = newFileButtonRef.current;
      if (button) {
        button.focus({ preventScroll: true });
        ensureElementVisible(button);
      }
      return;
    }

    let nextFocused = previousFocused;
    let shouldFocusDom = false;

    if (request?.kind === "rows") {
      const preferred = request.candidates.find((path) => visible.has(path));
      if (preferred) {
        nextFocused = preferred;
        shouldFocusDom = request.focusDom !== false;
      } else if (previousFocused && visible.has(previousFocused)) {
        shouldFocusDom = request.focusDom !== false;
      } else {
        nextFocused = resolveFileTreeFocusFallback({
          rows,
          previousRows,
          lostPath: previousFocused,
          activeFilePath,
          preferredPaths: request.candidates,
        });
        shouldFocusDom = request.focusDom !== false;
      }
    } else if (previousFocused && !visible.has(previousFocused)) {
      const treeOwnedFocus = isTreeFocusOwner();
      nextFocused = resolveFileTreeFocusFallback({
        rows,
        previousRows,
        lostPath: previousFocused,
        activeFilePath,
      });
      shouldFocusDom = treeOwnedFocus;
    } else if (!skipDomFocus && rows !== previousRows && isTreeFocusOwner()) {
      // 刷新/折叠兄弟分支后原聚焦行仍存在：保持可见，不改变roving游标。
      shouldFocusDom = true;
    }

    if (nextFocused !== previousFocused) {
      focusedPathRef.current = nextFocused;
      setFocusedPathState(nextFocused);
    }

    if (nextFocused && shouldFocusDom && !skipDomFocus) {
      const element = rowElementsRef.current.get(nextFocused);
      if (element) {
        treeFocusStaleRef.current = true;
        element.focus({ preventScroll: true });
        ensureElementVisible(element);
      }
    }
  }, [
    activeFilePath,
    editingActive,
    ensureElementVisible,
    focusNonce,
    isTreeFocusOwner,
    visibleRows,
  ]);

  useLayoutEffect(() => {
    return () => {
      if (focusVisibilityFrameRef.current !== null) {
        window.cancelAnimationFrame(focusVisibilityFrameRef.current);
      }
      if (blurCheckFrameRef.current !== null) {
        window.cancelAnimationFrame(blurCheckFrameRef.current);
      }
    };
  }, []);

  return {
    containerRef,
    newFileButtonRef,
    tabbablePath,
    registerRow,
    registerFocus,
    moveFocusTo,
    requestFocus,
    handleContainerFocus,
    handleContainerBlur,
  };
}
