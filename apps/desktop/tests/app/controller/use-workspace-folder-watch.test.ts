// @vitest-environment jsdom
import type { MarkdownFolder, RuntimeFileService } from "@md-editor/file-system";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import type { FolderWatchOwner } from "../../../src/desktop/folder-watcher-events";
import type { WorkspaceRootPresence } from "../../../src/desktop/workspace-root-presence";
import {
  useWorkspaceFolderWatch,
  type WorkspaceFolderOperations,
} from "../../../src/app/controller/use-workspace-folder-watch";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";
import { createWorkspaceTextSearch } from "../../../src/app/search/workspace-search";
import { createWorkspaceSearchPorts } from "../../../src/app/search/workspace-search-scope";
import type { WorkspaceSearchGroup } from "../../../src/app/search/workspace-search-types";

const native = vi.hoisted(() => ({
  owner: undefined as FolderWatchOwner | undefined,
  onChanged: undefined as ((owner: FolderWatchOwner) => void) | undefined,
  onMissing: undefined as ((owner: FolderWatchOwner) => void) | undefined,
  inspect: vi.fn<() => Promise<WorkspaceRootPresence>>(),
  install: vi.fn(async (_owner: FolderWatchOwner) => {}),
  stop: vi.fn(async (_owner: FolderWatchOwner) => {}),
}));

vi.mock("../../../src/desktop/workspace-root-presence", () => ({
  inspectAuthorizedWorkspaceRoot: native.inspect,
}));
vi.mock("../../../src/desktop/folder-watcher-events", () => ({
  watchFolder: async (owner: FolderWatchOwner) => {
    await native.install(owner);
    native.owner = owner;
  },
  unwatchFolder: native.stop,
  setWorkspaceStyleScope: async () => {},
  listenToFolderChanged: (listener: (owner: FolderWatchOwner) => void) => {
    native.onChanged = listener;
    return () => {
      native.onChanged = undefined;
    };
  },
  listenToFolderMissing: (listener: (owner: FolderWatchOwner) => void) => {
    native.onMissing = listener;
    return () => {
      native.onMissing = undefined;
    };
  },
}));

function folder(rootPath: string, ...members: string[]): MarkdownFolder {
  return {
    rootPath,
    rootName: rootPath,
    tree: {
      kind: "directory",
      name: rootPath,
      path: rootPath,
      children: members.map((name) => ({ kind: "markdown", name, path: join(rootPath, name) })),
    },
  };
}

let root: Root | undefined;
beforeAll(attachMainWindowWorkspaceSession);
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  native.inspect.mockReset().mockResolvedValue("missing");
  native.install.mockClear();
  native.stop.mockClear();
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  if (useFileTreeStore.getState().folder) useFileTreeStore.getState().clearFolder();
  await Promise.resolve();
});

async function mount(
  input: {
    service?: RuntimeFileService;
    initial?: MarkdownFolder;
    busy?: boolean;
    trigger?: boolean;
  } = {},
) {
  const service =
    input.service ??
    ({ refreshFolder: async (path: string) => folder(path) } as RuntimeFileService);
  let busy = input.busy ?? true;
  let release!: () => void;
  const idle = new Promise<void>((resolve) => {
    release = resolve;
  });
  const commitNavigation = vi.fn((commit: () => boolean) => !busy && commit());
  const operations: WorkspaceFolderOperations = { commitNavigation, whenIdle: vi.fn(() => idle) };
  const notify = vi.fn();
  function Probe() {
    useWorkspaceFolderWatch(service, notify, operations);
    return null;
  }
  const remount = async () => {
    root = createRoot(document.createElement("div"));
    await act(async () => root?.render(createElement(Probe)));
  };
  const unmount = async () => {
    await act(async () => root?.unmount());
    root = undefined;
  };
  await remount();
  useFileTreeStore.getState().showOpenedFolder(input.initial ?? folder("/a"));
  await vi.waitFor(() =>
    expect(native.owner?.workspaceSession).toBe(useFileTreeStore.getState().workspaceSession),
  );
  const owner = native.owner!;
  if (input.trigger !== false) {
    native.onMissing?.(owner);
    native.onMissing?.(owner);
  }
  await vi.waitFor(() =>
    expect(operations.whenIdle).toHaveBeenCalledTimes(input.trigger === false ? 0 : 1),
  );
  return {
    notify,
    owner,
    service,
    commitNavigation,
    whenIdle: operations.whenIdle,
    remount,
    unmount,
    unblock() {
      busy = false;
      release();
    },
  };
}

