// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), generation: 7 }));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: mocks.invoke }));
vi.mock("../../src/desktop/editor-window-generation", () => ({
  getEditorWindowGeneration: async () => mocks.generation,
}));

import {
  createDesktopHistoryStorageAdapter,
  createDesktopRecoveryStorage,
} from "../../src/desktop/session-adapter";

const draft = {
  version: 2 as const,
  documentId: "0167efff-621c-495f-9182-756de59c4cc4",
  revision: 3,
  filePath: "/notes/a.md",
  baselineVersion: "v1",
  markdown: "draft",
  cursorOffset: 2,
  modifiedAt: 1,
  legacy: false,
};

beforeEach(() => {
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.generation = 7;
});

describe("desktop session adapter generation binding", () => {
  it("binds recovery mutations to the current page generation", async () => {
    const storage = createDesktopRecoveryStorage();
    await storage.checkpoint(draft, 2);
    await storage.retire({ documentId: draft.documentId, revision: 3 }, false);
    await storage.verify({ documentId: draft.documentId, revision: 3 }, "draft");
    await storage.release(draft.documentId);
    expect(mocks.invoke.mock.calls).toEqual([
      ["checkpoint_recovery_draft", { generation: 7, draft, cursorSequence: 2 }],
      [
        "retire_recovery_draft",
        { generation: 7, documentId: draft.documentId, revision: 3, exact: false },
      ],
      [
        "verify_recovery_draft",
        { generation: 7, documentId: draft.documentId, revision: 3, markdown: "draft" },
      ],
      ["release_recovery_draft", { generation: 7, documentId: draft.documentId }],
    ]);
  });

  it("binds history writes to the current page generation", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "load_history_index_versioned") return { index: null, version: "v1" };
      if (command === "compare_and_swap_history_index") return true;
      return undefined;
    });
    const adapter = createDesktopHistoryStorageAdapter();
    await adapter.saveSnapshot("/notes/a.md", "snap-1", "bytes");
    await adapter.deleteSnapshot("/notes/a.md", "snap-1");
    await adapter.saveIndex({
      documentPath: "/notes/a.md",
      version: "v1",
      entries: [],
      retired: { retiredSnapshots: [], retiredLegacySnapshots: [] },
    } as never);
    expect(mocks.invoke).toHaveBeenCalledWith("save_history_snapshot", {
      generation: 7,
      documentPath: "/notes/a.md",
      snapshotId: "snap-1",
      content: "bytes",
    });
    expect(mocks.invoke).toHaveBeenCalledWith("delete_history_snapshot", {
      generation: 7,
      documentPath: "/notes/a.md",
      snapshotId: "snap-1",
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      "compare_and_swap_history_index",
      expect.objectContaining({ generation: 7, documentPath: "/notes/a.md" }),
    );
  });
});
