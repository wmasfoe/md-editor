/**
 * @file file-tree-move.test.ts
 * @description
 * C4 / C6 + S1d：拖拽移动在 store 层的行为——失败只报错不动树，
 * 成功时打开文档的路径与保存基线一起跟随到新位置，并在 `set({folder})` 之前取好链接修复的基线。
 */
import type {
  FileTreeMutationResult,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import {
  adoptOpenedDocument,
  expectedVersionFor,
} from "../../../src/app/controller/document-disk-sync";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import { useToastStore } from "../../../src/app/stores/toast-store";

// 链接修复调度必须能在不接索引的前提下断言：移动/改名只负责把 mapping 和基线交出去。
const linkUpdate = vi.hoisted(() => ({
  captureScanGeneration: vi.fn(() => 0),
  scheduleLinkUpdateAfterPathChange: vi.fn(),
}));

vi.mock("../../../src/app/stores/link-update-store", () => ({
  captureScanGeneration: linkUpdate.captureScanGeneration,
  publishLinkWorkspaceSession: vi.fn(),
  scheduleLinkUpdateAfterPathChange: linkUpdate.scheduleLinkUpdateAfterPathChange,
}));

const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: {
    kind: "directory",
    name: "docs",
    path: "/docs",
    children: [
      { kind: "markdown", name: "open.md", path: "/docs/open.md" },
      {
        kind: "directory",
        name: "notes",
        path: "/docs/notes",
        children: [{ kind: "markdown", name: "a.md", path: "/docs/notes/a.md" }],
      },
      { kind: "directory", name: "archive", path: "/docs/archive", children: [] },
    ],
  },
};

const movedFolder: MarkdownFolder = {
  ...folder,
  tree: {
    ...folder.tree,
    children: [
      { kind: "directory", name: "notes", path: "/docs/notes", children: [] },
      {
        kind: "directory",
        name: "archive",
        path: "/docs/archive",
        children: [{ kind: "markdown", name: "open.md", path: "/docs/archive/open.md" }],
      },
    ],
  },
};

function fileServiceWithMove(
  move: (input: { path: string; parentPath: string }) => Promise<FileTreeMutationResult>,
): RuntimeFileService {
  return { moveTreeItem: move } as unknown as RuntimeFileService;
}

function fileServiceWithRename(
  rename: (input: { path: string; name: string }) => Promise<FileTreeMutationResult>,
): RuntimeFileService {
  return { renameTreeItem: rename } as unknown as RuntimeFileService;
}

function treeNode(path: string) {
  const visit = (node: MarkdownFolder["tree"]): MarkdownFolder["tree"] | null => {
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

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(() => {
  linkUpdate.captureScanGeneration.mockReset();
  linkUpdate.captureScanGeneration.mockReturnValue(0);
  linkUpdate.scheduleLinkUpdateAfterPathChange.mockReset();
  useFileTreeStore.setState({ folder });
  useToastStore.getState().showToast(null);
  runtime.document.replaceDocument(
    { markdown: "draft\n", savedMarkdown: "saved\n", filePath: "/docs/open.md" },
    { kind: "command", commandId: "test.reset" },
  );
  adoptOpenedDocument({ filePath: "/docs/open.md", markdown: "saved\n", version: "version-1" });
});

describe("file tree move", () => {
  it("moves the open document and makes its path and disk baseline follow", async () => {
    const move = vi.fn(async () => ({
      folder: movedFolder,
      affectedPath: "/docs/archive/open.md",
    }));

    await useFileTreeStore
      .getState()
      .moveTreeItem(fileServiceWithMove(move), treeNode("/docs/open.md"), "/docs/archive");

    expect(move).toHaveBeenCalledWith({
      rootPath: "/docs",
      path: "/docs/open.md",
      parentPath: "/docs/archive",
    });
    expect(useFileTreeStore.getState().folder).toEqual(movedFolder);
    // 缓冲区不动，只换路径与基线：移动不是重新打开文档。
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/docs/archive/open.md",
      markdown: "draft\n",
    });
    expect(expectedVersionFor("/docs/archive/open.md")).toBe("version-1");
    expect(expectedVersionFor("/docs/open.md")).toBeUndefined();
  });

  it("keeps the open document inside a moved folder on its relative path", async () => {
    runtime.document.replaceDocument(
      { markdown: "draft\n", savedMarkdown: "saved\n", filePath: "/docs/notes/a.md" },
      { kind: "command", commandId: "test.reset" },
    );

    const move = vi.fn(async () => ({
      folder: movedFolder,
      affectedPath: "/docs/archive/notes",
    }));

    await useFileTreeStore
      .getState()
      .moveTreeItem(fileServiceWithMove(move), treeNode("/docs/notes"), "/docs/archive");

    expect(runtime.document.getSnapshot().filePath).toBe("/docs/archive/notes/a.md");
  });

  it("reports a rejected move through the file action error channel and keeps the tree", async () => {
    const move = vi.fn(async () => {
      throw new Error("/docs/archive/open.md already exists.");
    });

    await useFileTreeStore
      .getState()
      .moveTreeItem(fileServiceWithMove(move), treeNode("/docs/open.md"), "/docs/archive");

    expect(useToastStore.getState().toast?.message).toBe("/docs/archive/open.md already exists.");
    expect(useFileTreeStore.getState().folder).toEqual(folder);
    expect(runtime.document.getSnapshot().filePath).toBe("/docs/open.md");
  });
});

