/**
 * @file file-tree-drag.test.ts
 * @description
 * C3 的纯逻辑部分：拖拽阈值、悬停展开时长、放置目标解析与拒绝原因。
 *
 * 指针命中与 UI 状态由 `file-tree-drag-panel.test.ts` 覆盖。
 */
import { describe, expect, it } from "vitest";
import type { MarkdownFileTreeNode, MarkdownFolder } from "@md-editor/file-system";
import {
  DRAG_HOVER_EXPAND_MS,
  DRAG_START_THRESHOLD_PX,
  resolveFileTreeDrop,
} from "../../src/components/FileTreePanel/file-tree-drag";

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
          {
            kind: "directory",
            name: "sub",
            path: "/docs/notes/sub",
            children: [],
          },
        ],
      },
      {
        kind: "directory",
        name: "archive",
        path: "/docs/archive",
        children: [{ kind: "markdown", name: "a.md", path: "/docs/archive/a.md" }],
      },
    ],
  },
};

function nodeAt(path: string): MarkdownFileTreeNode {
  const visit = (node: MarkdownFileTreeNode): MarkdownFileTreeNode | null => {
    if (node.path === path) return node;
    for (const child of node.children ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };

  const found = visit(folder.tree);
  if (!found) throw new Error(`missing fixture node: ${path}`);
  return found;
}

describe("file tree drag constants", () => {
  it("uses a 4px drag threshold and a 500ms hover expand delay", () => {
    expect(DRAG_START_THRESHOLD_PX).toBe(4);
    expect(DRAG_HOVER_EXPAND_MS).toBe(500);
  });
});

describe("resolveFileTreeDrop", () => {
  it("moves a file into a folder row", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes/a.md"),
        target: nodeAt("/docs/notes/sub"),
      }),
    ).toEqual({ kind: "drop", parentPath: "/docs/notes/sub" });
  });

  it("treats the root/blank area as a drop into the workspace root", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes/a.md"),
        target: null,
      }),
    ).toEqual({ kind: "drop", parentPath: "/docs" });
  });

  it("rejects dropping onto itself", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes"),
        target: nodeAt("/docs/notes"),
      }),
    ).toEqual({ kind: "reject", reason: "self" });
  });

  it("rejects dropping a folder into its own subtree", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes"),
        target: nodeAt("/docs/notes/sub"),
      }),
    ).toEqual({ kind: "reject", reason: "subtree" });
  });

  it("rejects file rows as drop targets", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes/a.md"),
        target: nodeAt("/docs/readme.md"),
      }),
    ).toEqual({ kind: "reject", reason: "not-folder" });
  });

  it("rejects dropping back into the current folder", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes/a.md"),
        target: nodeAt("/docs/notes"),
      }),
    ).toEqual({ kind: "reject", reason: "same-folder" });
  });

  it("rejects a name that already exists in the target folder", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: nodeAt("/docs/notes/a.md"),
        target: nodeAt("/docs/archive"),
      }),
    ).toEqual({ kind: "reject", reason: "name-conflict" });
  });

  it("rejects a name that already exists at the workspace root", () => {
    expect(
      resolveFileTreeDrop({
        folder,
        dragged: { kind: "markdown", name: "readme.md", path: "/docs/notes/readme.md" },
        target: null,
      }),
    ).toEqual({ kind: "reject", reason: "name-conflict" });
  });
});
