import { createDocumentState } from "@md-editor/core";
import { expect, it, vi } from "vitest";
import type { DraftRevision, RecoveryDraft } from "../../../src/desktop/session-adapter";

const storage = vi.hoisted(() => ({ checkpoint: vi.fn(), retire: vi.fn(), release: vi.fn() }));
vi.mock("../../../src/desktop/session-adapter", () => ({
  createDesktopRecoveryStorage: () => storage,
}));
vi.mock("../../../src/desktop/document-protection", () => ({
  setDraftProtection: async () => true,
}));

import {
  checkpointDraft,
  trackDraftProtection,
  awaitDraftRetirement,
} from "../../../src/app/controller/document-recovery";

it("waits for a first issued checkpoint before retiring undo, preserving a later edit", async () => {
  const firstWrite = Promise.withResolvers<boolean>();
  const published = new Map<number, RecoveryDraft>();
  const events: string[] = [];
  storage.checkpoint.mockImplementation(async (draft: RecoveryDraft) => {
    if (draft.markdown === "initial edit") await firstWrite.promise;
    published.set(draft.revision, draft);
    events.push(draft.markdown);
    return true;
  });
  storage.retire.mockImplementation(async (receipt: DraftRevision) => {
    events.push("retire initial edit");
    for (const revision of published.keys()) {
      if (revision <= receipt.revision) published.delete(revision);
    }
    return true;
  });
  const document = createDocumentState({ markdown: "disk", filePath: "/disk.md" });
  const edit = (markdown: string, sequence: number) =>
    document.applyEditorChange(markdown, { kind: "renderer", clientId: "editor", sequence });
  edit("initial edit", 1);
  const dirty = document.getSnapshot();
  const pending = checkpointDraft(dirty, null, true).catch((error: unknown) => error);
  edit("disk", 2);
  const cleaned = document.getSnapshot();
  trackDraftProtection(cleaned, dirty);
  const readyToExit = vi.fn();
  const close = awaitDraftRetirement(cleaned).then(readyToExit);
  await Promise.resolve();
  expect(storage.retire).not.toHaveBeenCalled();
  expect(readyToExit).not.toHaveBeenCalled();
  edit("later edit", 3);
  const newer = await checkpointDraft(document.getSnapshot(), null, true);
  expect(newer).not.toBeNull();
  firstWrite.resolve(true);
  await close;
  expect(readyToExit).toHaveBeenCalledOnce();
  expect(await pending).toBeInstanceOf(Error);
  await vi.waitFor(() => expect(storage.retire).toHaveBeenCalledOnce());
  expect(events).toEqual(["later edit", "initial edit", "retire initial edit"]);
  expect([...published.values()].map(({ markdown }) => markdown)).toEqual(["later edit"]);
});
