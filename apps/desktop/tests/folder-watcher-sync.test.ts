import { beforeAll, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../src/app/main-window-workspace";
import { useFileTreeStore } from "../src/app/stores/file-tree-store";
import {
  listenToFolderChanged,
  listenToFolderMissing,
  FOLDER_CHANGED_EVENT,
  FOLDER_MISSING_EVENT,
  watchFolder,
  unwatchFolder,
} from "../src/desktop/folder-watcher-events";
import type { RuntimeFileService, MarkdownFolder } from "@md-editor/file-system";

beforeAll(attachMainWindowWorkspaceSession);

describe("folder watcher and tree sync", () => {
  it("gracefully handles watchFolder and unwatchFolder in non-Tauri environment", async () => {
    const owner = { rootPath: "/test/path", workspaceSession: 1, watchId: "first" };
    await expect(watchFolder(owner)).resolves.toBeUndefined();
    await expect(unwatchFolder(owner)).resolves.toBeUndefined();
  });

  it("returns undefined for folder listeners outside Tauri", () => {
    const cleanup = listenToFolderChanged(() => {});
    expect(cleanup).toBeUndefined();
    expect(listenToFolderMissing(() => {})).toBeUndefined();
    expect(FOLDER_CHANGED_EVENT).toBe("md-editor-folder-changed");
    // Rust 侧先判根目录是否还在，前端据这个事件走「工作区消失」分支。
    expect(FOLDER_MISSING_EVENT).toBe("md-editor-folder-missing");
  });

  it("clears the opened folder when the watched root disappears", () => {
    useFileTreeStore.setState({ folder: fixtureFolder() });

    useFileTreeStore.getState().clearFolder();

    expect(useFileTreeStore.getState().folder).toBeNull();
  });

  it("refreshes opened folder even without active document", async () => {
    const mockFolder: MarkdownFolder = fixtureFolder();

    const refreshedFolder: MarkdownFolder = {
      ...mockFolder,
      tree: {
        ...mockFolder.tree,
        children: [
          { name: "intro.md", path: "/workspace/notes/intro.md", kind: "markdown" },
          { name: "imgs", path: "/workspace/notes/imgs", kind: "directory", children: [] },
        ],
      },
    };

    useFileTreeStore.setState({ folder: mockFolder });

    const fileService: Partial<RuntimeFileService> = {
      refreshFolder: vi.fn(async (_rootPath) => refreshedFolder),
    };

    await useFileTreeStore.getState().refreshOpenedFolder(fileService as RuntimeFileService);

    expect(fileService.refreshFolder).toHaveBeenCalledWith("/workspace/notes");
    expect(useFileTreeStore.getState().folder?.tree.children?.length).toBe(2);
  });
});

function fixtureFolder(): MarkdownFolder {
  return {
    rootName: "notes",
    rootPath: "/workspace/notes",
    tree: {
      name: "notes",
      path: "/workspace/notes",
      kind: "directory",
      children: [{ name: "intro.md", path: "/workspace/notes/intro.md", kind: "markdown" }],
    },
  };
}
