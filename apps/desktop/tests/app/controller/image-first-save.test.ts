import { createDocumentState, executeDocumentSave } from "@md-editor/core";
import { describe, expect, it } from "vitest";
import {
  isImageFirstSaveCurrent,
  ownImageFirstSavePath,
} from "../../../src/app/controller/image-first-save";

const path = "/fixtures/draft.md";
const committed = {
  status: "succeeded",
  commit: "committed",
  filePath: path,
  warnings: [],
} as const;
const destination = { kind: "prompt" } as const;

function startDraft() {
  const document = createDocumentState({ markdown: "draft", savedMarkdown: "" });
  const request = {
    ...document.getSnapshot(),
    clientId: "test",
    editSignal: undefined,
    lockVersion: 0,
    workspaceSession: 0,
  };
  return { document, request };
}

describe("image first save ownership", () => {
  it("requires the original checkpoint to remain the verified document identity", async () => {
    const { document, request } = startDraft();
    const execution = await executeDocumentSave(document, () => committed, destination);
    const { id, sequence } = execution.checkpoint;
    expect(ownImageFirstSavePath(request, execution, document.getSnapshot())).toBe(path);
    expect(isImageFirstSaveCurrent(request, document.getSnapshot(), id, sequence + 1, path)).toBe(
      false,
    );

    document.replaceDocument(
      { markdown: "draft", filePath: path },
      { kind: "command", commandId: "test.open" },
    );
    expect(isImageFirstSaveCurrent(request, document.getSnapshot(), id, sequence, path)).toBe(
      false,
    );
  });

  it("rejects a successful checkpoint deferred then promoted by a cancelled save", async () => {
    const { document, request } = startDraft();
    const first = executeDocumentSave(document, () => committed, destination);
    const second = executeDocumentSave(
      document,
      () => ({
        status: "cancelled",
        commit: "not-committed",
        phase: "dialog",
        reason: "dialog-cancelled",
      }),
      destination,
    );
    const deferred = await first;
    const promoted = await second;
    expect(deferred.settlement.status).toBe("deferred");
    expect(promoted.settlement.status).toBe("promoted");
    expect(document.getSnapshot().filePath).toBe(path);
    expect(ownImageFirstSavePath(request, deferred, document.getSnapshot())).toBeNull();
    expect(ownImageFirstSavePath(request, promoted, document.getSnapshot())).toBeNull();
  });
});
