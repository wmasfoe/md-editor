import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FileTreeMutationResult,
  MarkdownFolder,
  RuntimeFileService,
} from "@md-editor/file-system";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import {
  getFileTreeWorkspace,
  renameResultItem,
  useFileTreeStore,
} from "../../../src/app/stores/file-tree-store";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";
import { folderWatchLifecycle } from "../../../src/app/stores/folder-watch-lifecycle";
import { useToastStore } from "../../../src/app/stores/toast-store";
import { recentFilesStore } from "../../../src/app/controller/recent-files-store";

vi.mock("../../../src/app/stores/link-update-store", () => ({
  captureScanGeneration: () => 0,
  publishLinkWorkspaceSession: vi.fn(),
  scheduleLinkUpdateAfterPathChange: vi.fn(),
}));

const source = { kind: "markdown", name: "old.md", path: "/docs/old.md" } as const;
const conflict = { kind: "markdown", name: "other.md", path: "/docs/other.md" } as const;
const folder: MarkdownFolder = {
  rootPath: "/docs",
  rootName: "docs",
  tree: { kind: "directory", name: "docs", path: "/docs", children: [source, conflict] },
};

const workspaceSession = 7;
const request = { workspaceSession, sourcePath: source.path, newName: "normalized" };
const actual = { kind: "markdown", name: "normalized.md", path: "/docs/normalized.md" } as const;
const renamed: FileTreeMutationResult = {
  folder: { ...folder, tree: { ...folder.tree, children: [actual, conflict] } },
  affectedPath: actual.path,
};

function service(overrides: Partial<RuntimeFileService>): RuntimeFileService {
  return overrides as RuntimeFileService;
}

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(() => {
  vi.restoreAllMocks();
  useFileTreeStore.setState((state) => ({ ...state, folder, workspaceSession }));
  useToastStore.getState().showToast(null);
});

afterEach(() => {
  useConfirmationStore.getState().resolveConfirmation("cancel");
  vi.restoreAllMocks();
});

