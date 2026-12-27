import {
  createDocumentState,
  executeDocumentSave,
  isDiscardProtectionRequired,
  type DocumentSaveCheckpoint,
  type DocumentSaveExecution,
} from "@md-editor/core";
import {
  FileSaveInvariantError,
  type FileSaveJob,
  type FileSaveOutcome,
} from "@md-editor/file-system";
import { describe, expect, it, vi } from "vitest";
import {
  createDesktopSavePort,
  desktopSaveDestination,
  getSaveFeedback,
  resolveSettledBaseline,
  type CommittedSaveRecord,
} from "../src/app/controller/document-save";

const current = { kind: "current-path", path: "/doc.md" } as const;

describe("desktop document save orchestration", () => {
  it("prompts for an untitled document without consulting the disk baseline", () => {
    const versionFor = vi.fn();
    expect(desktopSaveDestination(null, false, versionFor)).toEqual({ kind: "prompt" });
    expect(versionFor).not.toHaveBeenCalled();
  });

  it("enqueues synchronously after beginSave and settles the exact checkpoint once", async () => {
    const document = createDocumentState({
      markdown: "next\r\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const settle = vi.spyOn(document, "settleSave");
    let resolveOutcome!: (outcome: FileSaveOutcome) => void;
    const jobs: FileSaveJob[] = [];
    const fileService = {
      enqueueSaveJob(job: FileSaveJob) {
        jobs.push(job);
        return new Promise<FileSaveOutcome>((resolve) => {
          resolveOutcome = resolve;
        });
      },
    };

    const pending = executeDocumentSave(document, createDesktopSavePort(fileService), current);
    expect(jobs).toEqual([
      expect.objectContaining({
        checkpointSequence: 1,
        markdownLf: "next\n",
        destination: { kind: "current-path", path: "/doc.md" },
      }),
    ]);
    expect(settle).not.toHaveBeenCalled();

    resolveOutcome(committed("/doc.md"));
    const execution = await pending;
    expect(settle).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledWith(execution.checkpoint, execution.outcome);
    expect(document.getSnapshot()).toMatchObject({
      markdown: "next\n",
      savedMarkdown: "next\n",
      isDirty: false,
      filePath: "/doc.md",
    });
  });

  it("preserves checkpoint order and promotes a lower success after a higher failure", async () => {
    const document = createDocumentState({
      markdown: "A\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const jobs: FileSaveJob[] = [];
    const resolvers: Array<(outcome: FileSaveOutcome) => void> = [];
    const fileService = {
      enqueueSaveJob(job: FileSaveJob) {
        jobs.push(job);
        return new Promise<FileSaveOutcome>((resolve) => resolvers.push(resolve));
      },
    };

    const lower = executeDocumentSave(document, createDesktopSavePort(fileService), current);
    document.applyEditorChange("B\n", {
      kind: "renderer",
      clientId: "document-save-controller-test",
      sequence: 1,
    });
    const higher = executeDocumentSave(document, createDesktopSavePort(fileService), {
      kind: "prompt",
      suggestedPath: "/doc.md",
    });
    expect(jobs.map((job) => job.checkpointSequence)).toEqual([1, 2]);
    expect(jobs[1]?.destination).toEqual({ kind: "prompt", suggestedPath: "/doc.md" });

    resolvers[0]!(committed("/doc.md"));
    expect((await lower).settlement).toEqual({ status: "deferred", blockedBySequence: 2 });
    resolvers[1]!({
      status: "failed",
      commit: "not-committed",
      phase: "rename",
      errorCode: "rename-failed",
    });
    expect((await higher).settlement).toMatchObject({ status: "promoted" });
    expect(document.getSnapshot()).toMatchObject({
      markdown: "B\n",
      savedMarkdown: "A\n",
      isDirty: true,
      filePath: "/doc.md",
    });
  });

  it("keeps indeterminate saves protected even when Markdown equals the baseline", async () => {
    const document = createDocumentState({
      markdown: "same\n",
      savedMarkdown: "same\n",
      filePath: "/doc.md",
    });
    const execution = await executeDocumentSave(
      document,
      async () => ({
        status: "indeterminate",
        commit: "unknown",
        candidatePath: "/doc.md",
        errorCode: "transport-lost",
        verificationRequired: true,
      }),
      current,
    );

    expect(execution.settlement.status).toBe("verification-required");
    expect(document.getSnapshot().isDirty).toBe(false);
    expect(isDiscardProtectionRequired(document.getSnapshot())).toBe(true);
    expect(getSaveFeedback(execution.outcome, execution.settlement)).toContain("无法确认");
  });

  it("settles a known pre-enqueue validation failure without requiring verification", async () => {
    const document = createDocumentState({
      markdown: "text",
      savedMarkdown: "",
      filePath: "/doc.md",
    });
    const port = createDesktopSavePort({
      enqueueSaveJob: () => {
        throw new FileSaveInvariantError("RUNTIME_SEQUENCE_EXHAUSTED", "restart required");
      },
    });
    const execution = await executeDocumentSave(document, port, current);
    expect(execution.outcome).toEqual({
      status: "failed",
      commit: "not-committed",
      phase: "validation",
      errorCode: "RUNTIME_SEQUENCE_EXHAUSTED",
    });
    expect(document.getSnapshot().isDirty).toBe(true);
    expect(document.getSnapshot().persistenceStatus.kind).not.toBe("verification-required");
  });

  it("keeps unknown adapter exceptions indeterminate", async () => {
    const document = createDocumentState({ markdown: "text", filePath: "/doc.md" });
    const port = createDesktopSavePort({
      enqueueSaveJob: () => {
        throw new Error("unknown-write-state");
      },
    });
    expect((await executeDocumentSave(document, port, current)).outcome.status).toBe(
      "indeterminate",
    );
  });

  it("guards current-path saves with the expected disk version and reports the committed one", async () => {
    const document = createDocumentState({
      markdown: "next\n",
      savedMarkdown: "baseline\n",
      filePath: "/doc.md",
    });
    const jobs: FileSaveJob[] = [];
    const committedRecords: unknown[] = [];
    const port = createDesktopSavePort(
      {
        enqueueSaveJob(job: FileSaveJob) {
          jobs.push(job);
          return Promise.resolve(committed("/doc.md"));
        },
      },
      {
        onCommitted: (record) => committedRecords.push(record),
      },
    );

    const destination = desktopSaveDestination(
      document.getSnapshot().filePath,
      false,
      (filePath) => (filePath === "/doc.md" ? "sha256:baseline" : undefined),
    );
    const execution = await executeDocumentSave(document, port, destination);

    expect(jobs[0]?.destination).toBe(execution.checkpoint.destination);
    expect(jobs[0]?.destination).toEqual({
      kind: "current-path",
      path: "/doc.md",
      expectedVersion: "sha256:baseline",
    });
    expect(committedRecords).toEqual([
      {
        checkpointId: execution.checkpoint.id,
        filePath: "/doc.md",
        version: "sha256:/doc.md",
        markdown: "next\n",
      },
    ]);
  });

  it("leaves save-as destinations unguarded because the dialog confirms the target", async () => {
    const document = createDocumentState({ markdown: "next\n", filePath: "/doc.md" });
    const jobs: FileSaveJob[] = [];
    const port = createDesktopSavePort({
      enqueueSaveJob(job: FileSaveJob) {
        jobs.push(job);
        return Promise.resolve(committed("/chosen/post.md"));
      },
    });

    const versionFor = vi.fn(() => "sha256:baseline");
    const destination = desktopSaveDestination(document.getSnapshot().filePath, true, versionFor);
    await executeDocumentSave(document, port, destination);
    expect(versionFor).not.toHaveBeenCalled();

    expect(jobs[0]?.destination).toEqual({ kind: "prompt", suggestedPath: "/doc.md" });
  });

  it("settles a native conflict without touching the baseline or the dirty flag", async () => {
    const document = createDocumentState({
      markdown: "draft\n",
      savedMarkdown: "baseline\n",
      filePath: "/doc.md",
    });
    const execution = await executeDocumentSave(
      document,
      async () => ({
        status: "conflict",
        commit: "not-committed",
        reason: "target-changed",
        filePath: "/doc.md",
      }),
      current,
    );

    expect(execution.outcome.status).toBe("conflict");
    // 冲突不进入「待确认落盘」的保护区：没有写入，也就没有不确定的后果。
    expect(execution.settlement).toEqual({ status: "settled-no-state-change" });
    expect(document.getSnapshot()).toMatchObject({
      markdown: "draft\n",
      savedMarkdown: "baseline\n",
      isDirty: true,
      persistenceStatus: { kind: "verified" },
    });
    expect(getSaveFeedback(execution.outcome, execution.settlement)).toBeNull();
  });

  it("classifies success, warning, failure, and cancellation feedback", () => {
    const applied = { status: "applied", authoritativeCheckpointId: "save:1" } as const;
    expect(getSaveFeedback(committed("/doc.md"), applied)).toBeNull();
    expect(
      getSaveFeedback(
        {
          status: "succeeded",
          commit: "committed-with-warning",
          filePath: "/doc.md",
          version: "sha256:warned",
          warnings: [
            {
              code: "asset-directory-registration-failed",
              message: "assets scope failed",
            },
          ],
        },
        applied,
      ),
    ).toContain("附加操作警告：assets scope failed");
    expect(
      getSaveFeedback(
        {
          status: "failed",
          commit: "not-committed",
          phase: "temp-write",
          errorCode: "disk-full",
        },
        { status: "settled-no-state-change" },
      ),
    ).toBe("保存失败：disk-full");
    expect(
      getSaveFeedback(
        {
          status: "cancelled",
          commit: "not-committed",
          phase: "dialog",
          reason: "dialog-cancelled",
        },
        { status: "settled-no-state-change" },
      ),
    ).toBeNull();
  });
});

function committed(filePath: string): FileSaveOutcome {
  return {
    status: "succeeded",
    commit: "committed",
    filePath,
    version: `sha256:${filePath}`,
    warnings: [],
  };
}

function committedRecord(
  checkpoint: DocumentSaveCheckpoint,
  filePath: string,
): CommittedSaveRecord {
  return {
    checkpointId: checkpoint.id,
    filePath,
    version: `sha256:${checkpoint.sequence}`,
    markdown: checkpoint.markdownLf,
  };
}

describe("settled save baseline ledger", () => {
  it("forgets the deferred record once a higher save becomes authoritative", async () => {
    // 两个保存都落盘、都被记录；低序号先结算为 deferred（被高序号阻塞）。
    const document = createDocumentState({
      markdown: "A\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const lower = document.beginSave({ kind: "current-path", path: "/doc.md" });
    document.applyEditorChange("B\n", {
      kind: "renderer",
      clientId: "save-ledger-test",
      sequence: 1,
    });
    const higher = document.beginSave({ kind: "current-path", path: "/doc.md" });
    const commits = new Map<string, CommittedSaveRecord>([
      [lower.id, committedRecord(lower, "/doc.md")],
      [higher.id, committedRecord(higher, "/doc.md")],
    ]);

    const lowerExecution: DocumentSaveExecution = {
      checkpoint: lower,
      previousPath: "/doc.md",
      outcome: committed("/doc.md"),
      settlement: document.settleSave(lower, committed("/doc.md")),
    };
    expect(lowerExecution.settlement).toMatchObject({ status: "deferred" });
    expect(resolveSettledBaseline(commits, lowerExecution)).toEqual({ kind: "keep" });
    // deferred 必须留着记录：它之后可能成为权威版本。
    expect(commits.size).toBe(2);

    const higherExecution: DocumentSaveExecution = {
      checkpoint: higher,
      previousPath: "/doc.md",
      outcome: committed("/doc.md"),
      settlement: document.settleSave(higher, committed("/doc.md")),
    };
    expect(resolveSettledBaseline(commits, higherExecution)).toMatchObject({
      kind: "adopt",
      record: { checkpointId: higher.id },
    });
    // 高序号已经 applied：其余记录不可能再被提升，一条都不能留（否则每次 deferred 漏一条）。
    expect(commits.size).toBe(0);
  });

  it("adopts the authoritative record and drops both entries when a save is promoted", () => {
    const document = createDocumentState({
      markdown: "A\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const lower = document.beginSave({ kind: "current-path", path: "/doc.md" });
    document.applyEditorChange("B\n", {
      kind: "renderer",
      clientId: "save-ledger-test",
      sequence: 1,
    });
    const higher = document.beginSave({ kind: "current-path", path: "/doc.md" });
    const commits = new Map<string, CommittedSaveRecord>([
      [lower.id, committedRecord(lower, "/doc.md")],
      [higher.id, committedRecord(higher, "/doc.md")],
    ]);

    document.settleSave(lower, committed("/doc.md"));
    const higherExecution: DocumentSaveExecution = {
      checkpoint: higher,
      previousPath: "/doc.md",
      outcome: {
        status: "failed",
        commit: "not-committed",
        phase: "rename",
        errorCode: "rename-failed",
      },
      settlement: document.settleSave(higher, {
        status: "failed",
        commit: "not-committed",
        phase: "rename",
        errorCode: "rename-failed",
      }),
    };
    expect(higherExecution.settlement).toMatchObject({
      status: "promoted",
      authoritativeCheckpointId: lower.id,
    });

    expect(resolveSettledBaseline(commits, higherExecution)).toMatchObject({
      kind: "adopt",
      record: { checkpointId: lower.id, markdown: "A\n" },
    });
    expect(commits.size).toBe(0);
  });

  it("reports an unobservable baseline when the authoritative record is missing", async () => {
    const document = createDocumentState({
      markdown: "next\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const checkpoint = document.beginSave({ kind: "current-path", path: "/doc.md" });
    const execution: DocumentSaveExecution = {
      checkpoint,
      previousPath: "/doc.md",
      outcome: committed("/doc.md"),
      settlement: document.settleSave(checkpoint, committed("/doc.md")),
    };
    expect(execution.settlement).toMatchObject({ status: "applied" });

    expect(resolveSettledBaseline(new Map(), execution)).toEqual({ kind: "unobservable" });
  });

  it("drops only the failed checkpoint's own record and keeps pending siblings", () => {
    const document = createDocumentState({
      markdown: "A\n",
      savedMarkdown: "before\n",
      filePath: "/doc.md",
    });
    const lower = document.beginSave({ kind: "current-path", path: "/doc.md" });
    document.applyEditorChange("B\n", {
      kind: "renderer",
      clientId: "save-ledger-test",
      sequence: 1,
    });
    const higher = document.beginSave({ kind: "current-path", path: "/doc.md" });
    const commits = new Map<string, CommittedSaveRecord>([
      [lower.id, committedRecord(lower, "/doc.md")],
    ]);

    const higherExecution: DocumentSaveExecution = {
      checkpoint: higher,
      previousPath: "/doc.md",
      outcome: {
        status: "cancelled",
        commit: "not-committed",
        phase: "dialog",
        reason: "dialog-cancelled",
      },
      settlement: document.settleSave(higher, {
        status: "cancelled",
        commit: "not-committed",
        phase: "dialog",
        reason: "dialog-cancelled",
      }),
    };

    expect(resolveSettledBaseline(commits, higherExecution)).toEqual({ kind: "keep" });
    // 低序号记录仍可能被提升，不能跟着高序号一起丢掉。
    expect(commits.has(lower.id)).toBe(true);
  });
});
