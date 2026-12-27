import { describe, expect, it, vi } from "vitest";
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
    isMissing: vi.fn(async () => true),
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
  it("refreshes changes and stops a genuine current failure once", async () => {
    const { reactions, ports } = fixture();
    reactions.onFolderChanged(owner);
    await vi.waitFor(() => expect(ports.refreshFolder).toHaveBeenCalledTimes(1));
    expect(ports.notify).not.toHaveBeenCalled();

    ports.refreshFolder.mockRejectedValue(new Error("fixture read failed"));
    reactions.onFolderChanged(owner);
    reactions.onFolderChanged(owner);
    await vi.waitFor(() => expect(ports.notify).toHaveBeenCalledWith("folder-refresh-failed"));
    expect(ports.stopWatching.mock.calls).toEqual([[owner]]);
  });

  it.each([
    { rootPath: "/b", workspaceSession: 2, watchId: "b2" },
    { rootPath: "/a", workspaceSession: 2, watchId: "a2" },
    { rootPath: "/a", workspaceSession: 1, watchId: "a-reinstalled" },
  ])("ignores obsolete changes, missing events and late failures ($watchId)", async (next) => {
    const { reactions, ports, switchTo } = fixture();
    const old = deferred();
    ports.refreshFolder.mockReturnValueOnce(old.promise);
    reactions.onFolderChanged(owner);
    switchTo(next);
    reactions.onFolderMissing(owner);
    reactions.onFolderChanged(owner);
    old.reject(new Error("obsolete"));
    await Promise.resolve();
    expect(ports.clearFolder).not.toHaveBeenCalled();
    expect(ports.stopWatching).not.toHaveBeenCalled();
    expect(ports.notify).not.toHaveBeenCalled();
    reactions.onFolderChanged(next);
    expect(ports.refreshFolder).toHaveBeenCalledTimes(2);
  });

  it("ignores pending work from a disposed subscription", async () => {
    const { reactions, ports } = fixture();
    const old = deferred();
    ports.refreshFolder.mockReturnValueOnce(old.promise);
    reactions.onFolderChanged(owner);
    reactions.dispose();
    reactions.onFolderMissing(owner);
    old.reject(new Error("obsolete"));
    await Promise.resolve();
    expect(ports.stopWatching).not.toHaveBeenCalled();
    expect(ports.clearFolder).not.toHaveBeenCalled();
  });

  it.each(["same-root", "switch", "restored", "refreshed", "missing"])(
    "rechecks a busy clear before acting (%s)",
    async (outcome) => {
      const { reactions, ports, switchTo } = fixture();
      const idle = deferred();
      ports.clearFolder.mockReturnValueOnce("busy");
      ports.whenIdle.mockReturnValueOnce(idle.promise);
      reactions.onFolderMissing(owner);
      reactions.onFolderMissing(owner);
      await vi.waitFor(() => expect(ports.clearFolder).toHaveBeenCalledTimes(1));
      expect(ports.clearFolder.mock.calls).toEqual([[1]]);
      expect(ports.stopWatching).not.toHaveBeenCalled();

      if (outcome === "switch") switchTo({ rootPath: "/b", workspaceSession: 2, watchId: "b2" });
      if (outcome === "same-root") switchTo({ ...owner, workspaceSession: 2, watchId: "a2" });
      if (outcome === "restored") ports.isMissing.mockResolvedValueOnce(false);
      if (outcome === "refreshed") reactions.onFolderChanged(owner);
      idle.release();
      await idle.promise;
      await Promise.resolve();
      const cleared = outcome === "missing";
      await vi.waitFor(() =>
        expect(ports.notify.mock.calls).toEqual(cleared ? [["folder-missing"]] : []),
      );
      expect(ports.clearFolder.mock.calls).toEqual(cleared ? [[1], [1]] : [[1]]);
      expect(ports.stopWatching.mock.calls).toEqual(cleared ? [[owner]] : []);
      if (cleared) reactions.onFolderMissing(owner);
      expect(ports.clearFolder).toHaveBeenCalledTimes(cleared ? 2 : 1);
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
      await vi.waitFor(() => expect(ports.clearFolder.mock.calls).toEqual(lands ? [] : [[1]]));
      expect(ports.isMissing.mock.calls).toEqual(lands ? [] : [[owner]]);
    },
  );
});
