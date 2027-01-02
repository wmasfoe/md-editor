import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CloseRequestedHandler = (event: { preventDefault(): void }) => void;
const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  closeHandler: undefined as CloseRequestedHandler | undefined,
  dispose: vi.fn(),
  destroy: vi.fn(async () => undefined),
  onCloseRequested: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    destroy: tauri.destroy,
    onCloseRequested: tauri.onCloseRequested,
  }),
}));

import { runtime } from "../src/app/runtime/editor-runtime";
import {
  bindBrowserDirtyDocumentGuard,
  bindTauriCloseGuard,
} from "../src/app/events/window-guards";

describe("document window guards", () => {
  let browserHandler: ((event: BeforeUnloadEvent) => void) | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    tauri.isTauri.mockReturnValue(true);
    tauri.closeHandler = undefined;
    tauri.onCloseRequested.mockImplementation(async (handler: CloseRequestedHandler) => {
      tauri.closeHandler = handler;
      return tauri.dispose;
    });
    browserHandler = undefined;
    vi.stubGlobal("window", {
      addEventListener: vi.fn((type: string, handler: (event: BeforeUnloadEvent) => void) => {
        if (type === "beforeunload") browserHandler = handler;
      }),
      removeEventListener: vi.fn(),
    });
    runtime.document.replaceDocument(
      { markdown: "same\n", savedMarkdown: "same\n", filePath: "/doc.md" },
      { kind: "command", commandId: "test.window-guard.reset" },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("blocks browser unload when a clean snapshot still has unconfirmed persistence", () => {
    tauri.isTauri.mockReturnValue(false);
    const checkpoint = runtime.document.beginSave({ kind: "current-path", path: "/doc.md" });
    runtime.document.settleSave(checkpoint, {
      status: "indeterminate",
      commit: "unknown",
      candidatePath: "/doc.md",
      errorCode: "transport-lost",
      verificationRequired: true,
    });
    const cleanup = bindBrowserDirtyDocumentGuard(() => true);
    const event = {
      preventDefault: vi.fn(),
      returnValue: undefined,
    } as unknown as BeforeUnloadEvent;
    browserHandler?.(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.returnValue).toBe("");
    cleanup?.();
  });

  it("waits for input and draft durability even for a clean document and coalesces close requests", async () => {
    const persisted = Promise.withResolvers<void>();
    const close = vi.fn(async (destroy: () => Promise<void>) => {
      await persisted.promise;
      await destroy();
    });
    const dispose = bindTauriCloseGuard(close);
    const event = { preventDefault: vi.fn() };
    tauri.closeHandler?.(event);
    tauri.closeHandler?.(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
    expect(tauri.destroy).not.toHaveBeenCalled();
    persisted.resolve();
    await vi.waitFor(() => expect(tauri.destroy).toHaveBeenCalledOnce());
    dispose?.();
  });

  it("keeps the window open after a checkpoint failure or declined close", async () => {
    const close = vi.fn(async () => undefined);
    const dispose = bindTauriCloseGuard(close);
    tauri.closeHandler?.({ preventDefault: vi.fn() });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(tauri.destroy).not.toHaveBeenCalled();
    dispose?.();
  });
});
