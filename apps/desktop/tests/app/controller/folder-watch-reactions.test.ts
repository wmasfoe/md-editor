import { describe, expect, it, vi } from "vitest";
import type { WorkspaceRootPresence } from "../../../src/desktop/workspace-root-presence";
import type { FolderWatchOwner } from "../../../src/desktop/folder-watcher-events";
import { createFolderWatchReactions } from "../../../src/app/controller/folder-watch-reactions";

const owner: FolderWatchOwner = { rootPath: "/a", workspaceSession: 1, watchId: "a1" };

function deferred() {
  let release!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolve, fail) => {
    release = resolve;
    reject = fail;
  });
  return { promise, release, reject };
}

function fixture() {
  let active: FolderWatchOwner | null = owner;
  let refreshRevision = 0;
  const ports = {
    refreshRevision: () => refreshRevision,
    owns: (event: FolderWatchOwner) =>
      active?.watchId === event.watchId &&
      active.rootPath === event.rootPath &&
      active.workspaceSession === event.workspaceSession,
    refreshFolder: vi.fn(async () => {
      refreshRevision += 1;
    }),
    deferMissing: vi.fn((_session: number, _recheck: () => void) => false),
    inspectRoot: vi.fn(async (): Promise<WorkspaceRootPresence> => "missing"),
    rearm: vi.fn(),
    clearFolder: vi.fn((_session: number): "cleared" | "busy" | "stale" => {
      active = null;
      return "cleared";
    }),
    whenIdle: vi.fn(async () => {}),
    stopWatching: vi.fn((event: FolderWatchOwner) => {
      if (ports.owns(event)) active = null;
    }),
    notify: vi.fn(),
  };
  return {
    ports,
    reactions: createFolderWatchReactions(ports),
    switchTo: (next: FolderWatchOwner) => {
      active = next;
    },
  };
}

describe("folder watcher ownership", () => {
  it("rechecks after a busy result and clears once after confirmed absence", async () => {
    const { reactions, ports } = fixture();
    const idle = deferred();
    ports.whenIdle.mockReturnValueOnce(idle.promise);
    ports.clearFolder.mockReturnValueOnce("busy");
    reactions.onFolderMissing(owner);
    reactions.onFolderMissing(owner);
    await vi.waitFor(() => expect(ports.clearFolder).toHaveBeenCalledTimes(1));
    idle.release();
    await vi.waitFor(() => expect(ports.notify).toHaveBeenCalledWith("folder-missing"));
    expect(ports.inspectRoot.mock.calls).toEqual([[owner], [owner]]);
    expect(ports.stopWatching.mock.calls).toEqual([[owner]]);
  });

  it("revalidates a failed refresh even if the native missing event arrives later", async () => {
    const { reactions, ports } = fixture();
    ports.refreshFolder.mockRejectedValueOnce(new Error("root disappeared"));
    reactions.refresh(owner);
    await vi.waitFor(() => expect(ports.inspectRoot).toHaveBeenCalledWith(owner));
    reactions.onFolderMissing(owner);
    expect(ports.clearFolder.mock.calls).toEqual([[1, expect.any(Function)]]);
    expect(ports.stopWatching.mock.calls).toEqual([[owner]]);
    expect(ports.notify.mock.calls).toEqual([["folder-missing"]]);
  });
  it("reports a genuine refresh failure without losing the watch", async () => {
    const { reactions, ports } = fixture();
    reactions.refresh(owner);
    await vi.waitFor(() => expect(ports.refreshFolder).toHaveBeenCalledTimes(1));
    expect(ports.notify).not.toHaveBeenCalled();

    ports.inspectRoot.mockResolvedValue("unknown");
    ports.refreshFolder.mockRejectedValue(new Error("fixture read failed"));
    reactions.refresh(owner);
    reactions.refresh(owner);
    await vi.waitFor(() => expect(ports.notify).toHaveBeenCalledWith("folder-refresh-failed"));
    expect(ports.stopWatching).not.toHaveBeenCalled();
    ports.inspectRoot.mockResolvedValue("missing");
    reactions.onFolderMissing(owner);
    await vi.waitFor(() => expect(ports.stopWatching.mock.calls).toEqual([[owner]]));
  });

  it.each([
    { rootPath: "/b", workspaceSession: 2, watchId: "b2" },
    { rootPath: "/a", workspaceSession: 2, watchId: "a2" },
    { rootPath: "/a", workspaceSession: 1, watchId: "a-reinstalled" },
  ])("ignores obsolete changes, missing events and late failures ($watchId)", async (next) => {
    const { reactions, ports, switchTo } = fixture();
    const old = deferred();
    ports.refreshFolder.mockReturnValueOnce(old.promise);
    reactions.refresh(owner);
    switchTo(next);
    reactions.onFolderMissing(owner);
    reactions.refresh(owner);
    old.reject(new Error("obsolete"));
    await Promise.resolve();
    expect(ports.clearFolder).not.toHaveBeenCalled();
    expect(ports.stopWatching).not.toHaveBeenCalled();
    expect(ports.notify).not.toHaveBeenCalled();
    reactions.refresh(next);
    expect(ports.refreshFolder).toHaveBeenCalledTimes(2);
  });

  it("ignores pending work from a disposed subscription", async () => {
    const { reactions, ports } = fixture();
    const old = deferred();
    ports.refreshFolder.mockReturnValueOnce(old.promise);
    reactions.refresh(owner);
    reactions.dispose();
    reactions.onFolderMissing(owner);
    old.reject(new Error("obsolete"));
    await Promise.resolve();
    expect(ports.stopWatching).not.toHaveBeenCalled();
    expect(ports.clearFolder).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "coalesces overlapping refresh failure and missing events (missing first: %s)",
    async (missingFirst) => {
      const { reactions, ports } = fixture();
      let finish!: (status: WorkspaceRootPresence) => void;
      ports.inspectRoot.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const rejection = deferred();
      ports.refreshFolder.mockReturnValueOnce(rejection.promise);
      reactions.refresh(owner);
      if (missingFirst) reactions.onFolderMissing(owner);
      rejection.reject(new Error("root unavailable"));
      await vi.waitFor(() => expect(ports.inspectRoot).toHaveBeenCalledTimes(1));
      if (!missingFirst) reactions.onFolderMissing(owner);
      finish("missing");
      await vi.waitFor(() =>
        expect(ports.clearFolder.mock.calls).toEqual([[1, expect.any(Function)]]),
      );
      expect(ports.inspectRoot).toHaveBeenCalledTimes(1);
      expect(ports.notify.mock.calls).toEqual([["folder-missing"]]);
    },
  );

  it.each([true, false])(
    "defers older missing events during navigation (lands: %s)",
    async (lands) => {
      const { reactions, ports, switchTo } = fixture();
      let recheck!: () => void;
      ports.deferMissing.mockImplementationOnce((_session, callback) => {
        recheck = callback;
        return true;
      });
      reactions.onFolderMissing(owner);
      expect(ports.clearFolder).not.toHaveBeenCalled();
      if (lands) switchTo({ rootPath: "/b", workspaceSession: 2, watchId: "b2" });
      recheck();
      const guard = expect.any(Function);
      await vi.waitFor(() =>
        expect(ports.clearFolder.mock.calls).toEqual(lands ? [] : [[1, guard]]),
      );
      expect(ports.inspectRoot.mock.calls).toEqual(lands ? [] : [[owner]]);
    },
  );
});
