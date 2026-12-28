import { describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { resolveDiscardDecision } from "../../../src/app/controller/discard-decision";

function fixture() {
  const document = createDocumentState({
    markdown: "draft",
    savedMarkdown: "disk",
    filePath: "/a.md",
  });
  return { document, snapshot: document.getSnapshot };
}

const unsuccessfulSave = async () => false;

describe("discard decisions", () => {
  it("distinguishes a clean document and each explicit user choice", async () => {
    const { snapshot } = fixture();
    const clean = createDocumentState({ markdown: "saved", filePath: "/a.md" });
    const save = unsuccessfulSave;
    expect(
      await resolveDiscardDecision({
        snapshot: clean.getSnapshot,
        confirm: async () => "cancel",
        save,
      }),
    ).toMatchObject({ kind: "clean" });
    expect(
      await resolveDiscardDecision({ snapshot, confirm: async () => "cancel", save }),
    ).toMatchObject({ kind: "cancelled" });
    expect(
      await resolveDiscardDecision({ snapshot, confirm: async () => "secondary", save }),
    ).toMatchObject({ kind: "discarded" });
    expect(
      await resolveDiscardDecision({ snapshot, confirm: async () => "confirm", save }),
    ).toMatchObject({ kind: "failed" });
  });

  it("rejects a stale decision if the document changes while the dialog is open", async () => {
    const { document, snapshot } = fixture();
    expect(
      await resolveDiscardDecision({
        snapshot,
        confirm: async () => {
          document.replaceDocument(
            { markdown: "other", filePath: "/b.md" },
            { kind: "command", commandId: "test" },
          );
          return "secondary";
        },
        save: async () => true,
      }),
    ).toMatchObject({ kind: "failed" });
  });

  it("never saves a confirmation whose navigation was superseded", async () => {
    const { snapshot } = fixture();
    let current = true;
    const save = vi.fn(async () => true);
    const decision = await resolveDiscardDecision({
      snapshot,
      confirm: async () => {
        current = false;
        return "confirm";
      },
      save,
      isCurrent: () => current,
    });
    expect(decision.kind).toBe("cancelled");
    expect(save).not.toHaveBeenCalled();
  });

  it("does not claim success when the save reports success but the draft remains dirty", async () => {
    const { snapshot } = fixture();
    expect(
      await resolveDiscardDecision({
        snapshot,
        confirm: async () => "confirm",
        save: async () => true,
      }),
    ).toMatchObject({ kind: "failed" });
  });

  it("accepts a verified save and rejects an edit made during saving", async () => {
    const { snapshot } = fixture();
    const before = snapshot();
    let current = before;
    const save = async () => {
      current = {
        ...before,
        isDirty: false,
        filePath: "/saved.md",
        persistenceStatus: { kind: "verified" },
      };
      return true;
    };
    expect(
      await resolveDiscardDecision({
        snapshot: () => current,
        confirm: async () => "confirm",
        save,
      }),
    ).toMatchObject({ kind: "saved" });
    current = before;
    expect(
      await resolveDiscardDecision({
        snapshot: () => current,
        confirm: async () => "confirm",
        save: async () => {
          current = {
            ...before,
            isDirty: false,
            contentRevision: before.contentRevision + 1,
            persistenceStatus: { kind: "verified" },
          };
          return true;
        },
      }),
    ).toMatchObject({ kind: "failed" });
  });
});
