import { beforeEach, describe, expect, it, vi } from "vitest";

type Request = { id: string; phase: "freeze" | "prepare" | "thaw" };
const listener = vi.hoisted(() => ({
  send: undefined as undefined | ((event: { payload: Request }) => void),
}));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (_event: string, send: typeof listener.send) => {
      listener.send = send;
      return () => {
        listener.send = undefined;
      };
    },
  }),
}));

beforeEach(() => vi.resetModules());

describe("application exit delivery during window bootstrap", () => {
  it("retains a freeze sent before the renderer binds, including an effect replay", async () => {
    const exit = await import("../../src/desktop/editor-window-exit-events");
    const stop = await exit.listenToEditorExitRequests();
    listener.send?.({ payload: { id: "quit-1", phase: "freeze" } });
    const discarded = vi.fn();
    exit.bindEditorExitHandler(discarded)();
    const mounted = vi.fn();
    const unbind = exit.bindEditorExitHandler(mounted);
    await Promise.resolve();
    expect(discarded).not.toHaveBeenCalled();
    expect(mounted).toHaveBeenCalledOnce();
    expect(mounted).toHaveBeenCalledWith({ id: "quit-1", phase: "freeze" });
    unbind();
    stop();
  });

  it("does not replay a freeze after native has already cancelled the operation", async () => {
    const exit = await import("../../src/desktop/editor-window-exit-events");
    const stop = await exit.listenToEditorExitRequests();
    listener.send?.({ payload: { id: "quit-2", phase: "freeze" } });
    listener.send?.({ payload: { id: "quit-2", phase: "thaw" } });
    const mounted = vi.fn();
    const unbind = exit.bindEditorExitHandler(mounted);
    await Promise.resolve();
    expect(mounted).not.toHaveBeenCalled();
    unbind();
    stop();
  });
});
