import { describe, expect, it, vi } from "vitest";
import { createFolderWatchLifecycle } from "../../../src/app/stores/folder-watch-lifecycle";
import type { FolderWatchOwner } from "../../../src/desktop/folder-watcher-events";

function fixture() {
  const ports = {
    install: vi.fn(async (_owner: FolderWatchOwner) => {}),
    stop: vi.fn(async (_owner: FolderWatchOwner) => {}),
    setScope: vi.fn(async (_root: string | null, _session: number) => {}),
    reportError: vi.fn(),
  };
  return { ports, watch: createFolderWatchLifecycle(ports) };
}

describe("workspace folder watch lifecycle", () => {
  it("installs a new ID when reopening a root, then closes that owner only", async () => {
    const { watch, ports } = fixture();
    watch.setWorkspace("/a", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1));
    const [old] = ports.install.mock.calls[0];
    expect(watch.owns(old)).toBe(true);
    watch.retry("/a", 1);
    expect(ports.install).toHaveBeenCalledTimes(1);

    watch.setWorkspace("/a", 2);
    watch.stop(old);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(2));
    const [reopened] = ports.install.mock.calls[1];
    expect(reopened.watchId).not.toBe(old.watchId);
    expect(watch.owns(old)).toBe(false);
    expect(watch.owns(reopened)).toBe(true);
    expect(ports.stop).not.toHaveBeenCalled();

    watch.setWorkspace(null, 3);
    await vi.waitFor(() => expect(ports.stop.mock.calls).toEqual([[reopened]]));
    expect(ports.setScope.mock.calls).toEqual([
      ["/a", 1],
      ["/a", 2],
      [null, 3],
    ]);
    expect(watch.owns(reopened)).toBe(false);
  });

  it("retries a current installation failure without reusing its ID", async () => {
    const { watch, ports } = fixture();
    ports.install.mockRejectedValueOnce(new Error("fixture installation failed"));
    watch.setWorkspace("/a", 1);
    await vi.waitFor(() => expect(ports.reportError).toHaveBeenCalledTimes(1));
    const [failed] = ports.install.mock.calls[0];
    expect(watch.owns(failed)).toBe(false);

    watch.retry("/a", 1);
    watch.retry("/a", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(2));
    const [recovered] = ports.install.mock.calls[1];
    expect(recovered.watchId).not.toBe(failed.watchId);
    expect(watch.owns(recovered)).toBe(true);
    expect(ports.setScope.mock.calls).toEqual([
      ["/a", 1],
      ["/a", 1],
    ]);
  });

  it("retries the scope before installing a watch for a recovered root", async () => {
    const { watch, ports } = fixture();
    ports.setScope.mockRejectedValueOnce(new Error("root temporarily unavailable"));
    watch.setWorkspace("/restored", 1);
    await vi.waitFor(() => expect(ports.reportError).toHaveBeenCalledTimes(1));
    expect(ports.install).not.toHaveBeenCalled();

    watch.retry("/restored", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1));
    const [owner] = ports.install.mock.calls[0];
    expect(watch.owns(owner)).toBe(true);
    expect(ports.setScope.mock.calls).toEqual([
      ["/restored", 1],
      ["/restored", 1],
    ]);
  });

  it("coalesces a refresh that recovers the exact root while its authorization is pending", async () => {
    const { watch, ports } = fixture();
    let reject!: (error: Error) => void;
    ports.setScope.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    watch.setWorkspace("/a", 1);
    await vi.waitFor(() => expect(ports.setScope).toHaveBeenCalledTimes(1));
    watch.retry("/other", 1);
    watch.retry("/a", 1);
    watch.retry("/a", 1);
    reject(new Error("scope validation began before recovery"));
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1), { timeout: 250 });
    expect(ports.setScope.mock.calls).toEqual([
      ["/a", 1],
      ["/a", 1],
    ]);
  });

  it("stops the old watcher when closing even if native scope revocation needs a retry", async () => {
    const { watch, ports } = fixture();
    watch.setWorkspace("/a", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1));
    const [old] = ports.install.mock.calls[0];
    ports.setScope.mockRejectedValueOnce(new Error("temporary revoke error"));
    watch.setWorkspace(null, 2);
    await vi.waitFor(() => expect(ports.stop.mock.calls).toEqual([[old]]));
    await vi.waitFor(() =>
      expect(ports.setScope.mock.calls).toEqual([
        ["/a", 1],
        [null, 2],
        [null, 2],
      ]),
    );
    expect(watch.owns(old)).toBe(false);
  });

  it("serializes installation and discards a superseded watcher failure", async () => {
    const { watch, ports } = fixture();
    let reject!: (error: Error) => void;
    ports.install.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    watch.setWorkspace("/a", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1));
    watch.setWorkspace("/b", 2);
    watch.setWorkspace("/a", 3);
    expect(ports.install).toHaveBeenCalledTimes(1);

    reject(new Error("obsolete"));
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(2));
    const [current] = ports.install.mock.calls[1];
    expect(ports.reportError).not.toHaveBeenCalled();
    expect(current.workspaceSession).toBe(3);
    expect(watch.owns(current)).toBe(true);
    expect(ports.setScope.mock.calls).toEqual([
      ["/a", 1],
      ["/a", 3],
    ]);
  });

  it("notifies scope authorization subscribers on initial success, retry recovery, and rearm", async () => {
    const { watch, ports } = fixture();
    const authorizedEvents: Array<{ rootPath: string; workspaceSession: number }> = [];
    const unsubscribe = watch.subscribeToScopeAuthorized((scope) => {
      authorizedEvents.push(scope);
    });

    // 首次授权失败时不应提前发布已授权状态；重试成功后发布并可由 authorizedScope() 读到。
    ports.setScope.mockRejectedValueOnce(new Error("root temporarily unavailable"));
    watch.setWorkspace("/notes", 1);
    await vi.waitFor(() => expect(ports.reportError).toHaveBeenCalledTimes(1));
    expect(watch.authorizedScope()).toBeNull();
    expect(authorizedEvents).toEqual([]);

    watch.retry("/notes", 1);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(1));
    const [owner] = ports.install.mock.calls[0];
    expect(watch.authorizedScope()).toEqual({ rootPath: "/notes", workspaceSession: 1 });
    expect(authorizedEvents).toEqual([{ rootPath: "/notes", workspaceSession: 1 }]);

    // 同根恢复（rearm）成功后重新通知，驱动上层再次核验工作区身份。
    watch.rearm(owner);
    await vi.waitFor(() => expect(ports.install).toHaveBeenCalledTimes(2));
    expect(authorizedEvents).toEqual([
      { rootPath: "/notes", workspaceSession: 1 },
      { rootPath: "/notes", workspaceSession: 1 },
    ]);

    // 关闭工作区立即清空已授权状态。
    watch.setWorkspace(null, 2);
    expect(watch.authorizedScope()).toBeNull();
    unsubscribe();
  });
});
