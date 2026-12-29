import { describe, expect, it, vi } from "vitest";
import { createDocumentState } from "../src";

describe("DocumentState edit signal protection", () => {
  it("returns undefined from getEditSignal when omitted by the host", () => {
    const document = createDocumentState({ markdown: "Initial" });
    expect(document.getEditSignal?.()).toBeUndefined();
  });

  it("blocks local and external edits with busy while the host signal is aborted", () => {
    let controller = new AbortController();
    const document = createDocumentState({
      markdown: "Initial",
      savedMarkdown: "Initial",
      filePath: "/docs/note.md",
      getEditSignal: () => controller.signal,
    });
    const onSnapshot = vi.fn();
    const onTransition = vi.fn();
    document.subscribeSnapshot(onSnapshot);
    document.subscribeTransitions(onTransition);

    controller.abort();
    expect(document.getEditSignal?.()).toBe(controller.signal);

    const local = document.applyEditorChange("Mutated", {
      kind: "renderer",
      clientId: "test",
      sequence: 1,
    });
    expect(local).toEqual({ status: "busy", activeOperationId: "document-read-only" });

    const snapshot = document.getSnapshot();
    const reserved = document.reserveExternalEdit({
      operationId: "ext:1",
      expectedGeneration: snapshot.documentGeneration,
      expectedContentRevision: snapshot.contentRevision,
    });
    expect(reserved).toEqual({ status: "busy", activeOperationId: "document-read-only" });

    // Read-only protection also takes precedence over stale revision checks.
    const staleReserved = document.reserveExternalEdit({
      operationId: "ext:stale",
      expectedGeneration: snapshot.documentGeneration + 99,
      expectedContentRevision: snapshot.contentRevision + 99,
    });
    expect(staleReserved).toEqual({ status: "busy", activeOperationId: "document-read-only" });

    expect(document.getSnapshot().markdown).toBe("Initial");
    expect(onSnapshot).not.toHaveBeenCalled();
    expect(onTransition).not.toHaveBeenCalled();

    // Unlocking with a fresh non-aborted signal re-enables edits without bumping generation.
    controller = new AbortController();
    const afterUnlock = document.applyEditorChange("Unlocked edit", {
      kind: "renderer",
      clientId: "test",
      sequence: 2,
    });
    expect(afterUnlock.status).toBe("applied");
    expect(document.getSnapshot()).toMatchObject({
      markdown: "Unlocked edit",
      documentGeneration: snapshot.documentGeneration,
      contentRevision: snapshot.contentRevision + 1,
    });
  });

  it("still permits document replacement, external reconciliation, and save settlement while locked", () => {
    const locked = new AbortController();
    locked.abort();
    const document = createDocumentState({
      markdown: "Edited",
      savedMarkdown: "Disk",
      filePath: "/docs/note.md",
      getEditSignal: () => locked.signal,
    });

    // Save checkpoints and settlement remain allowed while locked.
    const checkpoint = document.beginSave({
      kind: "current-path",
      path: "/docs/note.md",
      expectedVersion: "v1",
    });
    const settled = document.settleSave(checkpoint, {
      status: "succeeded",
      commit: "committed",
      filePath: "/docs/note.md",
      version: "v2",
      warnings: [],
    });
    expect(settled.status).toBe("applied");
    expect(document.getSnapshot().isDirty).toBe(false);

    // External content reconciliation still succeeds while read-only protection is active.
    const beforeReconcile = document.getSnapshot();
    const reconciled = document.reconcileExternalContent(
      {
        markdown: "Reconciled from disk",
        savedMarkdown: "Reconciled from disk",
        expectedGeneration: beforeReconcile.documentGeneration,
        expectedContentRevision: beforeReconcile.contentRevision,
      },
      { kind: "command", commandId: "disk.reconcile" },
    );
    expect(reconciled.status).toBe("applied");
    expect(document.getSnapshot()).toMatchObject({
      markdown: "Reconciled from disk",
      documentGeneration: beforeReconcile.documentGeneration,
    });

    // Document replacement still succeeds while read-only protection is active.
    const replaced = document.replaceDocument(
      {
        markdown: "Replaced from disk",
        savedMarkdown: "Replaced from disk",
        filePath: "/docs/note.md",
        replaceIntent: "same",
      },
      { kind: "command", commandId: "disk.replace" },
    );
    expect(replaced.status).toBe("applied");
    expect(document.getSnapshot().markdown).toBe("Replaced from disk");
  });
});
