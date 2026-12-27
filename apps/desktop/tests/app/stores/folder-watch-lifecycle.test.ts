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
    expect(ports.setScope.mock.calls).toEqual([["/a", 1]]);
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
});
