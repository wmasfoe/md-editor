import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

const native = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  generation: vi.fn<() => Promise<number>>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  isTauri: native.isTauri,
  invoke: native.invoke,
}));
vi.mock(import("@tauri-apps/api/webviewWindow"), async (original) => ({
  ...(await original()),
  getCurrentWebviewWindow: () => ({ listen: native.listen }),
}));
vi.mock("../src/desktop/editor-window-generation", () => ({
  getEditorWindowGeneration: native.generation,
}));

beforeEach(() => {
  vi.resetAllMocks();
  native.isTauri.mockReturnValue(false);
});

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

  it("retains the new owner across a late cancel and rejects old targeted events", async () => {
    const first = { rootPath: "/workspace/notes", workspaceSession: 7, watchId: "first" };
    const second = { ...first, watchId: "second" };
    native.isTauri.mockReturnValue(true);
    native.invoke.mockResolvedValue(undefined);
    const ready = Promise.withResolvers<number>();
    native.generation.mockReturnValue(ready.promise);
    const unlisten = vi.fn();
    native.listen.mockResolvedValue(unlisten);
    const changed = vi.fn();
    const missing = vi.fn();
    const cleanupChanged = listenToFolderChanged(changed);
    const cleanupMissing = listenToFolderMissing(missing);
    try {
      const firstWatch = watchFolder(first);
      const secondWatch = watchFolder(second);
      const staleStop = unwatchFolder(first);
      expect(native.invoke).not.toHaveBeenCalled();
      ready.resolve(12);
      await Promise.all([firstWatch, secondWatch, staleStop]);

      expect(native.invoke.mock.calls).toEqual([
        ["watch_folder", { owner: first, generation: 12 }],
        ["watch_folder", { owner: second, generation: 12 }],
        ["unwatch_folder", { owner: first, generation: 12 }],
      ]);
      expect(native.listen.mock.calls.map(([event]) => event)).toEqual([
        FOLDER_CHANGED_EVENT,
        FOLDER_MISSING_EVENT,
      ]);
      for (const [, deliver] of native.listen.mock.calls) {
        deliver({ payload: { ...second, generation: 11 } });
        deliver({ payload: { ...first, generation: 12 } });
        deliver({ payload: { ...second, generation: 12, workspaceSession: 6 } });
      }
      expect(changed).not.toHaveBeenCalled();
      expect(missing).not.toHaveBeenCalled();
      for (const [, deliver] of native.listen.mock.calls) {
        deliver({ payload: { ...second, generation: 12 } });
      }
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith(second);
      expect(missing).toHaveBeenCalledTimes(1);
      expect(missing).toHaveBeenCalledWith(second);
    } finally {
      cleanupChanged?.();
      cleanupMissing?.();
      await unwatchFolder(second);
    }
    expect(unlisten).toHaveBeenCalledTimes(2);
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
