import { createDocumentState } from "@md-editor/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));

import {
  checkpointDraft,
  confirmDraftRevision,
  discardRecoverableRevision,
  draftInstance,
  findRecoverableRevision,
} from "../src/app/controller/document-recovery";
import { adoptOpenedDocument } from "../src/app/controller/document-disk-sync";

const document = createDocumentState();
function open(markdown: string, filePath: string | null) {
  document.replaceDocument(
    { markdown, savedMarkdown: "disk", filePath },
    { kind: "command", commandId: "test.open" },
  );
  return document.getSnapshot();
}

describe("desktop draft checkpoints", () => {
  it("checkpoints a verification-required save as a detached recovery draft", async () => {
    open("unsaved", "/notes/pending.md");
    adoptOpenedDocument({ filePath: "/notes/pending.md", markdown: "disk", version: "known" });
    const checkpoint = document.beginSave({ kind: "current-path", path: "/notes/pending.md" });
    document.settleSave(checkpoint, {
      status: "indeterminate",
      commit: "unknown",
      errorCode: "lost-response",
      verificationRequired: true,
    });
    const draft = await checkpointDraft(document.getSnapshot(), 0, true);
    expect(await findRecoverableRevision(draft!)).toMatchObject({
      baselineVersion: null,
      markdown: "unsaved",
    });
  });

  it("distinguishes a missing caret, a zero caret, and an empty draft", async () => {
    const source = await checkpointDraft(open("draft", null), null, true);
    const blank = await checkpointDraft(open("", null), 0, true);
    expect(source?.documentId).not.toBe(blank?.documentId);
    expect(await findRecoverableRevision(source!)).toMatchObject({
      markdown: "draft",
      cursorOffset: null,
    });
    expect(await findRecoverableRevision(blank!)).toMatchObject({ markdown: "", cursorOffset: 0 });
  });

  it("updates the recoverable caret without changing the document revision", async () => {
    const snapshot = open("draft text", "/caret.md");
    const initial = await checkpointDraft(snapshot, 0, true);
    expect(initial).not.toBeNull();
    expect(await checkpointDraft(snapshot, 6, true)).toEqual(initial);
    expect(await checkpointDraft(snapshot, null, true, true)).toEqual(initial);
    expect(await findRecoverableRevision(initial!)).toMatchObject({
      markdown: "draft text",
      cursorOffset: 6,
    });
    expect(await checkpointDraft(snapshot, 0, true, true)).toEqual(initial);
    expect(await findRecoverableRevision(initial!)).toMatchObject({ cursorOffset: 0 });
  });

  it("retires only the captured document and revision after a save", async () => {
    const before = open("first draft", "/one.md");
    const instance = draftInstance(before);
    const first = await checkpointDraft(before, 0, true);
    expect(await checkpointDraft(before, 0, true)).toEqual(first);
    document.applyEditorChange("new draft", {
      kind: "renderer",
      clientId: "draft-test",
      sequence: 1,
    });
    const edited = document.getSnapshot();
    const second = await checkpointDraft(edited, 0, true);
    const other = await checkpointDraft(open("other instance", "/one.md"), 0, true);
    await confirmDraftRevision(instance, before.stateRevision);
    expect(await findRecoverableRevision(first!)).toBeNull();
    expect(await findRecoverableRevision(second!)).toMatchObject({ markdown: "new draft" });
    expect(await findRecoverableRevision(other!)).toMatchObject({ markdown: "other instance" });
    expect(await discardRecoverableRevision(first!)).toBe(false);
  });
});
