/**
 * @file useFileTreeDrag.ts
 * @module apps/desktop/components/FileTreePanel/useFileTreeDrag
 * @description
 * 文件树指针拖拽控制器：4px 阈值进入拖拽态、指针捕获、悬停 500ms 自动展开、
 * 非法目标内联拒绝、`Esc` 取消，松手时把「拖到哪个目录」交给调用方。
 *
 * 不用 HTML5 DnD：WKWebView 与 Tauri 窗口的 `dragstart` / `dragover` 行为差异大，
 * 指针事件在桌面端表现一致，也更容易测试。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import {
  DRAG_HOVER_EXPAND_MS,
  DRAG_START_THRESHOLD_PX,
  resolveFileTreeDrop,
  type FileTreeDropRejection,
} from "./file-tree-drag";

/** 行节点与树容器上的命中标记，e2e 也用它们定位拖拽状态。 */
const ROW_ATTRIBUTE = "data-file-tree-node";
const ROOT_ATTRIBUTE = "data-file-tree-root";

/** 拖拽结束后这段时间内的 click 视为拖拽尾巴，不再当作点击。 */
const SUPPRESS_CLICK_MS = 250;

export interface FileTreeDragState {
  readonly path: string;
  readonly name: string;
  /** 已越过 4px 阈值：`false` 时只是按下了指针，还没有真正的拖拽。 */
  readonly active: boolean;
  /** 当前指针位置对应的合法目标父目录；`null` 表示这里不能放。 */
  readonly dropParentPath: string | null;
  /** 要高亮的行路径；`null` 表示根/空白区。 */
  readonly dropTargetPath: string | null;
  readonly rejection: FileTreeDropRejection | null;
}

export interface FileTreeDragController {
  readonly dragState: FileTreeDragState | null;
  readonly beginDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly moveDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly endDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly cancelDrag: () => void;
  /** 拖拽结束后浏览器仍会补发一次 click：消费一次「不要再当成点击」的标记。 */
  readonly consumeDragClick: () => boolean;
}

export interface UseFileTreeDragOptions {
  readonly folder: MarkdownFolder | null;
  /** 悬停超时后展开目标文件夹（对已展开的目录是幂等操作）。 */
  readonly onExpandFolder: (path: string) => void;
  readonly onMove: (node: MarkdownFileTreeNode, parentPath: string) => void;
}

interface PendingDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly node: MarkdownFileTreeNode;
  /**
   * 指针捕获挂在**被拖的那一行**上，而不是树容器。
   *
   * 捕获容器会把后续 pointerup 与兼容事件（包括 `click`）都重定向到容器：
   * 行按钮拿不到 `click`，于是文件夹无法折叠/展开、文件无法打开——
   * 一次普通点击也会被当成拖拽尾巴。捕获行本身既能继续驱动容器的 `pointermove`/
   * `pointerup`（事件从行冒泡到容器），又保留了正常点击的语义。
   */
  readonly captureElement: Element | null;
}

interface DropHit {
  readonly node: MarkdownFileTreeNode | null;
  readonly insideTree: boolean;
}