describe("desktop tree action receipts", () => {
  it("reports the service path even when recent files cannot be updated", async () => {
    vi.spyOn(recentFilesStore, "move").mockRejectedValue(new Error("recent files unavailable"));
    const renameTreeItem = vi.fn(async () => renamed);

    await expect(renameResultItem(service({ renameTreeItem }), request)).resolves.toEqual({
      kind: "applied",
      workspaceSession,
      affectedPath: actual.path,
    });
    expect(renameTreeItem).toHaveBeenCalledTimes(1);
    expect(renameTreeItem).toHaveBeenCalledWith({
      rootPath: folder.rootPath,
      path: source.path,
      name: request.newName,
    });
    expect(useFileTreeStore.getState().folder).toBe(renamed.folder);
    expect(useToastStore.getState().toast).toBeNull();
  });

  it("reports conflict once even when a row already exists at the requested path", async () => {
    const renameTreeItem = vi.fn(async () => {
      throw new Error(`${conflict.path} already exists.`);
    });
    const notices: string[] = [];
    const unsubscribe = useToastStore.subscribe(({ toast }) => {
      if (toast) notices.push(toast.message);
    });
    try {
      const result = await useFileTreeStore
        .getState()
        .renameTreeItem(service({ renameTreeItem }), source, conflict.name);
      const message = "同一文件夹已有 other.md，请换个名称";
      expect(result).toEqual({ kind: "failed", workspaceSession, message });
      expect(notices).toEqual([message]);
      expect(useToastStore.getState().toast?.tone).toBe("error");
      expect(useFileTreeStore.getState().folder).toBe(folder);
      expect(renameTreeItem).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("lets the search view display the localized failure and releases the busy state", async () => {
    // Tauri invoke rejects with a string. The requested stem gains ".md".
    const renameTreeItem = vi
      .fn<() => Promise<FileTreeMutationResult>>()
      .mockRejectedValueOnce(`${conflict.path} already exists.`);
    const files = service({ renameTreeItem });
    await expect(renameResultItem(files, { ...request, newName: "other" })).resolves.toMatchObject({
      kind: "failed",
      workspaceSession,
      message: "同一文件夹已有 other.md，请换个名称",
    });
    expect(useToastStore.getState().toast).toBeNull();
    expect(renameTreeItem).toHaveBeenCalledTimes(1);
    renameTreeItem.mockResolvedValueOnce(renamed);
    await expect(renameResultItem(files, request)).resolves.toMatchObject({ kind: "applied" });
    expect(renameTreeItem).toHaveBeenCalledTimes(2);
  });

  it.each([
    "Permission denied",
    "/elsewhere/other.md already exists.",
    "/docs/unrelated.md already exists.",
    "Failed to rename /docs/old.md to /docs/other.md: target already exists.",
  ])("keeps unrelated failures on the generic rename error path (%s)", async (detail) => {
    const native = vi.fn(async () => {
      throw new Error(detail);
    });
    await expect(
      renameResultItem(service({ renameTreeItem: native }), {
        ...request,
        newName: conflict.name,
      }),
    ).resolves.toEqual({
      kind: "failed",
      workspaceSession,
      message: `重命名失败: ${detail}`,
    });
    expect(useToastStore.getState().toast).toBeNull();
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("rejects stale and unchanged requests before writing", async () => {
    const renameTreeItem = vi.fn(async () => renamed);
    const files = service({ renameTreeItem });
    await expect(renameResultItem(files, { ...request, workspaceSession: 6 })).resolves.toEqual({
      kind: "stale",
      workspaceSession: 6,
    });
    await expect(renameResultItem(files, { ...request, newName: source.name })).resolves.toEqual({
      kind: "unchanged",
      workspaceSession,
    });
    await expect(renameResultItem(files, { ...request, newName: "  old  " })).resolves.toEqual({
      kind: "unchanged",
      workspaceSession,
    });
    expect(renameTreeItem).not.toHaveBeenCalled();
  });

  it.each([
    ["reopening the same root", folder],
    [
      "opening a different root",
      {
        rootPath: "/work",
        rootName: "work",
        tree: { kind: "directory", name: "work", path: "/work", children: [] },
      } satisfies MarkdownFolder,
    ],
  ])("discards an in-flight receipt after %s", async (_change, nextFolder) => {
    let complete!: (result: FileTreeMutationResult) => void;
    const heldReceipt = new Promise<FileTreeMutationResult>((resolve) => {
      complete = resolve;
    });
    const renameTreeItem = vi.fn(() => heldReceipt);
    const files = service({ renameTreeItem });

    const pending = renameResultItem(files, request);
    try {
      await expect(renameResultItem(files, request)).resolves.toEqual({
        kind: "busy",
        workspaceSession,
      });
      // Exclusive writes block showOpenedFolder under #419, so simulate external session invalidation.
      useFileTreeStore.setState({ folder: nextFolder, workspaceSession: workspaceSession + 1 });
      expect(getFileTreeWorkspace()).toEqual({
        rootPath: nextFolder.rootPath,
        workspaceSession: workspaceSession + 1,
      });
      complete(renamed);
      await expect(pending).resolves.toEqual({ kind: "stale", workspaceSession });
      await expect(renameResultItem(files, request)).resolves.toEqual({
        kind: "stale",
        workspaceSession,
      });
      expect(renameTreeItem).toHaveBeenCalledTimes(1);
      expect(useFileTreeStore.getState().folder).toBe(nextFolder);
    } finally {
      complete(renamed);
      await pending.catch(() => undefined);
    }
  });

  it.each([
    {
      change: "reopening the same root",
      nextFolder: folder,
      expectedFollowUp: {
        kind: "applied",
        workspaceSession: workspaceSession + 1,
        affectedPath: actual.path,
      },
      expectedCalls: 2,
    },
    {
      change: "opening a different root",
      nextFolder: {
        rootPath: "/work",
        rootName: "work",
        tree: { kind: "directory", name: "work", path: "/work", children: [] },
      } satisfies MarkdownFolder,
      expectedFollowUp: { kind: "stale", workspaceSession: workspaceSession + 1 },
      expectedCalls: 1,
    },
  ])(
    "blocks showOpenedFolder while an exclusive rename is pending ($change), then advances session 7 -> 8 after settlement",
    async ({ nextFolder, expectedFollowUp, expectedCalls }) => {
      vi.spyOn(folderWatchLifecycle, "setWorkspace").mockImplementation(() => undefined);
      let complete!: (result: FileTreeMutationResult) => void;
      const heldReceipt = new Promise<FileTreeMutationResult>((resolve) => {
        complete = resolve;
      });
      const renameTreeItem = vi.fn(() => heldReceipt);
      const files = service({ renameTreeItem });

      const pending = renameResultItem(files, request);
      try {
        await expect(renameResultItem(files, request)).resolves.toEqual({
          kind: "busy",
          workspaceSession,
        });
        expect(useFileTreeStore.getState().showOpenedFolder(nextFolder)).toBe(false);
        expect(getFileTreeWorkspace()).toEqual({
          rootPath: folder.rootPath,
          workspaceSession,
        });

        complete(renamed);
        await expect(pending).resolves.toEqual({
          kind: "applied",
          workspaceSession,
          affectedPath: actual.path,
        });
      } finally {
        complete(renamed);
        await pending.catch(() => undefined);
      }

      expect(useFileTreeStore.getState().showOpenedFolder(nextFolder)).toBe(true);
      expect(getFileTreeWorkspace()).toEqual({
        rootPath: nextFolder.rootPath,
        workspaceSession: workspaceSession + 1,
      });
      await expect(renameResultItem(files, request)).resolves.toEqual({
        kind: "stale",
        workspaceSession,
      });
      renameTreeItem.mockResolvedValueOnce(renamed);
      await expect(
        renameResultItem(files, { ...request, workspaceSession: workspaceSession + 1 }),
      ).resolves.toEqual(expectedFollowUp);
      expect(renameTreeItem).toHaveBeenCalledTimes(expectedCalls);
    },
  );

  it("passes case-only renames through to the service after suffix resolution", async () => {
    const casePath = "/docs/Old.md";
    const renameTreeItem = vi.fn(async () => ({
      affectedPath: casePath,
      folder: {
        ...folder,
        tree: {
          ...folder.tree,
          children: [{ ...source, name: "Old.md", path: casePath }, conflict],
        },
      },
    }));
    await expect(
      renameResultItem(service({ renameTreeItem }), { ...request, newName: "Old" }),
    ).resolves.toEqual({ kind: "applied", workspaceSession, affectedPath: casePath });
    expect(renameTreeItem).toHaveBeenCalledTimes(1);
    expect(renameTreeItem).toHaveBeenCalledWith({
      rootPath: folder.rootPath,
      path: source.path,
      name: "Old",
    });
  });

  it("checks the original member again after confirmation, before any delete", async () => {
    const files = service({ deleteTreeItem: vi.fn() });
    const pending = useFileTreeStore
      .getState()
      .deleteTreeItem(files, source, getFileTreeWorkspace());
    try {
      useFileTreeStore.setState({ folder: renamed.folder });
      useConfirmationStore.getState().resolveConfirmation("confirm");
      await expect(pending).resolves.toEqual({ kind: "stale", workspaceSession });
      expect(files.deleteTreeItem).not.toHaveBeenCalled();
    } finally {
      useConfirmationStore.getState().resolveConfirmation("cancel");
      await pending.catch(() => undefined);
    }
  });
});
