// @vitest-environment jsdom
/**
 * @file file-tree-node-drag-state.test.ts
 * @description
 * C3：`FileTreeNodeView` 把拖拽态渲染成可断言的 `data-drag-state` / `data-drop-target`，
 * 并在合法/非法放置目标上给出不同的视觉反馈。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { FileTreeNodeView } from "../../src/components/FileTreePanel/FileTreeNodeView";
import type { FileTreeDragState } from "../../src/components/FileTreePanel/useFileTreeDrag";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tree: MarkdownFileTreeNode = {
  kind: "directory",
  name: "docs",
  path: "/docs",
  children: [
    {
      kind: "directory",
      name: "notes",
      path: "/docs/notes",
      children: [{ kind: "markdown", name: "a.md", path: "/docs/notes/a.md" }],
    },
    { kind: "directory", name: "archive", path: "/docs/archive", children: [] },
  ],
};

let container: HTMLDivElement;
let root: Root;

function dragState(overrides: Partial<FileTreeDragState>): FileTreeDragState {
  return {
    path: "/docs/notes",
    name: "notes",
    active: true,
    dropParentPath: null,
    dropTargetPath: null,
    rejection: null,
    ...overrides,
  };
}

function render(drag: FileTreeDragState | null): void {
  act(() =>
    root.render(
      createElement(FileTreeNodeView, {
        node: tree,
        activeFilePath: null,
        collapsedPaths: new Set<string>(),
        editing: null,
        dragState: drag,
        tabbablePath: null,
        onToggleCollapsed: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenAsset: vi.fn(),
        onOpenContextMenu: vi.fn(),
        onCommitEdit: vi.fn(),
        onCancelEdit: vi.fn(),
        registerRow: vi.fn(),
        onRowFocus: vi.fn(),
        onRowKeyDown: vi.fn(),
      }),
    ),
  );
}

function row(path: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-file-tree-node="${path}"]`);
  if (!element) throw new Error(`missing row: ${path}`);
  return element;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("file tree node drag state", () => {
  it("marks every row with its path so drag hit-testing and e2e can find it", () => {
    render(null);

    expect(row("/docs")).toBeTruthy();
    expect(row("/docs/notes")).toBeTruthy();
    expect(row("/docs/notes/a.md")).toBeTruthy();
    expect(row("/docs/notes").getAttribute("data-drag-state")).toBeNull();
  });

  it("marks the dragged row as dragging", () => {
    render(dragState({}));

    expect(row("/docs/notes").getAttribute("data-drag-state")).toBe("dragging");
    expect(row("/docs/archive").getAttribute("data-drag-state")).toBeNull();
  });

  it("marks a legal drop target as active", () => {
    render(dragState({ dropParentPath: "/docs/archive", dropTargetPath: "/docs/archive" }));

    expect(row("/docs/archive").getAttribute("data-drop-target")).toBe("active");
  });

  it("marks an illegal drop target as invalid", () => {
    render(
      dragState({
        dropParentPath: null,
        dropTargetPath: "/docs/notes/a.md",
        rejection: "not-folder",
      }),
    );

    expect(row("/docs/notes/a.md").getAttribute("data-drop-target")).toBe("invalid");
  });
});
