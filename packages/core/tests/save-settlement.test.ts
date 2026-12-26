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
