import { describe, expect, it, vi } from "vitest";
import { createFileService, type FileServiceAdapter } from "../src";

describe("FileService", () => {
  it("creates a clean unsaved document", () => {
    const service = createFileService(fakeAdapter());

    expect(service.newDocument("# Draft")).toEqual({
      markdown: "# Draft",
      filePath: null,
    });
  });

  it("opens Markdown through the adapter", async () => {
    const service = createFileService(
      fakeAdapter({
        openResult: { filePath: "/Users/me/post.md", markdown: "# Post" },
      }),
    );

    await expect(service.openDocument()).resolves.toEqual({
      filePath: "/Users/me/post.md",
      markdown: "# Post",
    });
  });

  it("opens a Markdown folder tree through the adapter", async () => {
    const service = createFileService(
      fakeAdapter({
        folderResult: {
          rootPath: "/Users/me/docs",
          rootName: "docs",
          tree: {
            name: "docs",
            path: "/Users/me/docs",
            kind: "directory",
            children: [
              { name: "index.md", path: "/Users/me/docs/index.md", kind: "markdown" },
              { name: "image.png", path: "/Users/me/docs/assets/image.png", kind: "asset" },
              {
                name: "guide",
                path: "/Users/me/docs/guide",
                kind: "directory",
                children: [
                  { name: "intro.mdx", path: "/Users/me/docs/guide/intro.mdx", kind: "markdown" },
                ],
              },
            ],
          },
        },
      }),
    );

    await expect(service.openFolder()).resolves.toMatchObject({
      rootName: "docs",
      tree: {
        children: [
          { name: "index.md", kind: "markdown" },
          { name: "image.png", kind: "asset" },
          {
            name: "guide",
            kind: "directory",
            children: [{ name: "intro.mdx", kind: "markdown" }],
          },
        ],
      },
    });
  });

  it("opens a Markdown document by path through the adapter", async () => {
    const service = createFileService(
      fakeAdapter({
        readResult: { filePath: "/Users/me/docs/index.md", markdown: "# Index" },
      }),
    );

    await expect(service.openDocumentAtPath("/Users/me/docs/index.md")).resolves.toEqual({
      filePath: "/Users/me/docs/index.md",
      markdown: "# Index",
    });
  });

  it("normalizes opened Markdown to canonical LF", async () => {
    const adapter = fakeAdapter({
      openResult: { filePath: "/Users/me/open.md", markdown: "open\r\nline\r" },
      readResult: { filePath: "/Users/me/read.md", markdown: "read\r\nline\r" },
    });
    const service = createFileService(adapter);

    await expect(service.openDocument()).resolves.toMatchObject({ markdown: "open\nline\n" });
    await expect(service.openDocumentAtPath("/Users/me/read.md")).resolves.toMatchObject({
      markdown: "read\nline\n",
    });
  });

  it("creates file tree items through the adapter", async () => {
    const adapter = fakeAdapter();
    const service = createFileService(adapter);

    await service.createTreeItem({
      rootPath: "/Users/me/docs",
      parentPath: "/Users/me/docs",
      name: "draft.md",
      kind: "markdown",
    });

    expect(adapter.createMarkdownTreeItem).toHaveBeenCalledWith({
      rootPath: "/Users/me/docs",
      parentPath: "/Users/me/docs",
      name: "draft.md",
      kind: "markdown",
    });
  });

  it("renames and deletes file tree items through the adapter", async () => {
    const adapter = fakeAdapter();
    const service = createFileService(adapter);

    await service.renameTreeItem({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/draft.md",
      name: "post.md",
    });
    await service.deleteTreeItem({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/post.md",
    });

    expect(adapter.renameMarkdownTreeItem).toHaveBeenCalledWith({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/draft.md",
      name: "post.md",
    });
    expect(adapter.deleteMarkdownTreeItem).toHaveBeenCalledWith({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/post.md",
    });
  });

  it("moves a file tree item through the adapter without renaming it", async () => {
    const adapter = fakeAdapter();
    const service = createFileService(adapter);

    await service.moveTreeItem({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/draft.md",
      parentPath: "/Users/me/docs/archive",
    });

    expect(adapter.moveMarkdownTreeItem).toHaveBeenCalledWith({
      rootPath: "/Users/me/docs",
      path: "/Users/me/docs/draft.md",
      parentPath: "/Users/me/docs/archive",
    });
  });

  it("rejects a move when the host has no move capability", async () => {
    const { moveMarkdownTreeItem: _move, ...adapter } = fakeAdapter();
    const service = createFileService(adapter);

    await expect(
      service.moveTreeItem({
        rootPath: "/Users/me/docs",
        path: "/Users/me/docs/draft.md",
        parentPath: "/Users/me/docs/archive",
      }),
    ).rejects.toThrow("This host cannot move files in the file tree.");
  });
});

function fakeAdapter(
  options: {
    readonly openResult?: Awaited<ReturnType<FileServiceAdapter["openMarkdownFile"]>>;
    readonly folderResult?: Awaited<ReturnType<FileServiceAdapter["openMarkdownFolder"]>>;
    readonly readResult?: Awaited<ReturnType<FileServiceAdapter["readMarkdownFile"]>>;
  } = {},
): FileServiceAdapter {
  const fallbackFolder = options.folderResult ?? {
    rootPath: "/Users/me/docs",
    rootName: "docs",
    tree: {
      name: "docs",
      path: "/Users/me/docs",
      kind: "directory" as const,
      children: [],
    },
  };

  return {
    openMarkdownFile: vi.fn(async () => options.openResult ?? null),
    openMarkdownFolder: vi.fn(async () => options.folderResult ?? null),
    readMarkdownFile: vi.fn(async () => options.readResult ?? { filePath: "", markdown: "" }),
    refreshMarkdownFolder: vi.fn(async () => fallbackFolder),
    createMarkdownTreeItem: vi.fn(async () => ({ folder: fallbackFolder, affectedPath: null })),
    renameMarkdownTreeItem: vi.fn(async () => ({ folder: fallbackFolder, affectedPath: null })),
    moveMarkdownTreeItem: vi.fn(async () => ({ folder: fallbackFolder, affectedPath: null })),
    deleteMarkdownTreeItem: vi.fn(async () => ({ folder: fallbackFolder, affectedPath: null })),
  };
}
