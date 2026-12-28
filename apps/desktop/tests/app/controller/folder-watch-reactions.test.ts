import { expect, it, vi } from "vitest";
import {
  createFolderWatchReactions,
  type FolderWatchPorts,
} from "../../../src/app/controller/folder-watch-reactions";

function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const a = { session: 1, rootPath: "/a", watchId: 10 };
const b = { session: 2, rootPath: "/b", watchId: 20 };

function setup() {
  let scope = a;
  const ports = {
    getScope: () => scope,
    refreshFolder: vi.fn<FolderWatchPorts["refreshFolder"]>().mockResolvedValue(undefined),
    inspectRoot: vi.fn<FolderWatchPorts["inspectRoot"]>().mockResolvedValue("missing"),
    clearFolder: vi.fn<FolderWatchPorts["clearFolder"]>().mockReturnValue("cleared"),
    whenWritesSettle: vi.fn<FolderWatchPorts["whenWritesSettle"]>().mockResolvedValue(undefined),
    stopWatching: vi.fn(),
    notify: vi.fn(),
  };
  return {
    ports,
    reactions: createFolderWatchReactions(ports),
    changeScope: (next: typeof a) => {
      scope = next;
    },
  };
}

it("a same-watch successful refresh consumes a pending missing event", async () => {
  const { ports, reactions } = setup();
  const idle = deferred<void>();
  ports.whenWritesSettle.mockReturnValue(idle.promise);
  reactions.onFolderMissing(a);
  reactions.onFolderChanged(a);
  await ports.refreshFolder.mock.results[0]!.value;
  idle.resolve();
  await idle.promise;
  expect(ports.inspectRoot).not.toHaveBeenCalled();
  expect(ports.clearFolder).not.toHaveBeenCalled();
  expect(ports.stopWatching).not.toHaveBeenCalled();
});

it.each(["present", "unknown"] as const)(
  "does not consume the workspace when verified %s",
  async (status) => {
    const { ports, reactions } = setup();
    ports.inspectRoot.mockResolvedValue(status);
    reactions.onFolderMissing(a);
    await vi.waitFor(() => expect(ports.inspectRoot).toHaveBeenCalledOnce());
    expect(ports.clearFolder).not.toHaveBeenCalled();
    expect(ports.notify).not.toHaveBeenCalled();
  },
);

it("rechecks after another busy result and clears exactly once after confirmed absence", async () => {
  const { ports, reactions } = setup();
  const idle = deferred<void>();
  ports.whenWritesSettle.mockResolvedValueOnce(undefined).mockReturnValueOnce(idle.promise);
  ports.clearFolder.mockReturnValueOnce("busy");
  reactions.onFolderMissing(a);
  reactions.onFolderMissing(a);
  await vi.waitFor(() => expect(ports.clearFolder).toHaveBeenCalledTimes(1));
  idle.resolve();
  await vi.waitFor(() => expect(ports.notify).toHaveBeenCalledWith("folder-missing"));
  expect(ports.inspectRoot.mock.calls).toEqual([[a], [a]]);
  expect(ports.stopWatching.mock.calls).toEqual([[a]]);
});

it("a late old-root absence and old refresh failure cannot clear or stop a new watcher", async () => {
  const { ports, reactions, changeScope } = setup();
  const probe = deferred<"missing">();
  const refresh = deferred<void>();
  ports.inspectRoot.mockReturnValueOnce(probe.promise).mockResolvedValueOnce("present");
  ports.refreshFolder.mockReturnValueOnce(refresh.promise);
  reactions.onFolderMissing(a);
  reactions.onFolderChanged(a);
  await vi.waitFor(() => expect(ports.inspectRoot).toHaveBeenCalledWith(a));
  changeScope(b);
  reactions.onFolderMissing(b);
  probe.resolve("missing");
  refresh.reject(new Error("late permission error"));
  await vi.waitFor(() => expect(ports.inspectRoot).toHaveBeenCalledWith(b));
  expect(ports.clearFolder).not.toHaveBeenCalled();
  expect(ports.stopWatching).not.toHaveBeenCalled();
  expect(ports.notify).not.toHaveBeenCalled();
});

it("reports a current ordinary scan failure without declaring the workspace missing", async () => {
  const { ports, reactions } = setup();
  ports.refreshFolder.mockRejectedValue(new Error("scan failed"));
  reactions.onFolderChanged(a);
  await vi.waitFor(() => expect(ports.notify).toHaveBeenCalledWith("folder-refresh-failed"));
  expect(ports.clearFolder).not.toHaveBeenCalled();
});
