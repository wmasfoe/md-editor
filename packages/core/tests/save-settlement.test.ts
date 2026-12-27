import { describe, expect, it, vi } from "vitest";
import {
  createDocumentState,
  executeDocumentSave,
  isDiscardProtectionRequired,
  type DocumentSaveCheckpoint,
  type DocumentState,
  type ExternalEditReservation,
  type SaveOutcome,
  type SettleSaveResult,
} from "../src/index.ts";

const prompt = { kind: "prompt" } as const;
const target = { kind: "current-path", path: "/a.md", expectedVersion: "base-v1" } as const;
const cancel = {
  status: "cancelled",
  commit: "not-committed",
  phase: "dialog",
  reason: "dialog-cancelled",
} as const;
const success = (filePath: string) =>
  ({
    status: "succeeded",
    commit: "committed",
    filePath,
    warnings: [],
    version: "updated-v2",
  }) as const;
const unknown = {
  status: "indeterminate",
  commit: "unknown",
  errorCode: "lost",
  verificationRequired: true,
} as const;
const open = { kind: "command", commandId: "file.open" } as const;
function createDraft() {
  return createDocumentState({ markdown: "draft", savedMarkdown: "base", filePath: target.path });
}

function edit(document: DocumentState, markdown: string) {
  document.applyEditorChange(markdown, { kind: "renderer", clientId: "test", sequence: 1 });
}