describe("workspace watcher window guard", () => {
  it.each(["install", "read"])(
    "retains recovery until a mounted watcher publishes (%s)",
    async (phase) => {
      const rebuilt = folder("/a", "first.md");
      let finishOldRead!: () => void;
      const refreshFolder = vi.fn(async () => rebuilt);
      if (phase === "read") {
        refreshFolder.mockImplementationOnce(async () => {
          await new Promise<void>((resolve) => {
            finishOldRead = resolve;
          });
          throw new Error("response from disposed subscription");
        });
      }
      const event = await mount({
        trigger: false,
        service: { refreshFolder } as unknown as RuntimeFileService,
      });
      let finishInstall!: () => void;
      if (phase === "install")
        native.install.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishInstall = resolve;
            }),
        );
      native.inspect.mockResolvedValue("present");
      native.onMissing?.(event.owner);
      await vi.waitFor(() =>
        expect(phase === "install" ? finishInstall : finishOldRead).toBeTypeOf("function"),
      );
      await event.unmount();
      if (phase === "install") finishInstall();
      else finishOldRead();
      await vi.waitFor(() => expect(native.owner?.watchId).not.toBe(event.owner.watchId));
      expect(useFileTreeStore.getState().folder).not.toBe(rebuilt);
      expect(refreshFolder).toHaveBeenCalledTimes(phase === "install" ? 0 : 1);

      await event.remount();
      await vi.waitFor(() => expect(useFileTreeStore.getState().folder).toBe(rebuilt));
      expect(refreshFolder).toHaveBeenCalledTimes(phase === "install" ? 1 : 2);
      expect(event.notify).not.toHaveBeenCalled();
      await event.unmount();
      await event.remount();
      expect(refreshFolder).toHaveBeenCalledTimes(phase === "install" ? 1 : 2);
    },
  );

  it("keeps the newer changed result when the earlier recovery read eventually completes", async () => {
    const newest = folder("/a", "latest.md");
    let finishOld!: (value: MarkdownFolder) => void;
    const refreshFolder = vi
      .fn(async () => newest)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      );
    const event = await mount({
      trigger: false,
      service: { refreshFolder } as unknown as RuntimeFileService,
    });
    native.inspect.mockResolvedValue("present");
    native.onMissing?.(event.owner);
    await vi.waitFor(() => expect(finishOld).toBeTypeOf("function"));
    native.onChanged?.(native.owner!);
    await vi.waitFor(() => expect(useFileTreeStore.getState().folder).toBe(newest));
    finishOld(folder("/a", "recovery.md"));
    await Promise.resolve();
    expect(useFileTreeStore.getState().folder).toBe(newest);
    expect(refreshFolder).toHaveBeenCalledTimes(2);
    expect(event.notify).not.toHaveBeenCalled();
  });

  it("keeps listening when a recovery read fails while the root is present", async () => {
    const rebuilt = folder("/a", "rebuilt.md");
    const refreshFolder = vi
      .fn(async () => rebuilt)
      .mockRejectedValueOnce(new Error("temporary read failure"));
    const event = await mount({
      trigger: false,
      service: { refreshFolder } as unknown as RuntimeFileService,
    });
    native.inspect.mockResolvedValue("present");
    native.onMissing?.(event.owner);
    await vi.waitFor(() => expect(event.notify).toHaveBeenCalledTimes(1));
    expect(native.install).toHaveBeenCalledTimes(2);
    expect(refreshFolder).toHaveBeenCalledTimes(1);
    native.onChanged?.(native.owner!);
    await vi.waitFor(() => expect(useFileTreeStore.getState().folder).toBe(rebuilt));
    expect(native.install).toHaveBeenCalledTimes(2);
    expect(refreshFolder).toHaveBeenCalledTimes(2);
  });

  it.each(["reopen", "switch", "new watch pending"])(
    "drops a late recovery response after %s",
    async (mode) => {
      const latest = folder(mode === "switch" ? "/b" : "/a", "latest.md");
      let finish!: (folder: MarkdownFolder) => void;
      let fail!: (error: Error) => void;
      const refreshFolder = vi
        .fn(async () => latest)
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finish = resolve;
              fail = reject;
            }),
        );
      const event = await mount({
        trigger: false,
        service: { refreshFolder } as unknown as RuntimeFileService,
      });
      native.inspect.mockResolvedValue("present");
      native.onMissing?.(event.owner);
      await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
      let finishInstall: (() => void) | undefined;
      if (mode === "new watch pending") {
        native.install.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishInstall = resolve;
            }),
        );
        native.onMissing?.(native.owner!);
      } else {
        useFileTreeStore.getState().showOpenedFolder(latest);
      }
      await vi.waitFor(() => expect(Boolean(finishInstall)).toBe(mode === "new watch pending"));
      if (mode === "switch") fail(new Error("stale recovery failure"));
      else finish(folder("/a", "stale.md"));
      await Promise.resolve();
      expect(
        useFileTreeStore.getState().folder?.tree.children?.map(({ name }) => name),
      ).not.toContain("stale.md");
      expect(event.notify).not.toHaveBeenCalled();
      finishInstall?.();
      await vi.waitFor(() => expect(useFileTreeStore.getState().folder).toBe(latest));
    },
  );

  it.each([false, true])(
    "refreshes a rebuilt root without a later write (busy: %s)",
    async (busy) => {
      const temp = await realpath(await mkdtemp(join(tmpdir(), "ink-watch-recovery-")));
      const directory = join(temp, "notes");
      const oldPath = join(directory, "old.md");
      const newPath = join(directory, "rebuilt.md");
      await mkdir(directory);
      await writeFile(oldPath, "needle before recovery");
      const refreshFolder = vi.fn(async (path: string) =>
        folder(path, ...(await readdir(path)).toSorted()),
      );
      const search = createWorkspaceTextSearch(
        createWorkspaceSearchPorts({
          getFolder: () => useFileTreeStore.getState().folder,
          getWorkspaceSession: () => useFileTreeStore.getState().workspaceSession,
          getDocument: () => ({
            filePath: join(temp, "outside.md"),
            markdown: "",
            documentGeneration: 1,
            contentRevision: 1,
          }),
          expectedVersionFor: () => undefined,
          subscribeToFolder: useFileTreeStore.subscribe,
          subscribeToDocument: () => () => {},
          pathStyle: process.platform === "win32" ? "windows" : "posix",
          read: async (_, path) => {
            const markdown = await readFile(path, "utf8");
            return {
              kind: "read",
              document: { filePath: path, markdown, version: `fixture:${markdown}` },
            };
          },
        }),
      );
      try {
        const { owner, unblock, whenIdle } = await mount({
          busy,
          trigger: false,
          initial: folder(directory, "old.md"),
          service: { refreshFolder } as unknown as RuntimeFileService,
        });
        const first: WorkspaceSearchGroup[] = [];
        const oldQuery = search.start({ query: "needle" }, ({ groups }) => first.push(...groups));
        await oldQuery.done;
        expect(first.map(({ path }) => path)).toEqual([oldPath]);

        let install!: () => void;
        if (busy) native.install.mockRejectedValueOnce(new Error("temporarily unavailable"));
        native.install.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              install = resolve;
            }),
        );
        await rm(directory, { recursive: true });
        if (busy) native.onMissing?.(owner);
        await vi.waitFor(() => expect(whenIdle).toHaveBeenCalledTimes(busy ? 1 : 0));
        await mkdir(directory);
        await writeFile(newPath, "needle after recovery");
        native.inspect.mockResolvedValue("present");
        if (busy) unblock();
        else native.onMissing?.(owner);

        await vi.waitFor(() => expect(install).toBeTypeOf("function"), { timeout: 2500 });
        native.onChanged?.(owner);
        expect(refreshFolder).not.toHaveBeenCalled();
        install();
        await vi.waitFor(() =>
          expect(
            useFileTreeStore.getState().folder?.tree.children?.map(({ path }) => path),
          ).toEqual([newPath]),
        );
        expect(refreshFolder).toHaveBeenCalledTimes(1);
        expect(native.owner?.watchId).not.toBe(owner.watchId);
        expect(useFileTreeStore.getState().workspaceSession).toBe(owner.workspaceSession);

        expect((await search.resolve(oldQuery.generation, first[0])).kind).toBe("stale");
        await expect(
          search.resolveTreeMember({ workspaceSession: owner.workspaceSession, path: oldPath }),
        ).resolves.toMatchObject({ kind: "stale", reason: "missing" });
        await expect(
          search.resolveTreeMember({ workspaceSession: owner.workspaceSession, path: newPath }),
        ).resolves.toMatchObject({ kind: "disk" });
        const hits: WorkspaceSearchGroup[] = [];
        await search.start({ query: "needle" }, ({ groups }) => hits.push(...groups)).done;
        expect(hits.map(({ path }) => path)).toEqual([newPath]);

        await writeFile(join(directory, "later.md"), "a later write");
        native.onChanged?.(native.owner!);
        await vi.waitFor(() =>
          expect(
            useFileTreeStore.getState().folder?.tree.children?.map(({ name }) => name),
          ).toEqual(["later.md", "rebuilt.md"]),
        );
        expect(refreshFolder).toHaveBeenCalledTimes(2);
      } finally {
        search.dispose();
        await rm(temp, { recursive: true, force: true });
      }
    },
  );

  it.each(["missing", "present", "unknown", "switched", "reopened", "refreshed", "disposed"])(
    "defers the real store clear until the operation is idle (%s)",
    async (status) => {
      const event = await mount();
      expect(useFileTreeStore.getState().folder?.rootPath).toBe("/a");
      expect(native.stop).not.toHaveBeenCalled();
      expect(event.notify).not.toHaveBeenCalled();
      expect(native.inspect).toHaveBeenCalledTimes(1);
      if (status === "present" || status === "unknown") native.inspect.mockResolvedValue(status);
      if (status === "switched") useFileTreeStore.getState().showOpenedFolder(folder("/b"));
      if (status === "reopened") useFileTreeStore.getState().showOpenedFolder(folder("/a"));
      if (status === "refreshed")
        await useFileTreeStore.getState().refreshOpenedFolder(event.service);
      if (status === "disposed") {
        await act(async () => root?.unmount());
        root = undefined;
      }

      const cleared = status === "missing";
      event.unblock();
      await vi.waitFor(() =>
        expect(useFileTreeStore.getState().folder?.rootPath).toBe(
          cleared ? undefined : status === "switched" ? "/b" : "/a",
        ),
      );
      const reprobed = status === "missing" || status === "unknown" || status === "present";
      expect(native.inspect).toHaveBeenCalledTimes(reprobed ? 2 : 1);
      expect(event.notify).toHaveBeenCalledTimes(cleared ? 1 : 0);
      const reinstalled = ["present", "switched", "reopened", "refreshed"].includes(status);
      await vi.waitFor(() => expect(native.install).toHaveBeenCalledTimes(reinstalled ? 2 : 1));
      expect(native.owner?.watchId === event.owner.watchId).toBe(!reinstalled);
      await vi.waitFor(() =>
        expect(native.stop.mock.calls).toEqual(cleared ? [[event.owner]] : []),
      );
    },
  );

  it("cannot clear if the guard callback observes a reentrant root change", async () => {
    const event = await mount();
    event.commitNavigation.mockImplementationOnce((commit) => {
      useFileTreeStore.getState().showOpenedFolder(folder("/b"));
      return commit();
    });
    event.unblock();
    await vi.waitFor(() => expect(useFileTreeStore.getState().folder?.rootPath).toBe("/b"));
    expect(event.notify).not.toHaveBeenCalled();
    expect(native.stop).not.toHaveBeenCalled();
  });

  it("does not stop or announce a clear superseded by a synchronous store subscriber", async () => {
    const event = await mount();
    const unsubscribe = useFileTreeStore.subscribe(({ folder: next }) => {
      if (!next) useFileTreeStore.getState().showOpenedFolder(folder("/b"));
    });
    try {
      event.unblock();
      await vi.waitFor(() => expect(native.owner?.rootPath).toBe("/b"));
      expect(useFileTreeStore.getState().folder?.rootPath).toBe("/b");
      expect(native.stop).not.toHaveBeenCalled();
      expect(event.notify).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});
