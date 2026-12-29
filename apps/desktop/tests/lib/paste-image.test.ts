import { changeLanguage, getCurrentLocale } from "@md-editor/i18n";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../src/app/main-window-workspace";
import { documentEditLock, runtime } from "../../src/app/runtime/editor-runtime";
import { pasteImageInput, type PasteImageRuntime } from "../../src/lib/paste-image";

beforeAll(attachMainWindowWorkspaceSession);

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
  const save = vi.fn(() => storage.promise);
  const lockDuringInsertion = vi.fn(() =>
    documentEditLock.setLocked(runtime.document.getSnapshot(), true),
  );
  const insertion = vi.fn(() => {
    lockDuringInsertion();
    return { status: "cancelled", reason: "aborted", operationId: "fixture:insert" } as const;
  });
  const actions: PasteImageRuntime = {
    ensureDocumentSaved: async () => ({ status: "did-not-save" }),
    runFileAction: async (_label, action) => {
      await action();
    },
    prepareImageInsertion: () => ({
      status: "ready",
      acceptFirstSave: () => false,
      isCurrent: () => true,
      insert: insertion,
    }),
    checkDirectoryExists: async () => true,
    storageProvider: { save },
  };
  return { actions, save, insertion, lockDuringInsertion, storage };
}

let previousLocale: ReturnType<typeof getCurrentLocale>;

beforeEach(async () => {
  previousLocale = getCurrentLocale();
  await changeLanguage("zh");
});

afterEach(async () => {
  documentEditLock.setLocked(runtime.document.getSnapshot(), false);
  await changeLanguage(previousLocale);
});

describe("desktop image write admission", () => {
  it("rejects lock while storage or the image edit settlement is in flight", async () => {
    const { actions, save, insertion, lockDuringInsertion, storage } = setupActions();
    const pending = pasteImageInput(image, actions);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(false);
    storage.resolve({ src: "assets/fixture.png" });
    await expect(pending).rejects.toThrow("未能插入图片。文件已保存为 assets/fixture.png");
    expect(insertion).toHaveBeenCalledOnce();
    expect(lockDuringInsertion).toHaveReturnedWith(false);
    expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(true);
  });

  it.each([
    ["zh", "文档已变化或编辑器暂不可用，请重新插入图片。"],
    ["en", "The document changed or the editor is unavailable. Try inserting the image again."],
  ] as const)(
    "reports a stale image before storage in %s even after unlocking",
    async (locale, message) => {
      const { actions, save } = setupActions();
      const checked = deferred<boolean>();
      const checkDirectoryExists = vi.fn(() => checked.promise);
      const pending = pasteImageInput(image, { ...actions, checkDirectoryExists });
      await vi.waitFor(() => expect(checkDirectoryExists).toHaveBeenCalledOnce());
      expect(documentEditLock.setLocked(runtime.document.getSnapshot(), true)).toBe(true);
      expect(documentEditLock.setLocked(runtime.document.getSnapshot(), false)).toBe(true);
      await changeLanguage(locale);
      checked.resolve(true);
      await expect(pending).rejects.toMatchObject({ message });
      expect(save).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["zh", "请将光标放在一个单元格内，再粘贴图片。"],
    ["zh-Hant", "請將游標放在單一儲存格內，再貼上圖片。"],
    ["en", "Place the cursor in a single table cell, then paste the image again."],
    ["ja", "カーソルを表のセル1つの中に置いてから、画像を貼り付けてください。"],
  ] as const)(
    "reports unsupported cell selections before storage in %s",
    async (locale, message) => {
      const { actions, save } = setupActions();
      await changeLanguage(locale);
      await expect(
        pasteImageInput(image, {
          ...actions,
          prepareImageInsertion: () => ({ status: "unavailable", reason: "table-selection" }),
        }),
      ).rejects.toMatchObject({ message });
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("uses the current language and shows the stored path once", async () => {
    const { actions, save, storage } = setupActions();
    const pending = pasteImageInput(image, actions);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await changeLanguage("ja");
    storage.resolve({ src: "assets/試写 (1)&x.png" });
    await expect(pending).rejects.toMatchObject({
      message: "画像を挿入できませんでした。ファイルは assets/試写 (1)&x.png に保存されています。",
    });
  });

  it("preserves a storage failure without reporting a saved path", async () => {
    const { actions, insertion } = setupActions();
    const failure = new Error("Image storage failed.");
    await expect(
      pasteImageInput(image, {
        ...actions,
        storageProvider: {
          async save() {
            throw failure;
          },
        },
      }),
    ).rejects.toBe(failure);
    expect(insertion).not.toHaveBeenCalled();
  });
});