describe.each(["direct", "execute"])("%s save settlement", (api) => {
  async function settle(
    document: DocumentState,
    input: SaveOutcome | ((cp: DocumentSaveCheckpoint) => SaveOutcome),
  ) {
    const save = typeof input === "function" ? input : () => input;
    if (api === "execute") return executeDocumentSave(document, save, target);
    const checkpoint = document.beginSave(target);
    return { checkpoint, settlement: document.settleSave(checkpoint, save(checkpoint)) };
  }

  it.each(["/b.md", "/a.md"])(
    "cannot promote A on cancelling the replacement at %s",
    async (filePath) => {
      const document = createDraft();
      const events: string[] = [];
      document.subscribeTransitions(({ transition }) => events.push(transition.kind));
      let blocker!: DocumentSaveCheckpoint;
      const result = await settle(document, {
        ...success(target.path),
        get filePath() {
          document.replaceDocument({ markdown: "draft", savedMarkdown: "B base", filePath }, open);
          blocker = document.beginSave(prompt);
          return target.path;
        },
      });
      expect(result.settlement.status).toBe("stale-generation");
      expect(document.settleSave(result.checkpoint, cancel).status).toBe("duplicate");
      expect(document.settleSave(blocker, cancel).status).toBe("settled-no-state-change");
      expect(document.getSnapshot()).toMatchObject({
        filePath,
        markdown: "draft",
        savedMarkdown: "B base",
        isDirty: true,
        persistenceStatus: { kind: "verified", checkpointId: null },
      });
      expect(isDiscardProtectionRequired(document.getSnapshot())).toBe(true);
      expect(events).toEqual(["document-replace"]);
    },
  );

  it("reads a candidate path once before installing the verification barrier", async () => {
    const document = createDraft();
    const read = vi.fn(() => {
      document.replaceDocument({ markdown: "B", savedMarkdown: "B base", filePath: "/b.md" }, open);
      return target.path;
    });
    const outcome = Object.defineProperty({ ...unknown }, "candidatePath", { get: read });
    const result = await settle(document, outcome);
    expect(read).toHaveBeenCalledOnce();
    expect(result.settlement.status).toBe("stale-generation");
    expect(document.getSnapshot()).toMatchObject({
      filePath: "/b.md",
      markdown: "B",
      savedMarkdown: "B base",
      isDirty: true,
      persistenceStatus: { kind: "verified", checkpointId: null },
    });
  });

  it("keeps the cancelling checkpoint as a blocker during a nested earlier success", async () => {
    const document = createDraft();
    const first = document.beginSave(prompt);
    edit(document, "second");
    const second = document.beginSave(prompt);
    let nested!: SettleSaveResult;
    const status = vi.fn(() => {
      nested = document.settleSave(first, success("/first.md"));
      return "cancelled" as const;
    });
    const outcome = Object.defineProperty({ ...cancel }, "status", { get: status });
    let deferred!: SettleSaveResult;
    const result = await settle(document, () => {
      deferred = document.settleSave(second, success("/second.md"));
      return outcome;
    });
    expect(status).toHaveBeenCalledOnce();
    expect(deferred).toEqual({ status: "deferred", blockedBySequence: result.checkpoint.sequence });
    expect(nested).toEqual(deferred);
    expect(result.settlement).toEqual({
      status: "promoted",
      authoritativeCheckpointId: second.id,
      triggeredByCheckpointId: result.checkpoint.id,
    });
    expect(document.getSnapshot()).toMatchObject({
      filePath: "/second.md",
      savedMarkdown: "second",
      isDirty: false,
    });
  });

  it("captures the actual version once and does not apply an old result after same-path reopen", async () => {
    const document = createDraft();
    const version = vi.fn(() => {
      document.replaceDocument(
        { markdown: "B", savedMarkdown: "B base", filePath: target.path },
        open,
      );
      return "v2";
    });
    const outcome = Object.defineProperty({ ...success(target.path) }, "version", { get: version });
    const result = await settle(document, outcome);
    expect(result.settlement.status).toBe("stale-generation");
    expect(result.checkpoint.destination).toEqual(target);
    expect(version).toHaveBeenCalledOnce();
    expect(document.getSnapshot()).toMatchObject({
      markdown: "B",
      savedMarkdown: "B base",
      filePath: target.path,
      isDirty: true,
    });
  });

  it("rejects nested reuse and keeps only the captured path for promotion after more edits", async () => {
    const document = createDraft();
    const poison = vi.fn(() => "cancelled" as const);
    const duplicate = Object.defineProperty({ ...cancel }, "status", { get: poison });
    let nested!: SettleSaveResult;
    let blocker!: DocumentSaveCheckpoint;
    const path = vi.fn(() => "/chosen.md");
    const result = await settle(document, (cp) => {
      blocker = document.beginSave(prompt);
      return {
        ...success(target.path),
        get filePath() {
          nested = document.settleSave(cp, duplicate);
          edit(document, "later");
          return path();
        },
      };
    });
    expect(nested.status).toBe("duplicate");
    expect(poison).not.toHaveBeenCalled();
    expect(result.settlement.status).toBe("deferred");
    path.mockReturnValue("/wrong.md");
    expect(document.settleSave(blocker, cancel)).toMatchObject({
      status: "promoted",
      authoritativeCheckpointId: result.checkpoint.id,
    });
    expect(path).toHaveBeenCalledOnce();
    expect(document.getSnapshot()).toMatchObject({
      filePath: "/chosen.md",
      savedMarkdown: "draft",
      markdown: "later",
      isDirty: true,
    });
  });

  it("does not route a conflict across a switch or read success-only fields", async () => {
    const document = createDraft();
    const events: string[] = [];
    document.subscribeTransitions(({ transition }) => events.push(transition.kind));
    const path = vi.fn(() => {
      document.replaceDocument(
        { markdown: "new", savedMarkdown: "original", filePath: "/b.md" },
        open,
      );
      return target.path;
    });
    const unused = vi.fn(() => {
      throw new Error("wrong branch");
    });
    const outcome = Object.defineProperties(
      {
        status: "conflict",
        commit: "not-committed",
        reason: "target-changed",
        filePath: target.path,
      } as const,
      { filePath: { get: path }, version: { get: unused }, candidatePath: { get: unused } },
    );
    const result = await settle(document, outcome);
    expect(result.settlement.status).toBe("stale-generation");
    expect(path).toHaveBeenCalledOnce();
    expect(unused).not.toHaveBeenCalled();
    const before = document.getSnapshot();
    expect(before).toMatchObject({
      filePath: "/b.md",
      savedMarkdown: "original",
      markdown: "new",
      isDirty: true,
    });
    expect(
      document.settleSave(document.beginSave(prompt), {
        status: "conflict",
        commit: "not-committed",
        reason: "target-missing",
        filePath: "/b.md",
      }).status,
    ).toBe("settled-no-state-change");
    expect(document.getSnapshot()).toBe(before);
    expect(events).toEqual(["document-replace"]);
  });

  it.each(["filePath", "candidatePath", "status", "version"])(
    "treats a throwing %s as unknown without stranding the checkpoint",
    async (field) => {
      const document = createDraft();
      const outcome = Object.defineProperty(
        field === "candidatePath" ? { ...unknown } : { ...success(target.path) },
        field,
        {
          get() {
            throw new Error("read failed");
          },
        },
      );
      const result = await settle(document, outcome);
      expect(result.settlement.status).toBe("verification-required");
      expect(document.settleSave(result.checkpoint, cancel).status).toBe("duplicate");
      expect(document.getSnapshot()).toMatchObject({
        markdown: "draft",
        savedMarkdown: "base",
        isDirty: true,
        persistenceStatus: { kind: "verification-required" },
      });
      expect(document.settleSave(document.beginSave(target), success(target.path)).status).toBe(
        "applied",
      );
    },
  );
});

