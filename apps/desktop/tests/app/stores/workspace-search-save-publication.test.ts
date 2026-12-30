// @vitest-environment jsdom
import type { MarkdownFolder, RuntimeFileService } from "@md-editor/file-system";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWorkspaceRefreshRequest,
  getWorkspaceSearchSavePublication,
  useFileTreeStore,
} from "../../../src/app/stores/file-tree-store";

const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: {
    kind: "directory",
    name: "docs",
    path: "/docs",
    children: [{ kind: "markdown", name: "open.md", path: "/docs/open.md" }],
  },
};

beforeEach(() => {
  useFileTreeStore.setState({ folder, workspaceSession: 1 });
});

describe("workspace search save publication window", () => {
  it("exposes the save proof only to synchronous folder subscribers and clears it afterwards", async () => {
    const refreshed: MarkdownFolder = {
      ...folder,
      tree: {
        ...folder.tree,
        children: [
          ...(folder.tree.children ?? []),
          { kind: "markdown", name: "saved.md", path: "/docs/saved.md" },
        ],
      },
    };
    const savedDocument = { checkpointId: "checkpoint-1", path: "/docs/saved.md" };
    let syncProof: ReturnType<typeof getWorkspaceSearchSavePublication> | undefined;
    let syncRequest: number | undefined;
    let microtaskProof: ReturnType<typeof getWorkspaceSearchSavePublication> | undefined;
    let microtaskRan = false;
    let sawRefresh = false;
    const unsubscribe = useFileTreeStore.subscribe((state) => {
      if (state.folder !== refreshed || sawRefresh) return;
      sawRefresh = true;
      syncProof = getWorkspaceSearchSavePublication(refreshed);
      syncRequest = getWorkspaceRefreshRequest();
      queueMicrotask(() => {
        microtaskRan = true;
        microtaskProof = getWorkspaceSearchSavePublication(refreshed);
      });
    });
    const service = {
      refreshFolder: vi.fn(async () => refreshed),
    } as unknown as RuntimeFileService;
    try {
      await useFileTreeStore
        .getState()
        .refreshOpenedFolder(service, () => true, undefined, savedDocument);
      await Promise.resolve();
      expect(syncProof).toEqual({
        previousTree: folder,
        path: "/docs/saved.md",
        checkpointId: "checkpoint-1",
        refreshRequest: syncRequest,
      });
      expect(microtaskRan).toBe(true);
      expect(microtaskProof).toBeUndefined();
      expect(getWorkspaceSearchSavePublication(refreshed)).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it("does not expose a save proof for ordinary or failed refreshes", async () => {
    const refreshed: MarkdownFolder = { ...folder };
    let seen: ReturnType<typeof getWorkspaceSearchSavePublication> | undefined;
    const unsubscribe = useFileTreeStore.subscribe((state) => {
      if (state.folder === refreshed) seen = getWorkspaceSearchSavePublication(refreshed);
    });
    const service = {
      refreshFolder: vi.fn(async () => refreshed),
    } as unknown as RuntimeFileService;
    try {
      await useFileTreeStore.getState().refreshOpenedFolder(service);
      expect(seen).toBeUndefined();
      expect(getWorkspaceSearchSavePublication(refreshed)).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });
});
