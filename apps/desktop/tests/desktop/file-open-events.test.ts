import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  wake: undefined as (() => void) | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke, isTauri: () => true }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "editor-test", listen: native.listen }),
}));

function request(requestId: string, path: string) {
  return { requestId, generation: 4, kind: "document", path };
}

beforeEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  native.listen.mockReset();
  native.wake = undefined;
  native.listen.mockImplementation(async (event, wake) => {
    if (event === "md-editor:editor-window-open") native.wake = wake;
    return vi.fn();
  });
});

describe("native editor window routing bridge", () => {
  it("surfaces an unknown installer outcome without starting a reloaded editor", async () => {
    native.invoke.mockRejectedValueOnce("update-install-result-unknown");
    const { initializeEditorWindowRouting } =
      await import("../../src/desktop/editor-window-routing");
    const { getEditorWindowGeneration } =
      await import("../../src/desktop/editor-window-generation");

    await expect(initializeEditorWindowRouting()).rejects.toBe("update-install-result-unknown");
    await expect(getEditorWindowGeneration()).rejects.toBe("update-install-result-unknown");
    expect(native.listen).not.toHaveBeenCalled();
    expect(native.invoke.mock.calls).toEqual([["wait_for_editor_start"]]);
  });

  it("registers the targeted listener before ready, then processes cold and warm opens serially", async () => {
    const pendingReady = Promise.withResolvers<{ label: string; generation: number }>();
    const queue = [request("a", "/scope/a.md"), request("b", "/scope/b.md")];
    const completed = vi.fn();
    const readySawListener = vi.fn();
    const firstDecision = Promise.withResolvers<"cancelled">();
    let documentPath: string | null = null;
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_ready") {
        readySawListener(typeof native.wake);
        return pendingReady.promise;
      }
      if (command === "editor_window_take_open") return queue.shift() ?? null;
      if (command === "editor_window_complete_open") completed(args);
      return undefined;
    });
    const routing = await import("../../src/desktop/editor-window-routing");
    const { getEditorWindowGeneration } =
      await import("../../src/desktop/editor-window-generation");
    const initialized = routing.initializeEditorWindowRouting();
    const generation = getEditorWindowGeneration();
    const opened = vi.fn(async ({ path }: { path: string }) => {
      if (path.endsWith("a.md")) return firstDecision.promise;
      documentPath = path;
      void routing.publishEditorWindowPaths();
      return "opened" as const;
    });
    const unbind = routing.bindEditorWindowOpenConsumer({
      readPaths: () => ({ documentPath, workspacePath: "/scope" }),
      open: opened,
      onError: vi.fn(),
    });
    pendingReady.resolve({ label: "editor-test", generation: 4 });
    await initialized;
    expect(readySawListener).toHaveBeenCalledWith("function");
    await expect(generation).resolves.toBe(4);
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    queue.push(request("c", "/scope/c.md"));
    native.wake?.();
    await Promise.resolve();
    expect(opened).toHaveBeenCalledOnce();
    firstDecision.resolve("cancelled");
    await vi.waitFor(() => expect(completed).toHaveBeenCalledTimes(3));
    expect(completed.mock.calls.map(([args]) => [args.requestId, args.outcome])).toEqual([
      ["a", "cancelled"],
      ["b", "opened"],
      ["c", "opened"],
    ]);
    expect(completed.mock.calls.map(([args]) => args.snapshot.revision)).toEqual([2, 3, 4]);
    expect(completed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        snapshot: { documentPath: "/scope/c.md", workspacePath: "/scope", revision: 4 },
      }),
    );
    expect(native.invoke.mock.calls.every(([command]) => command !== "editor_window_update")).toBe(
      true,
    );
    unbind?.();
  });

  it("consumes the next queued request after a stale receipt rejects with no second wake", async () => {
    const next = [request("a", "/scope/a.md")];
    const stale = Promise.withResolvers<void>();
    const onError = vi.fn();
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_ready") return { label: "editor-test", generation: 4 };
      if (command === "editor_window_take_open") return next.shift() ?? null;
      if (command === "editor_window_complete_open" && args.requestId === "a") return stale.promise;
      return undefined;
    });
    const routing = await import("../../src/desktop/editor-window-routing");
    await routing.initializeEditorWindowRouting();
    const open = vi.fn(async () => "cancelled" as const);
    const unbind = routing.bindEditorWindowOpenConsumer({
      readPaths: () => ({ documentPath: "/original.md", workspacePath: null }),
      open,
      onError,
    });
    await vi.waitFor(() =>
      expect(native.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({ requestId: "a" }),
      ),
    );
    next.push(request("b", "/scope/b.md"));
    native.wake?.();
    stale.reject(new Error("expired A"));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenCalledWith(
      "editor_window_complete_open",
      expect.objectContaining({ requestId: "b" }),
    );
    unbind?.();
  });

  it("carries navigation-only requests and positioned outcomes through the native bridge", async () => {
    const queue = [
      {
        ...request("nav", "/scope/a.md"),
        navigation: { kind: "fragment", fragment: "target" },
        navigationOnly: true,
      },
    ];
    const completed = vi.fn();
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_ready") return { label: "editor-test", generation: 4 };
      if (command === "editor_window_take_open") return queue.shift() ?? null;
      if (command === "editor_window_complete_open") completed(args);
      return undefined;
    });
    const routing = await import("../../src/desktop/editor-window-routing");
    await routing.initializeEditorWindowRouting();
    const open = vi.fn(async (received: { navigationOnly?: boolean }) => {
      expect(received.navigationOnly).toBe(true);
      return "positioned" as const;
    });
    const unbind = routing.bindEditorWindowOpenConsumer({
      readPaths: () => ({ documentPath: "/scope/a.md", workspacePath: null, occupied: true }),
      open,
      onError: vi.fn(),
    });
    await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
    expect(completed).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "nav",
        outcome: "positioned",
        snapshot: expect.objectContaining({ occupied: true }),
      }),
    );
    unbind?.();
  });

  it("publishes blank document occupancy for cold-start main ownership", async () => {
    native.invoke.mockImplementation(async (command) => {
      if (command === "editor_window_ready") return { label: "editor-test", generation: 4 };
      if (command === "editor_window_take_open") return null;
      return undefined;
    });
    const routing = await import("../../src/desktop/editor-window-routing");
    await routing.initializeEditorWindowRouting();
    let occupied = false;
    const unbind = routing.bindEditorWindowOpenConsumer({
      readPaths: () => ({ documentPath: null, workspacePath: null, occupied }),
      open: vi.fn(),
      onError: vi.fn(),
    });
    await vi.waitFor(() =>
      expect(native.invoke).toHaveBeenCalledWith("editor_window_take_open", { generation: 4 }),
    );
    await Promise.resolve();
    occupied = true;
    await routing.publishEditorWindowPaths();
    expect(native.invoke).toHaveBeenCalledWith(
      "editor_window_update",
      expect.objectContaining({
        snapshot: expect.objectContaining({
          documentPath: null,
          workspacePath: null,
          occupied: true,
        }),
      }),
    );
    unbind?.();
  });

  it("passes native duplicate focus results through without reading or replacing the document", async () => {
    native.invoke.mockImplementation(async (command) => {
      if (command === "editor_window_ready") return { label: "editor-test", generation: 4 };
      if (command === "editor_window_take_open") return null;
      if (command === "editor_window_open") return { label: "editor-test", outcome: "focused" };
      return undefined;
    });
    const routing = await import("../../src/desktop/editor-window-routing");
    await routing.initializeEditorWindowRouting();
    const open = vi.fn();
    const unbind = routing.bindEditorWindowOpenConsumer({
      readPaths: () => ({ documentPath: "/original.md", workspacePath: null }),
      open,
      onError: vi.fn(),
    });
    await expect(routing.openInEditorWindow("document", "/same.md")).resolves.toEqual({
      label: "editor-test",
      outcome: "focused",
    });
    expect(open).not.toHaveBeenCalled();
    unbind?.();
  });

  it("rejects invalid native generations for routing and watcher consumers", async () => {
    native.invoke.mockResolvedValue({ label: "editor-test", generation: 0 });
    const routing = await import("../../src/desktop/editor-window-routing");
    const { getEditorWindowGeneration } =
      await import("../../src/desktop/editor-window-generation");
    await expect(routing.initializeEditorWindowRouting()).rejects.toThrow("Invalid editor window");
    await expect(getEditorWindowGeneration()).rejects.toThrow("Invalid editor window");
  });
});
