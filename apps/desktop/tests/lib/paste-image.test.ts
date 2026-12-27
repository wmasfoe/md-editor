import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeMirrorEditorExternalEditSettlement } from "@md-editor/editor";
import { documentEditLock, runtime } from "../../src/app/runtime/editor-runtime";
import { pasteImageInput, type PasteImageRuntime } from "../../src/lib/paste-image";

const path = "/fixtures/paste.md";
const origin = { kind: "command", commandId: "test.fixture" } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const image = {
  file: { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as File,
  mimeType: "image/png",
  preferredName: "fixture.png",
};

function setupActions() {
  runtime.document.replaceDocument({ filePath: path, markdown: "draft" }, origin);
  const storage = deferred<{ src: string }>();
  const inserted = deferred<CodeMirrorEditorExternalEditSettlement>();
  const save = vi.fn(() => storage.promise);
  const insertion = vi.fn(() => ({
    status: "queued-composition" as const,
    operationId: "fixture:insert",
    settled: inserted.promise,
  }));
  const actions: PasteImageRuntime = {
    ensureDocumentSaved: async () => ({ status: "did-not-save" }),
    runFileAction: async (_label, action) => {
      await action();
    },
    prepareImageInsertion: () => insertion,
    checkDirectoryExists: async () => true,
    storageProvider: { save },
  };
  return { actions, save, insertion, storage, inserted };
}

afterEach(() => {
  documentEditLock.setLocked(runtime.document.getSnapshot(), false);
});

describe("desktop image write admission", () => {
  it("rejects lock while storage or the image edit settlement is in flight", async () => {
    const { actions, save, insertion, storage, inserted } = setupActions();
    const pending = pasteImageInput(image, actions);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(false);
    storage.resolve({ src: "assets/fixture.png" });
    await vi.waitFor(() => expect(insertion).toHaveBeenCalledOnce());
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(false);
    inserted.resolve({ status: "noop", operationId: "fixture:insert" });
    await pending;
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(true);
  });

  it("cancels before native storage even if the document has since been unlocked", async () => {
    const { actions, save } = setupActions();
    const checked = deferred<boolean>();
    const checkDirectoryExists = vi.fn(() => checked.promise);
    const pending = pasteImageInput(image, { ...actions, checkDirectoryExists });
    await vi.waitFor(() => expect(checkDirectoryExists).toHaveBeenCalledOnce());
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(true);
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), false)).toBe(true);
    checked.resolve(true);
    await expect(pending).rejects.toThrow("文档已变化");
    expect(save).not.toHaveBeenCalled();
  });
});
