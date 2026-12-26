import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createDocumentState,
  executeDocumentSave,
  type SaveDestination,
  type SaveOutcome,
  type SaveWarning,
} from "../src/index.ts";

const current = { kind: "current-path", path: "/doc.md", expectedVersion: "host-v1" } as const;

const committed: SaveOutcome = {
  status: "succeeded",
  commit: "committed",
  filePath: "/doc.md",
  version: "sha256:committed",
  warnings: [],
};

describe("document save use case", () => {
  it("accepts host warning codes without changing the commit result", async () => {
    expectTypeOf<Parameters<typeof executeDocumentSave>[2]>().toEqualTypeOf<SaveDestination>();
    expectTypeOf<SaveWarning["code"]>().toEqualTypeOf<string>();
    const document = createDocumentState({ markdown: "draft", filePath: "/doc.md" });
    const warning = { code: "host-metadata-unavailable", message: "Metadata unavailable" };
    const execution = await executeDocumentSave(
      document,
      () => ({
        ...committed,
        commit: "committed-with-warning",
        warnings: [warning],
      }),
      { kind: "prompt" },
    );
    expect(execution.checkpoint.destination).toEqual({ kind: "prompt" });
    expect(execution.outcome).toMatchObject({ warnings: [warning] });
  });

  it.each([undefined, false, true, { kind: "current-path" }])(
    "rejects invalid destination %j before submitting any write",
    async (destination) => {
      const document = createDocumentState({ markdown: "text", filePath: "/doc.md" });
      const save = vi.fn(() => committed);
      // JavaScript callers can still supply a removed signature at runtime.
      await expect(
        executeDocumentSave(document, save, destination as SaveDestination),
      ).rejects.toThrow(TypeError);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it("identifies an uncertain write by the frozen path even if the host reuses its input", async () => {
    const document = createDocumentState({ markdown: "draft", filePath: "/doc.md" });
    const destination = { ...current, path: "/doc.md" };
    const pending = executeDocumentSave(
      document,
      async () => {
        throw new Error("transport-lost");
      },
      destination,
    );
    destination.path = "/unrelated.md";
    const execution = await pending;
    expect(execution.checkpoint.destination).toEqual(current);
    expect(execution.outcome).toMatchObject({ status: "indeterminate", candidatePath: "/doc.md" });
  });

  it("submits the normalized checkpoint synchronously and preserves edits made during saving", async () => {
    const document = createDocumentState({
      markdown: "first\r\n",
      savedMarkdown: "",
      filePath: "/doc.md",
    });
    let finish!: (outcome: SaveOutcome) => void;
    const save = vi.fn(
      () =>
        new Promise<SaveOutcome>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = executeDocumentSave(document, save, current);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ markdownLf: "first\n", sequence: 1, destination: current }),
    );
    document.applyEditorChange("later\n", { kind: "renderer", clientId: "test", sequence: 1 });
    finish(committed);
    await pending;
    expect(document.getSnapshot()).toMatchObject({
      markdown: "later\n",
      savedMarkdown: "first\n",
      isDirty: true,
    });
  });

  it.each(["sync", "async"])("settles a %s adapter exception conservatively", async (kind) => {
    const document = createDocumentState({
      markdown: "text",
      savedMarkdown: "",
      filePath: "/doc.md",
    });
    const settle = vi.spyOn(document, "settleSave");
    const execution = await executeDocumentSave(
      document,
      () => {
        if (kind === "sync") throw new Error("transport-lost");
        return Promise.reject(new Error("transport-lost"));
      },
      current,
    );
    expect(settle).toHaveBeenCalledOnce();
    expect(execution.outcome).toMatchObject({
      status: "indeterminate",
      commit: "unknown",
      errorCode: "transport-lost",
      candidatePath: current.path,
    });
    expect(document.getSnapshot().persistenceStatus.kind).toBe("verification-required");
  });

  it("does not apply an old save to a replacement document", async () => {
    const document = createDocumentState({ markdown: "old", filePath: "/doc.md" });
    let finish!: (outcome: SaveOutcome) => void;
    const pending = executeDocumentSave(
      document,
      () =>
        new Promise<SaveOutcome>((resolve) => {
          finish = resolve;
        }),
      current,
    );
    document.replaceDocument(
      { markdown: "new", filePath: "/new.md" },
      { kind: "command", commandId: "file.open" },
    );
    finish(committed);
    expect((await pending).settlement.status).toBe("stale-generation");
    expect(document.getSnapshot()).toMatchObject({ markdown: "new", filePath: "/new.md" });
  });

  it("does not guess the destination when a save-as adapter throws", async () => {
    const document = createDocumentState({ markdown: "text", filePath: "/old.md" });
    const execution = await executeDocumentSave(
      document,
      () => {
        throw new Error("transport-lost");
      },
      { kind: "prompt", suggestedPath: "/copy.md" },
    );
    expect(execution.checkpoint.destination).toEqual({
      kind: "prompt",
      suggestedPath: "/copy.md",
    });
    expect(execution.outcome.status).toBe("indeterminate");
    expect(execution.outcome).not.toHaveProperty("candidatePath");
  });
});
