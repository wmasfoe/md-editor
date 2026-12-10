import { describe, expect, it } from "vitest";
import type { FileTreeMutationResult, MarkdownFolder } from "@md-editor/file-system";
import {
  findFirstMarkdownPath,
  resolveOpenAssetMutation,
  resolveOpenDocumentMutation,
} from "../src/app/files/file-tree-mutations";

/** 变更结果的 `folder` 与重定位逻辑无关：单测只需要一个合法形状的占位值。 */
const folder: MarkdownFolder = {
  rootPath: "/workspace",
  rootName: "workspace",
  tree: { name: "workspace", path: "/workspace", kind: "directory", children: [] },
};

function mutation(affectedPath: string | null): FileTreeMutationResult {
  return { folder, affectedPath };
}

describe("findFirstMarkdownPath", () => {
  it("returns the first Markdown file in breadth-first tree order", () => {
    expect(
      findFirstMarkdownPath({
        name: "docs",
        path: "/docs",
        kind: "directory",
        children: [
          { name: "cover.png", path: "/docs/cover.png", kind: "asset" },
          {
            name: "guide",
            path: "/docs/guide",
            kind: "directory",
            children: [{ name: "intro.mdx", path: "/docs/guide/intro.mdx", kind: "markdown" }],
          },
          { name: "readme.md", path: "/docs/readme.md", kind: "markdown" },
        ],
      }),
    ).toBe("/docs/readme.md");
  });

  it("continues level by level when the current folder level has no Markdown file", () => {
    expect(
      findFirstMarkdownPath({
        name: "docs",
        path: "/docs",
        kind: "directory",
        children: [
          {
            name: "a",
            path: "/docs/a",
            kind: "directory",
            children: [
              {
                name: "deep",
                path: "/docs/a/deep",
                kind: "directory",
                children: [{ name: "deep.md", path: "/docs/a/deep/deep.md", kind: "markdown" }],
              },
            ],
          },
          {
            name: "b",
            path: "/docs/b",
            kind: "directory",
            children: [{ name: "intro.mdx", path: "/docs/b/intro.mdx", kind: "markdown" }],
          },
        ],
      }),
    ).toBe("/docs/b/intro.mdx");
  });

  it("returns null for a folder without Markdown documents", () => {
    expect(
      findFirstMarkdownPath({
        name: "assets",
        path: "/assets",
        kind: "directory",
        children: [{ name: "cover.png", path: "/assets/cover.png", kind: "asset" }],
      }),
    ).toBeNull();
  });
});

describe("resolveOpenAssetMutation", () => {
  const previewing = { name: "img.png", path: "/workspace/assets/img.png" };

  it("renaming the previewed image moves the preview and renames the title", () => {
    expect(
      resolveOpenAssetMutation(
        previewing,
        mutation("/workspace/assets/cover.png"),
        "/workspace/assets/img.png",
      ),
    ).toEqual({ kind: "move", asset: { path: "/workspace/assets/cover.png", name: "cover.png" } });
  });

  it("renaming the containing folder relocates the preview and keeps its file name", () => {
    expect(
      resolveOpenAssetMutation(previewing, mutation("/workspace/media"), "/workspace/assets"),
    ).toEqual({ kind: "move", asset: { path: "/workspace/media/img.png", name: "img.png" } });
  });

  it("moving the previewed image relocates the preview to the new folder", () => {
    expect(
      resolveOpenAssetMutation(
        previewing,
        mutation("/workspace/docs/img.png"),
        "/workspace/assets/img.png",
      ),
    ).toEqual({ kind: "move", asset: { path: "/workspace/docs/img.png", name: "img.png" } });
  });

  it("deleting the previewed image closes the preview", () => {
    expect(
      resolveOpenAssetMutation(previewing, mutation(null), "/workspace/assets/img.png"),
    ).toEqual({ kind: "close" });
  });

  it("deleting the containing folder closes the preview", () => {
    expect(resolveOpenAssetMutation(previewing, mutation(null), "/workspace/assets")).toEqual({
      kind: "close",
    });
  });

  it("leaves the preview untouched when the mutation misses its path", () => {
    // 同一目录下另一个文件改名/被删：预览与本次变更无关。
    expect(
      resolveOpenAssetMutation(
        previewing,
        mutation("/workspace/assets/other-new.png"),
        "/workspace/assets/other.png",
      ),
    ).toEqual({ kind: "none" });
    expect(
      resolveOpenAssetMutation(previewing, mutation(null), "/workspace/assets/other.png"),
    ).toEqual({ kind: "none" });
  });

  it("requires a real path segment boundary, not a shared prefix", () => {
    // `/workspace/assets2` 与 `/workspace/assets` 共享前缀但不是子路径：
    // 裸 `startsWith` 会误命中，把预览搬到不存在的路径。
    expect(
      resolveOpenAssetMutation(
        { name: "img.png", path: "/workspace/assets2/img.png" },
        mutation("/workspace/media"),
        "/workspace/assets",
      ),
    ).toEqual({ kind: "none" });
  });

  it("does nothing without a previous path (create has no source to relocate from)", () => {
    expect(resolveOpenAssetMutation(previewing, mutation("/workspace/assets/new.png"))).toEqual({
      kind: "none",
    });
  });

  it("does nothing when no asset is being previewed", () => {
    expect(
      resolveOpenAssetMutation(
        null,
        mutation("/workspace/assets/cover.png"),
        "/workspace/assets/img.png",
      ),
    ).toEqual({ kind: "none" });
  });
});

// 文档与资源预览共用同一条重定位规则（`relocatePathAfterMutation`）：
// 这里锁住重构后的文档行为，防止以后只改一侧。
describe("resolveOpenDocumentMutation", () => {
  it("relocates the open document when its folder is renamed", () => {
    expect(
      resolveOpenDocumentMutation(
        "/workspace/notes/a.md",
        mutation("/workspace/docs"),
        "/workspace/notes",
      ),
    ).toEqual({ kind: "move", filePath: "/workspace/docs/a.md" });
  });

  it("closes the open document when it is deleted", () => {
    expect(
      resolveOpenDocumentMutation("/workspace/notes/a.md", mutation(null), "/workspace/notes/a.md"),
    ).toEqual({ kind: "close" });
  });

  it("leaves the open document untouched when the mutation misses its path", () => {
    expect(
      resolveOpenDocumentMutation("/workspace/notes/a.md", mutation(null), "/workspace/notes/b.md"),
    ).toEqual({ kind: "none" });
  });

  it("requires a real path segment boundary, not a shared prefix", () => {
    expect(
      resolveOpenDocumentMutation(
        "/workspace/notes2/a.md",
        mutation("/workspace/archive"),
        "/workspace/notes",
      ),
    ).toEqual({ kind: "none" });
  });
});