describe("file tree link update scheduling", () => {
  it("S1d 移动成功后只调度一次，基线取自 set({folder}) 之前", async () => {
    // 用「当前 folder 是否还是初始对象」标记取样时机：`set({folder})` 之后对象已经换了。
    linkUpdate.captureScanGeneration.mockImplementation(() =>
      useFileTreeStore.getState().folder === folder ? 41 : 42,
    );
    const move = vi.fn(async () => ({
      folder: movedFolder,
      affectedPath: "/docs/archive/open.md",
    }));

    await useFileTreeStore
      .getState()
      .moveTreeItem(fileServiceWithMove(move), treeNode("/docs/open.md"), "/docs/archive");

    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledTimes(1);
    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
      baselineScanGeneration: 41,
      mapping: { kind: "file", from: "/docs/open.md", to: "/docs/archive/open.md" },
      workspaceRoot: "/docs",
    });
  });

  it("重命名成功后只调度一次，文件夹重命名按 folder 映射", async () => {
    linkUpdate.captureScanGeneration.mockReturnValue(7);
    const rename = vi.fn(async () => ({
      folder: movedFolder,
      affectedPath: "/docs/notes2",
    }));

    await useFileTreeStore
      .getState()
      .renameTreeItem(fileServiceWithRename(rename), treeNode("/docs/notes"), "notes2");

    expect(rename).toHaveBeenCalledWith({
      rootPath: "/docs",
      path: "/docs/notes",
      name: "notes2",
    });
    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledTimes(1);
    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).toHaveBeenCalledWith({
      baselineScanGeneration: 7,
      mapping: { kind: "folder", from: "/docs/notes", to: "/docs/notes2" },
      workspaceRoot: "/docs",
    });
  });

  it("移动或重命名失败时不调度", async () => {
    const failingMove = vi.fn(async () => {
      throw new Error("/docs/archive/open.md already exists.");
    });
    const failingRename = vi.fn(async () => {
      throw new Error("/docs/notes2 already exists.");
    });

    await useFileTreeStore
      .getState()
      .moveTreeItem(fileServiceWithMove(failingMove), treeNode("/docs/open.md"), "/docs/archive");
    await useFileTreeStore
      .getState()
      .renameTreeItem(fileServiceWithRename(failingRename), treeNode("/docs/notes"), "notes2");

    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).not.toHaveBeenCalled();
  });

  it("E5 工作区外部变化（刷新树、重新展示、关闭）不调度链接修复", async () => {
    const refresh = vi.fn(async () => movedFolder);

    await useFileTreeStore
      .getState()
      .refreshOpenedFolder({ refreshFolder: refresh } as unknown as RuntimeFileService);
    useFileTreeStore.getState().showOpenedFolder(movedFolder);
    useFileTreeStore.getState().clearFolder();

    // 只有产品内的移动/改名才产生 mapping；树里的文件在外部（Finder）被改名时
    // 没有任何路径映射可用，宁可不动也不猜。
    expect(refresh).toHaveBeenCalled();
    expect(linkUpdate.scheduleLinkUpdateAfterPathChange).not.toHaveBeenCalled();
  });
});