describe("settlement input isolation", () => {
  it.each(["sync", "promise", "thenable"] as const)(
    "settles the value delivered by a %s port",
    async (mode) => {
      const document = createDraft();
      const saved = success("/saved.md");
      const result = await executeDocumentSave(
        document,
        () => {
          if (mode === "sync") return saved;
          if (mode === "promise") return Promise.resolve(saved);
          // oxlint-disable-next-line unicorn/no-thenable -- Exercise non-native promise assimilation.
          return { ...cancel, then: (resolve: (value: SaveOutcome) => void) => resolve(saved) };
        },
        prompt,
      );
      expect(result.settlement.status).toBe("applied");
      expect(result.outcome).toEqual(saved);
      expect(document.getSnapshot()).toMatchObject({ filePath: saved.filePath, isDirty: false });
    },
  );

  it("checks the generation again after observing an optional field descriptor", async () => {
    const document = createDraft();
    let nested!: SettleSaveResult;
    const result = await executeDocumentSave(
      document,
      (checkpoint) =>
        new Proxy(
          { ...success(target.path), version: undefined },
          {
            getOwnPropertyDescriptor(input, key) {
              if (key === "version") {
                nested = document.settleSave(checkpoint, success("/nested.md"));
                document.replaceDocument(
                  { markdown: "draft", savedMarkdown: "B", filePath: "/b.md" },
                  open,
                );
              }
              return Reflect.getOwnPropertyDescriptor(input, key);
            },
          },
        ),
      target,
    );
    expect(nested.status).toBe("duplicate");
    expect(result.settlement.status).toBe("stale-generation");
    expect(document.getSnapshot()).toMatchObject({
      filePath: "/b.md",
      savedMarkdown: "B",
      isDirty: true,
    });
  });

  it("cannot let a proxy settle its own unknown write as a success", async () => {
    const document = createDraft();
    const attempts: SettleSaveResult[] = [];
    // The wrapper forwards only public beginSave arguments. Settlement still returns a snapshot.
    const state: DocumentState = {
      ...document,
      beginSave: (destination) => document.beginSave(destination),
    };
    const result = await executeDocumentSave(
      state,
      (checkpoint) => {
        function reenter() {
          attempts.push(document.settleSave(checkpoint, success(target.path)));
        }
        return new Proxy(unknown, {
          ownKeys(input) {
            reenter();
            return Reflect.ownKeys(input);
          },
          getOwnPropertyDescriptor(input, key) {
            reenter();
            return Reflect.getOwnPropertyDescriptor(input, key);
          },
          get(input, key) {
            if (key === "status") reenter();
            return Reflect.get(input, key);
          },
        });
      },
      target,
    );
    expect(result.settlement.status).toBe("verification-required");
    expect(result.outcome).toEqual(unknown);
    expect(attempts).toEqual([{ status: "duplicate" }, { status: "duplicate" }]);
    expect(document.getSnapshot()).toMatchObject({ savedMarkdown: "base", isDirty: true });
    expect(isDiscardProtectionRequired(document.getSnapshot())).toBe(true);
  });

  it.each(["stale-generation", "duplicate", "forged"] as const)(
    "does not reflect on a proxy for a %s checkpoint",
    async (status) => {
      const document = createDraft();
      const calls: string[] = [];
      const state = {
        ...document,
        beginSave() {
          const checkpoint = document.beginSave(target);
          return status === "forged" ? { ...checkpoint } : checkpoint;
        },
      };
      const pending = executeDocumentSave(
        state,
        (checkpoint) => {
          if (status === "duplicate") document.settleSave(checkpoint, cancel);
          if (status === "stale-generation") document.replaceDocument({ markdown: "next" }, open);
          return new Proxy(unknown, {
            ownKeys(input) {
              calls.push("ownKeys");
              return Reflect.ownKeys(input);
            },
            getOwnPropertyDescriptor(input, key) {
              calls.push("descriptor");
              return Reflect.getOwnPropertyDescriptor(input, key);
            },
            get(input, key) {
              // Promise resolution looks up then independently of the save protocol.
              if (key !== "then") calls.push(String(key));
              return Reflect.get(input, key);
            },
          });
        },
        target,
      );
      const result = await pending.then(
        (execution) => execution.settlement.status,
        (error: Error) => error.message,
      );
      expect(result).toContain(status === "forged" ? "does not belong" : status);
      expect(calls).toEqual([]);
    },
  );

  it("keeps public argument tuples cloneable and protects a clean document after an unknown write", async () => {
    const document = createDocumentState({ markdown: "saved", filePath: target.path });
    const save = vi.fn(() => ({ ...unknown, candidatePath: target.path }));
    const custom: DocumentState = {
      ...document,
      beginSave(...args) {
        const copy = structuredClone(args);
        expect(copy).toEqual([target]);
        return document.beginSave(...copy);
      },
      settleSave(checkpoint, ...args) {
        // Clone the payload while forwarding the original identity token.
        const copy = structuredClone(args);
        expect(copy).toHaveLength(1);
        return document.settleSave(checkpoint, ...copy);
      },
    };
    const result = await executeDocumentSave(custom, save, target);
    expect(save).toHaveBeenCalledOnce();
    expect(result.outcome).toEqual({ ...unknown, candidatePath: target.path });
    expect(result.settlement).toStrictEqual({
      status: "verification-required",
      checkpointId: result.checkpoint.id,
    });
    expect(structuredClone(result.settlement)).toStrictEqual(result.settlement);
    expect(document.getSnapshot().isDirty).toBe(false);
    expect(isDiscardProtectionRequired(document.getSnapshot())).toBe(true);
  });

  it.each(["return", "throw"])("clears the checkpoint subscription on %s", async (exit) => {
    const inner = createDraft();
    let checkpoint!: DocumentSaveCheckpoint;
    // Inspect the short-lived subscription directly, without relying on GC timing.
    let channel!: WeakMap<DocumentSaveCheckpoint, SaveOutcome | undefined>;
    const document: DocumentState = {
      ...inner,
      settleSave(cp, outcome) {
        expect(channel.has(cp)).toBe(true);
        const result = inner.settleSave(cp, outcome);
        expect(channel.get(cp)).toEqual(success(target.path));
        if (exit === "throw") throw new Error("wrapper failed");
        return result;
      },
    };
    const save = vi.fn((cp: DocumentSaveCheckpoint) => {
      checkpoint = cp;
      const key = Symbol.for("@md-editor/core/checkpoint-capture/v1");
      channel = Object.getOwnPropertyDescriptor(cp, key)?.value;
      return success(target.path);
    });
    const pending = executeDocumentSave(document, save, prompt);
    expect(channel.has(checkpoint)).toBe(false);
    const result = await pending.then(
      (execution) => execution.outcome,
      (error: Error) => error.message,
    );
    expect(result).toEqual(exit === "throw" ? "wrapper failed" : success(target.path));
    expect(channel.has(checkpoint)).toBe(false);
    expect(save).toHaveBeenCalledOnce();
  });

  it("allows a custom checkpoint and settlement that refuse reflection", async () => {
    const inner = createDraft();
    const opaque = {
      getOwnPropertyDescriptor(): never {
        throw new Error("no reflection");
      },
    };
    const checkpoint = new Proxy({ ...inner.beginSave(prompt) }, opaque);
    const settlement = new Proxy({ status: "settled-no-state-change" } as const, opaque);
    const document: DocumentState = {
      ...inner,
      beginSave: () => checkpoint,
      settleSave: () => settlement,
    };
    const result = await executeDocumentSave(document, () => cancel, prompt);
    expect(result.outcome).toBe(cancel);
    expect(result.settlement).toBe(settlement);
  });

  it("shares the capture across core instances through both public forwarding methods", async () => {
    // Keep the statically imported executor, but load the document with a fresh module cache.
    vi.resetModules();
    const other = await import("../src/index.ts");
    expect(other.createDocumentState).not.toBe(createDocumentState);
    const inner = other.createDocumentState({
      markdown: "draft",
      savedMarkdown: "base",
      filePath: target.path,
    });
    const document: DocumentState = {
      ...inner,
      beginSave: (destination) => inner.beginSave(destination),
      settleSave: (checkpoint, outcome) => inner.settleSave(checkpoint, outcome),
    };
    const unreadable = await executeDocumentSave(
      document,
      () => ({
        ...success(target.path),
        get version(): string {
          throw new Error("version unavailable");
        },
      }),
      target,
    );
    expect(unreadable.settlement.status).toBe("verification-required");
    expect(unreadable.outcome).toEqual({
      ...unknown,
      candidatePath: target.path,
      errorCode: "version unavailable",
    });
    expect(document.getSnapshot()).toMatchObject({ savedMarkdown: "base", isDirty: true });

    const path = vi.fn(() => "/two.md").mockReturnValueOnce("/one.md");
    const saved = await executeDocumentSave(
      document,
      () => ({
        ...success(target.path),
        get filePath() {
          return path();
        },
      }),
      prompt,
    );
    expect(saved.settlement.status).toBe("applied");
    expect(saved.outcome).toEqual(success("/one.md"));
    expect(document.getSnapshot()).toMatchObject({ filePath: "/one.md", isDirty: false });
    expect(path).toHaveBeenCalledOnce();
  });

  it("keeps the settled copy when the port later mutates its original result", async () => {
    const document = createDraft();
    const original = { ...success(target.path), warnings: [{ code: "note", message: "initial" }] };
    const custom: DocumentState = {
      ...document,
      beginSave: (destination) => document.beginSave(destination),
      settleSave: (checkpoint, outcome) =>
        document.settleSave(checkpoint, structuredClone(outcome)),
    };
    const result = await executeDocumentSave(custom, () => original, prompt);
    original.filePath = "/after.md";
    original.warnings[0]!.message = "changed";
    expect(result.outcome).toEqual({
      ...success(target.path),
      warnings: [{ code: "note", message: "initial" }],
    });
  });

  it("supports a custom document that copies the outcome before settling", async () => {
    const document = createDraft();
    const path = vi.fn(() => "/two.md").mockReturnValueOnce("/one.md");
    const custom: DocumentState = {
      ...document,
      settleSave(checkpoint, outcome) {
        const copy = { ...outcome };
        expect("filePath" in outcome).toBe(true);
        expect(Object.hasOwn(outcome, "reason")).toBe(false);
        expect(copy).toEqual(success("/one.md"));
        return document.settleSave(checkpoint, copy);
      },
    };
    const result = await executeDocumentSave(
      custom,
      () => Object.defineProperty({ ...success(target.path) }, "filePath", { get: path }),
      prompt,
    );
    expect(result.outcome).toEqual(success("/one.md"));
    expect(path).toHaveBeenCalledOnce();
  });

  it.each([
    { status: "succeeded", commit: "committed", filePath: "/one.md", warnings: [] },
    { ...success("/one.md"), version: undefined },
    success("/two.md"),
    cancel,
    { status: "failed", commit: "not-committed", phase: "rename", errorCode: "denied" },
    { status: "conflict", commit: "not-committed", reason: "target-changed", filePath: "/a.md" },
    unknown,
    { ...unknown, candidatePath: undefined },
    { ...unknown, candidatePath: "/unsure.md" },
  ] as const)("lets a custom document clone a $status result before settlement", async (input) => {
    const document = createDraft();
    const read = vi.fn(() => input.status);
    let copy!: SaveOutcome;
    const custom: DocumentState = {
      ...document,
      settleSave(checkpoint, outcome) {
        expect(Object.keys(outcome)).toEqual(Object.keys(input));
        expect("version" in outcome).toBe("version" in input);
        expect("candidatePath" in outcome).toBe("candidatePath" in input);
        copy = structuredClone(outcome);
        return document.settleSave(checkpoint, copy);
      },
    };
    const result = await executeDocumentSave(
      custom,
      () => Object.freeze(Object.defineProperty({ ...input }, "status", { get: read })),
      prompt,
    );
    expect(copy).toStrictEqual(input);
    expect(result.outcome).toStrictEqual(copy);
    expect(read).toHaveBeenCalledOnce();
    expect(result.settlement.status).toBe(
      input.status === "succeeded"
        ? "applied"
        : input.status === "indeterminate"
          ? "verification-required"
          : "settled-no-state-change",
    );
  });

  it.each(["stale-generation", "duplicate"] as const)(
    "skips host accessors when execution is already %s",
    async (status) => {
      const document = createDraft();
      const read = vi.fn(() => "cancelled" as const);
      const result = await executeDocumentSave(
        document,
        (checkpoint) => {
          if (status === "duplicate") document.settleSave(checkpoint, cancel);
          else document.replaceDocument({ markdown: "next" }, open);
          return Object.defineProperty({ ...cancel }, "status", { get: read });
        },
        target,
      );
      expect(result.settlement.status).toBe(status);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("returns the captured values without exposing host accessors to consumers", async () => {
    const document = createDraft();
    const path = vi.fn((): string => target.path);
    const version = vi.fn(() => "captured");
    const message = vi.fn(() => "metadata unavailable");
    const outcome = Object.defineProperties(
      {
        ...success(target.path),
        commit: "committed-with-warning" as const,
        warnings: [
          {
            code: "metadata",
            get message() {
              return message();
            },
          },
        ],
      },
      { filePath: { get: path }, version: { get: version } },
    );
    const result = await executeDocumentSave(document, () => outcome, target);
    path.mockReturnValue("/wrong.md");
    version.mockReturnValue("changed");
    message.mockReturnValue("changed");
    expect(result.outcome).toEqual({
      status: "succeeded",
      commit: "committed-with-warning",
      filePath: target.path,
      version: "captured",
      warnings: [{ code: "metadata", message: "metadata unavailable" }],
    });
    expect(path).toHaveBeenCalledOnce();
    expect(version).toHaveBeenCalledOnce();
    expect(message).toHaveBeenCalledOnce();
  });

  it("reports unreadable writes as unknown and never promotes an earlier success past them", async () => {
    const document = createDraft();
    const prior = document.beginSave(prompt);
    const result = await executeDocumentSave(
      document,
      () => {
        document.settleSave(prior, success("/previous.md"));
        return {
          ...success(target.path),
          get version(): string {
            throw new Error("version unavailable");
          },
        };
      },
      target,
    );
    expect(result.outcome).toMatchObject({
      status: "indeterminate",
      commit: "unknown",
      candidatePath: target.path,
    });
    expect(result.settlement.status).toBe("verification-required");
    expect(document.settleSave(document.beginSave(prompt), cancel).status).toBe(
      "settled-no-state-change",
    );
    expect(document.getSnapshot()).toMatchObject({
      filePath: target.path,
      savedMarkdown: "base",
      isDirty: true,
      persistenceStatus: { kind: "verification-required", checkpointId: result.checkpoint.id },
    });
  });

  it("settles an adapter exception even if reading its error message throws", async () => {
    const document = createDraft();
    const error = Object.defineProperty(new Error(), "message", {
      get() {
        throw new Error("unreadable error");
      },
    });
    const result = await executeDocumentSave(
      document,
      () => {
        throw error;
      },
      target,
    );
    expect(result.outcome).toMatchObject({
      status: "indeterminate",
      commit: "unknown",
      candidatePath: target.path,
    });
    expect(result.settlement.status).toBe("verification-required");
    expect(document.settleSave(result.checkpoint, cancel).status).toBe("duplicate");
  });

  it("ignores forged, settled, stale and recursively submitted outcome getters", () => {
    const document = createDraft();
    const checkpoint = document.beginSave(prompt);
    const read = vi.fn(() => "cancelled" as const);
    const poison = Object.defineProperty({ ...cancel }, "status", { get: read });
    expect(() => document.settleSave({ ...checkpoint }, poison)).toThrow("does not belong");
    let nested!: SettleSaveResult;
    const result = document.settleSave(checkpoint, {
      ...success(target.path),
      get filePath() {
        nested = document.settleSave(checkpoint, poison);
        return target.path;
      },
    });
    expect(result.status).toBe("applied");
    expect(nested.status).toBe("duplicate");
    expect(document.settleSave(checkpoint, poison).status).toBe("duplicate");
    const late = document.beginSave(prompt);
    document.replaceDocument({ markdown: "next" }, open);
    expect(document.settleSave(late, poison).status).toBe("stale-generation");
    expect(read).not.toHaveBeenCalled();
  });

  it("returns busy without consuming the checkpoint if capture starts a reservation", () => {
    const document = createDraft();
    const cp = document.beginSave(target);
    let reservation!: ExternalEditReservation;
    const result = document.settleSave(cp, {
      ...success(target.path),
      get filePath() {
        const reserved = document.reserveExternalEdit({
          operationId: "editing",
          expectedGeneration: 1,
          expectedContentRevision: 0,
        });
        if (reserved.status === "reserved") reservation = reserved.reservation;
        return target.path;
      },
    });
    expect(result).toEqual({ status: "busy", activeOperationId: "editing" });
    document.releaseExternalEdit(reservation, "cancelled");
    expect(document.settleSave(cp, success(target.path)).status).toBe("applied");
  });
});

describe.each(["spread", "structuredClone"])("settlement copied with %s", (copy) => {
  function forward(inner: DocumentState): DocumentState {
    return {
      ...inner,
      beginSave: (destination) => inner.beginSave(destination),
      settleSave(checkpoint, outcome) {
        const result = inner.settleSave(checkpoint, outcome);
        return copy === "spread" ? { ...result } : structuredClone(result);
      },
    };
  }

  it("returns the path captured once by another core instance", async () => {
    vi.resetModules();
    const other = await import("../src/index.ts");
    expect(other.createDocumentState).not.toBe(createDocumentState);
    const document = forward(other.createDocumentState({ markdown: "draft" }));
    const path = vi.fn(() => "/two.md").mockReturnValueOnce("/one.md");
    const outcome = Object.defineProperty({ ...success(target.path) }, "filePath", { get: path });
    const result = await executeDocumentSave(document, () => outcome, prompt);
    expect(result.outcome).toEqual(success("/one.md"));
    expect(document.getSnapshot().filePath).toBe("/one.md");
    expect(path).toHaveBeenCalledOnce();
    expect(structuredClone(result.checkpoint)).toStrictEqual(result.checkpoint);
  });

  it("reports an unreadable version as unknown on a clean document", async () => {
    const document = forward(createDocumentState({ markdown: "saved", filePath: target.path }));
    const save = vi.fn(() => ({
      ...success("/one.md"),
      get version(): string {
        throw new Error("version unavailable");
      },
    }));
    const result = await executeDocumentSave(document, save, prompt);
    expect(save).toHaveBeenCalledOnce();
    expect(result.settlement.status).toBe("verification-required");
    expect(result.outcome.status).toBe("indeterminate");
    expect(result.outcome.commit).toBe("unknown");
    expect(document.getSnapshot().isDirty).toBe(false);
    expect(isDiscardProtectionRequired(document.getSnapshot())).toBe(true);
  });

  it("isolates the path and warnings from later port mutations", async () => {
    const original = { ...success(target.path), warnings: [{ code: "note", message: "initial" }] };
    const result = await executeDocumentSave(forward(createDraft()), () => original, prompt);
    original.filePath = "/after.md";
    original.warnings[0]!.message = "changed";
    expect(result.outcome).toEqual({
      ...success(target.path),
      warnings: [{ code: "note", message: "initial" }],
    });
  });

  it("returns the cancellation even when it promotes a nested earlier save", async () => {
    const document = forward(createDraft());
    const earlier = document.beginSave(prompt);
    let nested!: SettleSaveResult;
    const status = vi.fn(() => {
      nested = document.settleSave(earlier, success("/first.md"));
      return cancel.status;
    });
    const outcome = Object.defineProperty({ ...cancel }, "status", { get: status });
    const result = await executeDocumentSave(document, () => outcome, prompt);
    expect(result.settlement).toEqual({
      status: "promoted",
      authoritativeCheckpointId: earlier.id,
      triggeredByCheckpointId: result.checkpoint.id,
    });
    expect(result.outcome).toEqual(cancel);
    expect(status).toHaveBeenCalledOnce();
    expect(nested.status).toBe("deferred");
  });

  it("keeps the capture when reading the path switches documents", async () => {
    const document = forward(createDraft());
    const path = vi.fn(() => {
      document.replaceDocument({ markdown: "next", filePath: "/next.md" }, open);
      return "/previous.md";
    });
    const outcome = Object.defineProperty({ ...success(target.path) }, "filePath", { get: path });
    const result = await executeDocumentSave(document, () => outcome, prompt);
    expect(result.settlement.status).toBe("stale-generation");
    expect(result.outcome).toEqual(success("/previous.md"));
    expect(path).toHaveBeenCalledOnce();
    expect(document.getSnapshot().filePath).toBe("/next.md");
  });

  it.each(["duplicate", "stale-generation"])("skips an already %s result", async (status) => {
    const document = forward(createDraft());
    const path = vi.fn(() => "/unused.md");
    const outcome = Object.defineProperty({ ...success(target.path) }, "filePath", { get: path });
    const result = await executeDocumentSave(
      document,
      (checkpoint) => {
        if (status === "duplicate") document.settleSave(checkpoint, cancel);
        else document.replaceDocument({ markdown: "next" }, open);
        return outcome;
      },
      prompt,
    );
    expect(result.settlement.status).toBe(status);
    expect(result.outcome).toBe(outcome);
    expect(path).not.toHaveBeenCalled();
  });
});
