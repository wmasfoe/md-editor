import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_CHANGED_EVENT,
  listenToDocumentChanged,
  unwatchDocument,
  watchDocument,
} from "../src/desktop/document-watcher-events";
import { readDocumentDiskSnapshot } from "../src/desktop/file-adapter";

const native = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  generation: vi.fn<() => Promise<number>>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));
vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  isTauri: native.isTauri,
  invoke: native.invoke,
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: native.listen }),
}));
vi.mock("../src/desktop/editor-window-generation", () => ({
  getEditorWindowGeneration: native.generation,
}));

beforeEach(() => {
  vi.resetAllMocks();
  native.isTauri.mockReturnValue(false);
});

describe("active document watcher wiring", () => {
  it("uses the native event name and registers no listener outside Tauri", () => {
    expect(DOCUMENT_CHANGED_EVENT).toBe("md-editor-document-changed");
    expect(listenToDocumentChanged(() => {})).toBeUndefined();
  });

  it("treats watch/unwatch as no-ops outside Tauri", async () => {
    await expect(watchDocument("/notes/post.md")).resolves.toBeUndefined();
    await expect(unwatchDocument()).resolves.toBeUndefined();
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("serializes watch and unwatch while ready is pending and filters old events", async () => {
    native.isTauri.mockReturnValue(true);
    native.invoke.mockResolvedValue(undefined);
    const ready = Promise.withResolvers<number>();
    native.generation.mockReturnValue(ready.promise);
    native.listen.mockResolvedValue(vi.fn());
    const handler = vi.fn();
    const cleanup = listenToDocumentChanged(handler);
    const path = "/notes/post.md";
    try {
      const firstWatch = watchDocument(path);
      const stop = unwatchDocument();
      const secondWatch = watchDocument(path);
      expect(native.invoke).not.toHaveBeenCalled();

      ready.resolve(9);
      await Promise.all([firstWatch, stop, secondWatch]);

      const first = native.invoke.mock.calls[0]?.[1];
      const second = native.invoke.mock.calls[2]?.[1];
      expect(first).toEqual({ owner: { path, watchId: expect.any(String) }, generation: 9 });
      expect(second.owner.watchId).not.toBe(first.owner.watchId);
      expect(native.invoke.mock.calls).toEqual([
        ["watch_markdown_document", first],
        ["unwatch_markdown_document", first],
        ["watch_markdown_document", second],
      ]);
      expect(native.listen).toHaveBeenCalledWith(DOCUMENT_CHANGED_EVENT, expect.any(Function));
      const deliver = native.listen.mock.calls[0]?.[1];
      deliver({ payload: { ...first.owner, generation: 9 } });
      deliver({ payload: { ...second.owner, generation: 8 } });
      deliver({ payload: { ...second.owner, generation: 9, path: "/notes/different.md" } });
      expect(handler).not.toHaveBeenCalled();
      deliver({ payload: { ...second.owner, generation: 9 } });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith(path);
    } finally {
      cleanup?.();
      await unwatchDocument();
    }
  });

  it("re-reads current disk content directly even when no event reaches the listener", async () => {
    native.isTauri.mockReturnValue(true);
    const path = "/notes/post.md";
    const snapshot = { filePath: path, markdown: "External edit", version: "sha256:updated" };
    native.invoke.mockResolvedValue(snapshot);
    await expect(readDocumentDiskSnapshot(path)).resolves.toEqual(snapshot);
    expect(native.invoke).toHaveBeenCalledTimes(1);
    expect(native.invoke).toHaveBeenCalledWith("read_markdown_document_version", {
      path,
    });
  });

  it("refuses to read disk state outside the desktop runtime", async () => {
    await expect(readDocumentDiskSnapshot("/notes/post.md")).rejects.toThrow(/Tauri/u);
  });
});
