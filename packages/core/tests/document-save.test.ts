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

  it.each([
    undefined,
    false,
    true,
    { kind: "current-path" },
    { ...current, expectedVersion: 42 },
    { kind: "prompt", suggestedPath: null },
  ])("rejects invalid destination %j before submitting any write", async (destination) => {
    const document = createDocumentState({ markdown: "text", filePath: "/doc.md" });
    const save = vi.fn(() => committed);
    // JavaScript callers can still supply a removed signature at runtime.
    await expect(
      executeDocumentSave(document, save, destination as SaveDestination),
    ).rejects.toThrow(TypeError);
    expect(save).not.toHaveBeenCalled();
    expect(document.beginSave({ kind: "prompt" }).sequence).toBe(1);
  });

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

describe("save destination capture", () => {
  it("reads prototype getters once and preserves a version conflict on a dirty document", async () => {
    const document = createDocumentState({
      markdown: "draft",
      savedMarkdown: "old",
      filePath: current.path,
    });
    const before = document.getSnapshot();
    const reads: string[] = [];
    class Destination {
      get kind() {
        reads.push("kind");
        return "current-path" as const;
      }
      get path() {
        reads.push("path");
        return current.path;
      }
      get expectedVersion() {
        reads.push("expectedVersion");
        return current.expectedVersion;
      }
    }
    const result = await executeDocumentSave(
      document,
      ({ destination }) => {
        // A port without a token would overwrite the newer disk contents.
        if (
          destination.kind === "current-path" &&
          destination.expectedVersion !== undefined &&
          destination.expectedVersion !== "host-v2"
        ) {
          return {
            status: "conflict",
            commit: "not-committed",
            reason: "target-changed",
            filePath: destination.path,
          };
        }
        return committed;
      },
      new Destination(),
    );
    expect(result.outcome.status).toBe("conflict");
    expect(result.settlement.status).toBe("settled-no-state-change");
    expect(document.getSnapshot()).toBe(before);
    expect(reads).toEqual(["kind", "path", "expectedVersion"]);
    expect(result.checkpoint.destination).toStrictEqual(current);
    expect(Object.isFrozen(result.checkpoint.destination)).toBe(true);
  });

  it.each([null, "/different.md"])(
    "keeps direct checkpoint targets independent of path metadata (%s)",
    (filePath) => {
      const document = createDocumentState({ filePath });
      const version = vi.fn(() => current.expectedVersion);
      const destination = Object.defineProperty(
        { kind: current.kind, path: current.path },
        "expectedVersion",
        {
          get: version,
          enumerable: false,
        },
      );
      const checkpoint = document.beginSave(destination);
      expect(checkpoint.destination).toStrictEqual(current);
      expect(Object.isFrozen(checkpoint.destination)).toBe(true);
      expect(version).toHaveBeenCalledOnce();
    },
  );

  it.each([null, "/doc.md"])(
    "allows Save As from %s and reads only prompt fields",
    async (filePath) => {
      const document = createDocumentState({ markdown: "draft", savedMarkdown: "", filePath });
      const suggestion = vi.fn(() => "/copy.md");
      const destination = Object.defineProperty(
        {
          kind: "prompt" as const,
          get path() {
            throw new Error("not a prompt field");
          },
        },
        "suggestedPath",
        { get: suggestion },
      );
      const result = await executeDocumentSave(
        document,
        () => ({ ...committed, filePath: "/chosen.md" }),
        destination,
      );
      expect(result.previousPath).toBe(filePath);
      expect(result.checkpoint.destination).toStrictEqual({
        kind: "prompt",
        suggestedPath: "/copy.md",
      });
      expect(Object.isFrozen(result.checkpoint.destination)).toBe(true);
      expect(suggestion).toHaveBeenCalledOnce();
      expect(document.getSnapshot()).toMatchObject({ filePath: "/chosen.md", isDirty: false });
    },
  );

  it.each([null, "/b.md", "/DOC.md"])(
    "rejects a cached target after opening %s without reserving a sequence",
    async (filePath) => {
      const document = createDocumentState({ markdown: "A", filePath: current.path });
      const save = vi.fn(() => committed);
      document.replaceDocument(
        { markdown: "B", savedMarkdown: "", filePath },
        { kind: "command", commandId: "file.open" },
      );
      const before = document.getSnapshot();
      await expect(executeDocumentSave(document, save, current)).rejects.toThrow(TypeError);
      expect(save).not.toHaveBeenCalled();
      expect(document.getSnapshot()).toBe(before);
      expect(document.beginSave({ kind: "prompt" }).sequence).toBe(1);
    },
  );

  it.each(["current-path", "prompt"] as const)(
    "rejects same-path replacement while reading %s fields",
    async (kind) => {
      const document = createDocumentState({ markdown: "A", filePath: current.path });
      const save = vi.fn(() => committed);
      const replace = () => {
        document.replaceDocument(
          { markdown: "B", savedMarkdown: "", filePath: current.path },
          { kind: "command", commandId: "file.open" },
        );
        return "input";
      };
      const destination =
        kind === "current-path"
          ? {
              kind,
              path: current.path,
              get expectedVersion() {
                return replace();
              },
            }
          : {
              kind,
              get suggestedPath() {
                return replace();
              },
            };
      await expect(executeDocumentSave(document, save, destination)).rejects.toThrow(
        "The document changed while reading the save destination.",
      );
      expect(save).not.toHaveBeenCalled();
      expect(document.getSnapshot()).toMatchObject({
        filePath: current.path,
        markdown: "B",
        savedMarkdown: "",
        isDirty: true,
        documentGeneration: 2,
      });
      expect(document.beginSave({ kind: "prompt" }).sequence).toBe(1);
    },
  );

  it("checks the latest path even if a getter renames the same document", async () => {
    const document = createDocumentState({
      markdown: "draft",
      savedMarkdown: "",
      filePath: current.path,
    });
    const save = vi.fn(() => committed);
    const destination = {
      ...current,
      get expectedVersion() {
        document.setDocumentPath({
          filePath: "/new.md",
          expectedGeneration: 1,
          expectedStateRevision: 0,
          origin: { kind: "command", commandId: "file.rename" },
        });
        return current.expectedVersion;
      },
    };
    await expect(executeDocumentSave(document, save, destination)).rejects.toThrow(TypeError);
    expect(save).not.toHaveBeenCalled();
    expect(document.getSnapshot()).toMatchObject({ filePath: "/new.md", isDirty: true });
    expect(document.beginSave({ kind: "prompt" }).sequence).toBe(1);
  });

  it("keeps the later save authoritative when the earlier write settles last", async () => {
    const document = createDocumentState({ markdown: "first", filePath: current.path });
    let finish!: (outcome: SaveOutcome) => void;
    const first = executeDocumentSave(
      document,
      () =>
        new Promise<SaveOutcome>((resolve) => {
          finish = resolve;
        }),
      current,
    );
    document.applyEditorChange("second", { kind: "renderer", clientId: "test", sequence: 1 });
    const second = await executeDocumentSave(document, () => committed, current);
    expect(second.settlement.status).toBe("applied");
    finish(committed);
    expect((await first).settlement).toEqual({ status: "superseded", authoritativeSequence: 2 });
    expect(document.getSnapshot()).toMatchObject({
      filePath: current.path,
      savedMarkdown: "second",
      isDirty: false,
    });
  });
});

describe("direct save checkpoint capture", () => {
  it("does not allocate a sequence if a version getter switches the document", () => {
    const document = createDocumentState({ markdown: "A", filePath: current.path });
    const destination = {
      ...current,
      get expectedVersion() {
        document.replaceDocument(
          { markdown: "B", savedMarkdown: "", filePath: "/b.md" },
          { kind: "command", commandId: "file.open" },
        );
        return current.expectedVersion;
      },
    };
    expect(() => document.beginSave(destination)).toThrow(
      "Document changed or became busy during save capture.",
    );
    expect(document.beginSave({ kind: "prompt" })).toMatchObject({
      sequence: 1,
      documentGeneration: 2,
      markdownLf: "B",
    });
  });
});
