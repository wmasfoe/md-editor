import { createDocumentState } from "@md-editor/core";
import { describe, expect, it } from "vitest";
import { createDocumentEditLock } from "../../../src/app/runtime/document-edit-lock";

const open = { kind: "command", commandId: "file.open" } as const;
const TYPE = { kind: "renderer", clientId: "test", sequence: 1 } as const;

function setup(path: string | null = "/ws/one.md") {
  const lock = createDocumentEditLock();
  const doc = createDocumentState({
    filePath: path,
    markdown: "original",
    getEditSignal: lock.documentSignal,
  });
  lock.track(doc);
  return { lock, doc };
}

describe("desktop document edit lock", () => {
  it("invalidates old edits without mutating the draft snapshot, and allows disk reconciliation", () => {
    const { lock, doc } = setup();
    const snapshot = doc.getSnapshot();
    const before = doc.getEditSignal?.();
    expect(lock.setLocked(snapshot, true)).toBe(true);
    expect(before?.aborted).toBe(true);
    expect(doc.applyEditorChange("refused", TYPE)).toMatchObject({ status: "busy" });
    expect(
      doc.reserveExternalEdit({
        operationId: "edit",
        expectedGeneration: 1,
        expectedContentRevision: 0,
      }),
    ).toMatchObject({ status: "busy" });
    expect(doc.getSnapshot()).toBe(snapshot);
    expect(
      doc.reconcileExternalContent(
        { expectedGeneration: 1, expectedContentRevision: 0, markdown: "from disk" },
        open,
      ).status,
    ).toBe("applied");
    expect(lock.setLocked(doc.getSnapshot(), false)).toBe(true);
    expect(before?.aborted).toBe(true);
    expect(doc.applyEditorChange("allowed", TYPE).status).toBe("applied");
  });

  it("follows an untitled save, switching, case-insensitive drive paths and tree renames", () => {
    const { lock, doc } = setup(null);
    let snapshot = doc.getSnapshot();
    lock.setLocked(snapshot, true);
    doc.setDocumentPath({
      filePath: "C:/notes/one.md",
      expectedGeneration: snapshot.documentGeneration,
      expectedStateRevision: snapshot.stateRevision,
      origin: open,
    });
    expect(doc.getEditSignal?.()?.aborted).toBe(true);
    doc.replaceDocument({ markdown: "new" }, open);
    expect(doc.getEditSignal?.()?.aborted).toBe(false);
    lock.followTreeMove("C:/NOTES", "C:/archive");
    doc.replaceDocument({ filePath: "c:/archive/ONE.md", markdown: "original" }, open);
    expect(doc.getEditSignal?.()?.aborted).toBe(true);
    snapshot = doc.getSnapshot();
    expect(lock.setLocked(snapshot, false)).toBe(true);
    expect(setup(snapshot.filePath).doc.getEditSignal?.()?.aborted).toBe(false);
  });

  it("refuses to claim a lock while the same target has an unsettled native write", () => {
    const { lock, doc } = setup();
    const target = { path: "/ws/one.md", signal: lock.fileSignal("/ws/one.md") };
    const release = lock.beginNativeWrite([target]);
    expect(release).toBeTypeOf("function");
    expect(lock.setLocked(doc.getSnapshot(), true)).toBe(false);
    expect(doc.getEditSignal?.()?.aborted).toBe(false);
    release?.();
    expect(lock.setLocked(doc.getSnapshot(), true)).toBe(true);
    expect(lock.setLocked(doc.getSnapshot(), false)).toBe(true);
    expect(lock.beginNativeWrite([target])).toBeNull();
  });
});

it("isolates POSIX backslashes and case while sharing Windows drive and UNC tickets", () => {
  const lock = createDocumentEditLock();
  expect(lock.fileSignal("/fixtures/a\\b.md")).not.toBe(lock.fileSignal("/fixtures/a/b.md"));
  expect(lock.fileSignal("/fixtures/A.md")).not.toBe(lock.fileSignal("/fixtures/a.md"));
  expect(lock.fileSignal("C:/Notes/A.md")).toBe(lock.fileSignal("c:\\notes\\a.md"));
  expect(lock.fileSignal("//server/share/A.md")).toBe(
    lock.fileSignal("\\\\?\\UNC\\Server\\Share\\a.md"),
  );
});

it("reads the recorded source lock without retaining a transient write ticket", () => {
  const lock = createDocumentEditLock();
  const path = "C:/Notes/A.md";
  const spelling = "c:\\notes\\a.md";
  expect(lock.isFileLocked(spelling)).toBe(false);
  const ticket = lock.captureWrite(path);
  expect(lock.isFileLocked(spelling)).toBe(false);
  ticket.release();
  const fresh = lock.captureWrite(path);
  expect(fresh.signal).not.toBe(ticket.signal);
  fresh.release();
  expect(lock.getVersion()).toBe(0);

  lock.setLocked({ filePath: path, documentGeneration: 1 }, true);
  expect(lock.isFileLocked(spelling)).toBe(true);
  expect(lock.isFileLocked("C:/Notes/B.md")).toBe(false);
  lock.setLocked({ filePath: path, documentGeneration: 1 }, false);
  expect(lock.isFileLocked(spelling)).toBe(false);
});

it("releases unmodified transient admission records and fences lock cycles per target", () => {
  const { lock, doc } = setup("/ws/a.md");
  const a = lock.captureWrite("/ws/a.md");
  const b = lock.captureWrite("/ws/b.md");
  const epoch = lock.getPathEpoch();
  lock.setLocked(doc.getSnapshot(), true);
  lock.setLocked(doc.getSnapshot(), false);
  expect(a.signal.aborted).toBe(true);
  expect(lock.pathChangedSince("/ws/a.md", epoch)).toBe(true);
  expect(lock.pathChangedSince("/ws/b.md", epoch)).toBe(false);
  b.release();
  expect(lock.captureWrite("/ws/b.md").signal).not.toBe(b.signal);
  a.release();
});
