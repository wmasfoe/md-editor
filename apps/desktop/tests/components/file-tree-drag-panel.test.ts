// @vitest-environment jsdom
/**
 * @file file-tree-drag-panel.test.ts
 * @description
 * C3：拖拽交互本身——4px 阈值、合法目标高亮、非法目标禁止、`Esc` 取消、悬停展开；
 * 以及「指针捕获挂在拖拽源行上」与「只在拖拽结束后吃掉一次 click」。
 *
 * 直接驱动 `useFileTreeDrag`（面板只用它把指针事件接到树上），因此测试不需要
 * 拉起整个文件树面板与编辑器上下文，仍然覆盖真实指针事件路径。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import {
  useFileTreeDrag,
  type FileTreeDragController,
} from "../../src/components/FileTreePanel/useFileTreeDrag";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: {
    kind: "directory",
    name: "docs",
    path: "/docs",
    children: [
      { kind: "markdown", name: "readme.md", path: "/docs/readme.md" },
      {
        kind: "directory",
        name: "notes",
        path: "/docs/notes",
        children: [
          { kind: "markdown", name: "a.md", path: "/docs/notes/a.md" },
          { kind: "directory", name: "sub", path: "/docs/notes/sub", children: [] },
        ],
      },
    ],
  },
};

interface HarnessProps {
  readonly onMove: (node: MarkdownFileTreeNode, parentPath: string) => void;
  readonly onExpandFolder: (path: string) => void;
  readonly controller: { current: FileTreeDragController | null };
}

function flatten(node: MarkdownFileTreeNode): MarkdownFileTreeNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

function DragHarness({ onMove, onExpandFolder, controller }: HarnessProps) {
  const drag = useFileTreeDrag({ folder, onMove, onExpandFolder });
  controller.current = drag;

  return createElement(
    "div",
    {
      "data-file-tree-root": folder.rootPath,
      onPointerDown: drag.beginDrag,
      onPointerMove: drag.moveDrag,
      onPointerUp: drag.endDrag,
      onPointerCancel: drag.cancelDrag,
    },
    flatten(folder.tree).map((node) =>
      createElement(
        "div",
        {
          key: node.path,
          "data-file-tree-node": node.path,
          "data-drag-state":
            drag.dragState?.path === node.path
              ? drag.dragState.active
                ? "dragging"
                : "pending"
              : undefined,
          "data-drop-target":
            drag.dragState?.dropTargetPath === node.path
              ? drag.dragState.rejection
                ? "invalid"
                : "active"
              : undefined,
        },
        node.name,
      ),
    ),
  );
}

let container: HTMLDivElement;
let root: Root;
let onMove: ReturnType<typeof vi.fn>;
let onExpandFolder: ReturnType<typeof vi.fn>;
const controller: { current: FileTreeDragController | null } = { current: null };

function row(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-node="${path}"]`);
  if (!element) throw new Error(`missing row: ${path}`);
  return element;
}

function pointer(target: HTMLElement, type: string, x = 0, y = 0): void {
  act(() => {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }),
    );
  });
}

function pressEscape(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  onMove = vi.fn();
  onExpandFolder = vi.fn();
  controller.current = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      createElement(DragHarness, { onMove, onExpandFolder, controller }) as React.ReactElement,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("file tree drag interaction", () => {
  it("never drags the workspace root row", () => {
    pointer(row("/docs"), "pointerdown", 10, 10);
    pointer(row("/docs/notes"), "pointermove", 30, 30);

    expect(controller.current?.dragState).toBeNull();
  });

  it("keeps a sub-threshold press as a click instead of a drag", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 12, 12);

    expect(controller.current?.dragState).toBeNull();
    expect(row("/docs/notes/a.md").getAttribute("data-drag-state")).toBeNull();

    pointer(row("/docs/notes/sub"), "pointerup", 12, 12);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("highlights a legal folder target and moves the item there on release", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);

    expect(controller.current?.dragState).toMatchObject({
      path: "/docs/notes/a.md",
      active: true,
      dropTargetPath: "/docs/notes/sub",
      dropParentPath: "/docs/notes/sub",
      rejection: null,
    });
    expect(row("/docs/notes/a.md").getAttribute("data-drag-state")).toBe("dragging");
    expect(row("/docs/notes/sub").getAttribute("data-drop-target")).toBe("active");

    pointer(row("/docs/notes/sub"), "pointerup", 30, 30);

    expect(onMove).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/docs/notes/a.md" }),
      "/docs/notes/sub",
    );
    expect(controller.current?.dragState).toBeNull();
  });

  it("refuses illegal targets and shows the inline reason", () => {
    pointer(row("/docs/notes"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);

    expect(controller.current?.dragState).toMatchObject({
      active: true,
      rejection: "subtree",
      dropParentPath: null,
    });
    expect(row("/docs/notes/sub").getAttribute("data-drop-target")).toBe("invalid");

    pointer(row("/docs/notes/sub"), "pointerup", 30, 30);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("cancels the drag with Escape", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);
    expect(controller.current?.dragState?.active).toBe(true);

    pressEscape();
    expect(controller.current?.dragState).toBeNull();

    pointer(row("/docs/notes/sub"), "pointerup", 30, 30);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("expands a hovered folder after 500ms", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);

    act(() => vi.advanceTimersByTime(499));
    expect(onExpandFolder).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(onExpandFolder).toHaveBeenCalledWith("/docs/notes/sub");
  });

  it("suppresses only the click that immediately follows a completed drag", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);
    pointer(row("/docs/notes/sub"), "pointerup", 30, 30);

    expect(controller.current?.consumeDragClick()).toBe(true);
    expect(controller.current?.consumeDragClick()).toBe(false);
  });

  it("stops suppressing clicks once the drag is old", () => {
    pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    pointer(row("/docs/notes/sub"), "pointermove", 30, 30);
    pointer(row("/docs/notes/sub"), "pointerup", 30, 30);

    act(() => vi.advanceTimersByTime(250));
    expect(controller.current?.consumeDragClick()).toBe(false);
  });

  it("captures the pointer on the dragged row, not on the tree container", () => {
    // 回归：捕获容器会把之后的 pointerup 与兼容事件（含 `click`）重定向到容器，
    // 行按钮永远拿不到 click——文件夹无法折叠、文件无法打开。
    const proto = Element.prototype as Element & {
      setPointerCapture?: (pointerId: number) => void;
    };
    const originalCapture = proto.setPointerCapture;
    const captured: Element[] = [];
    proto.setPointerCapture = function capture(this: Element) {
      captured.push(this);
    };

    try {
      pointer(row("/docs/notes/a.md"), "pointerdown", 10, 10);
    } finally {
      if (originalCapture) proto.setPointerCapture = originalCapture;
      else delete proto.setPointerCapture;
    }

    expect(captured).toEqual([row("/docs/notes/a.md")]);
  });
});