export function useFileTreeDrag({
  folder,
  onExpandFolder,
  onMove,
}: UseFileTreeDragOptions): FileTreeDragController {
  const [dragState, setDragState] = useState<FileTreeDragState | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const stateRef = useRef<FileTreeDragState | null>(null);
  const hoverRef = useRef<{ readonly path: string; readonly timer: number } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const nodesByPath = useMemo(() => indexTreeNodes(folder?.tree), [folder]);

  const clearHover = useCallback(() => {
    if (hoverRef.current) {
      window.clearTimeout(hoverRef.current.timer);
      hoverRef.current = null;
    }
  }, []);

  const updateState = useCallback((next: FileTreeDragState | null) => {
    stateRef.current = next;
    setDragState(next);
  }, []);

  const resetDrag = useCallback(() => {
    clearHover();
    const pending = pendingRef.current;
    if (pending) releasePointer(pending.captureElement, pending.pointerId);
    pendingRef.current = null;
    updateState(null);
  }, [clearHover, updateState]);

  useEffect(() => clearHover, [clearHover]);

  // Esc 取消：只在拖拽期间挂监听，避免抢占编辑器快捷键。
  useEffect(() => {
    if (!dragState) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      resetDrag();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dragState, resetDrag]);

  const resolveAtPointer = useCallback(
    (event: ReactPointerEvent<HTMLElement>, dragged: MarkdownFileTreeNode) => {
      const hit = hitTestDropTarget(event, nodesByPath);
      if (!folder || !hit.insideTree) {
        return { hit, resolution: null } as const;
      }
      return {
        hit,
        resolution: resolveFileTreeDrop({ folder, dragged, target: hit.node }),
      } as const;
    },
    [folder, nodesByPath],
  );

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !folder) return;

      const element = eventTargetElement(event);
      const node = rowNodeAt(element, nodesByPath);
      // 工作区根不可移动：拖它没有意义，也不该挡住根行的折叠点击。
      if (!node || node.path === folder.rootPath) return;

      const captureElement = element?.closest(`[${ROW_ATTRIBUTE}]`) ?? null;
      pendingRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        node,
        captureElement,
      };
      capturePointer(captureElement, event.pointerId);
    },
    [folder, nodesByPath],
  );

  const moveDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const pending = pendingRef.current;
      if (!pending || event.pointerId !== pending.pointerId) return;

      if (!stateRef.current?.active) {
        const distance = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
        if (distance < DRAG_START_THRESHOLD_PX) return;

        // 越过阈值才进入拖拽态。抑制窗口在**松手时**才开（见 `endDrag`）：
        // 从阈值开始计时的话，一次慢拖结束时窗口已经过期，拖拽尾巴会重新变成点击。
        updateState({
          path: pending.node.path,
          name: pending.node.name,
          active: true,
          dropParentPath: null,
          dropTargetPath: null,
          rejection: null,
        });
      }

      const state = stateRef.current;
      if (!state?.active) return;

      const { hit, resolution } = resolveAtPointer(event, pending.node);
      const rejection = resolution?.kind === "reject" ? resolution.reason : null;
      const next: FileTreeDragState = {
        ...state,
        dropParentPath: resolution?.kind === "drop" ? resolution.parentPath : null,
        dropTargetPath: hit.insideTree ? (hit.node?.path ?? null) : null,
        rejection,
      };
      // 指针在同一目标上移动时不重渲染：拖拽态只在目标真正变化时更新。
      if (
        next.dropParentPath !== state.dropParentPath ||
        next.dropTargetPath !== state.dropTargetPath ||
        next.rejection !== state.rejection
      ) {
        updateState(next);
      }

      scheduleHoverExpand(hit.node, hoverRef, onExpandFolder, clearHover);
    },
    [clearHover, onExpandFolder, resolveAtPointer, updateState],
  );

  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const pending = pendingRef.current;
      if (!pending) return;

      const wasDragging = stateRef.current?.active ?? false;

      if (wasDragging) {
        const { resolution } = resolveAtPointer(event, pending.node);
        if (resolution?.kind === "drop") {
          onMove(pending.node, resolution.parentPath);
        }
        // 拖拽结束后浏览器仍会补发一次 click：从现在开始计时，消费一次「不要当成点击」的标记。
        // 普通点击（从未越过阈值）永远不会落到这个窗口里，文件夹折叠与打开文档不受影响。
        suppressClickUntilRef.current = Date.now() + SUPPRESS_CLICK_MS;
      }

      // 释放捕获与清空状态都在 `resetDrag` 里：两条退出路径（松手 / Esc）语义一致。
      resetDrag();
    },
    [onMove, resetDrag, resolveAtPointer],
  );

  const cancelDrag = useCallback(() => {
    if (!pendingRef.current) return;
    resetDrag();
  }, [resetDrag]);

  const consumeDragClick = useCallback(() => {
    if (Date.now() >= suppressClickUntilRef.current) return false;
    suppressClickUntilRef.current = 0;
    return true;
  }, []);

  return { dragState, beginDrag, moveDrag, endDrag, cancelDrag, consumeDragClick };
}

/** 悬停文件夹 500ms 自动展开：目标切换时重置计时，离开目录即取消。 */
function scheduleHoverExpand(
  node: MarkdownFileTreeNode | null,
  hoverRef: { current: { readonly path: string; readonly timer: number } | null },
  onExpandFolder: (path: string) => void,
  clearHover: () => void,
): void {
  const path = node?.kind === "directory" ? node.path : null;
  if (hoverRef.current?.path === path) return;

  clearHover();
  if (!path) return;

  const timer = window.setTimeout(() => {
    hoverRef.current = null;
    onExpandFolder(path);
  }, DRAG_HOVER_EXPAND_MS);
  hoverRef.current = { path, timer };
}

function hitTestDropTarget(
  event: ReactPointerEvent<HTMLElement>,
  nodes: ReadonlyMap<string, MarkdownFileTreeNode>,
): DropHit {
  const element = elementFromPoint(event.clientX, event.clientY) ?? eventTargetElement(event);
  if (!element) return { node: null, insideTree: false };

  const node = rowNodeAt(element, nodes);
  if (node) return { node, insideTree: true };

  return { node: null, insideTree: Boolean(element.closest(`[${ROOT_ATTRIBUTE}]`)) };
}

function elementFromPoint(x: number, y: number): Element | null {
  // 指针捕获把后续事件都发给容器，命中目标只能问布局；
  // 无布局环境（jsdom）返回 null，由事件目标兜底，测试仍驱动同一套逻辑。
  return typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
}

function eventTargetElement(event: ReactPointerEvent<HTMLElement>): Element | null {
  const target = event.target;
  return target instanceof Element ? target : null;
}

function rowNodeAt(
  element: Element | null,
  nodes: ReadonlyMap<string, MarkdownFileTreeNode>,
): MarkdownFileTreeNode | null {
  const row = element?.closest(`[${ROW_ATTRIBUTE}]`);
  const path = row?.getAttribute(ROW_ATTRIBUTE);
  return path ? (nodes.get(path) ?? null) : null;
}

function indexTreeNodes(
  root: MarkdownFileTreeNode | undefined,
): ReadonlyMap<string, MarkdownFileTreeNode> {
  const nodes = new Map<string, MarkdownFileTreeNode>();
  const visit = (node: MarkdownFileTreeNode) => {
    nodes.set(node.path, node);
    for (const child of node.children ?? []) visit(child);
  };
  if (root) visit(root);
  return nodes;
}

function capturePointer(element: Element | null, pointerId: number): void {
  try {
    (element as HTMLElement | null)?.setPointerCapture?.(pointerId);
  } catch {
    // jsdom 等环境不实现指针捕获：拖拽仍靠冒泡的指针事件工作。
  }
}

function releasePointer(element: Element | null, pointerId: number): void {
  try {
    (element as HTMLElement | null)?.releasePointerCapture?.(pointerId);
  } catch {
    // 没有捕获实现时无需释放。
  }
}
