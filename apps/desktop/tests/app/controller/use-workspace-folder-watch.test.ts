// @vitest-environment jsdom
import type { MarkdownFolder, RuntimeFileService } from "@md-editor/file-system";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FolderWatchOwner } from "../../../src/desktop/folder-watcher-events";
import type { WorkspaceRootPresence } from "../../../src/desktop/workspace-root-presence";
import {
  useWorkspaceFolderWatch,
  type WorkspaceFolderOperations,
} from "../../../src/app/controller/use-workspace-folder-watch";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";

const native = vi.hoisted(() => ({
  owner: undefined as FolderWatchOwner | undefined,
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
  listenToFolderChanged: () => () => {},
  listenToFolderMissing: (listener: (owner: FolderWatchOwner) => void) => {
    native.onMissing = listener;
    return () => {
      native.onMissing = undefined;
    };
  },
}));

function folder(rootPath: string): MarkdownFolder {
  return {
    rootPath,
    rootName: rootPath,
    tree: { kind: "directory", name: rootPath, path: rootPath, children: [] },
  };
}

let root: Root | undefined;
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

async function mount() {
  const service = { refreshFolder: async (path: string) => folder(path) } as RuntimeFileService;
  let busy = true;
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
  root = createRoot(document.createElement("div"));
  await act(async () => root?.render(createElement(Probe)));
  useFileTreeStore.getState().showOpenedFolder(folder("/a"));
  await vi.waitFor(() =>
    expect(native.owner?.workspaceSession).toBe(useFileTreeStore.getState().workspaceSession),
  );
  const owner = native.owner!;
  native.onMissing?.(owner);
  native.onMissing?.(owner);
  await vi.waitFor(() => expect(operations.whenIdle).toHaveBeenCalledOnce());
  return {
    notify,
    owner,
    service,
    commitNavigation,
    unblock() {
      busy = false;
      release();
    },
  };
}

describe("workspace watcher window guard", () => {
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
