import { describe, expect, it } from "vitest";
import {
  DOCUMENT_CHANGED_EVENT,
  listenToDocumentChanged,
} from "../src/desktop/document-watcher-events";
import {
  readDocumentDiskSnapshot,
  unwatchDocument,
  watchDocument,
} from "../src/desktop/file-adapter";

describe("active document watcher wiring", () => {
  it("uses the native event name and registers no listener outside Tauri", () => {
    expect(DOCUMENT_CHANGED_EVENT).toBe("md-editor-document-changed");
    expect(listenToDocumentChanged(() => {})).toBeUndefined();
  });

  it("treats watch/unwatch as no-ops outside Tauri instead of throwing", async () => {
    await expect(watchDocument("/notes/post.md")).resolves.toBeUndefined();
    await expect(unwatchDocument()).resolves.toBeUndefined();
  });

  it("refuses to read disk state outside the desktop runtime", async () => {
    // 普通 web 构建没有原生读盘能力：必须显式失败，而不是返回伪造的基线。
    await expect(readDocumentDiskSnapshot("/notes/post.md")).rejects.toThrow(/Tauri/u);
  });
});
