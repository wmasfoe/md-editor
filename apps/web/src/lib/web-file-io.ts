import { executeDocumentSave, type DocumentState, type SaveOutcome } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import { compareEntries, type FileSystemFileHandleLike } from "./web-directory";
import type { FileTarget } from "./web-file-system";

import type { VerifyOriginal, WebRecovery } from "./web-recovery";

type WritableTarget = Exclude<FileTarget, { kind: "import" }>;

async function writeCheckpoint(
  target: WritableTarget,
  markdown: string,
  verify: (phase: "before-stream" | "before-close") => Promise<void>,
): Promise<SaveOutcome> {
  let stream;
  try {
    // createWritable 在用户保存时检查写权限。拒绝时不能改走目录或下载。
    await verify("before-stream");
    stream = await target.handle.createWritable();
    await stream.write(markdown);
    await verify("before-close");
  } catch (error) {
    if (stream) await stream.abort?.().catch(() => {});
    if (!stream && error instanceof Error && error.name === "AbortError") {
      return {
        status: "cancelled",
        commit: "not-committed",
        phase: "dialog",
        reason: "dialog-cancelled",
      };
    }
    return {
      status: "failed",
      commit: "not-committed",
      phase: "temp-write",
      errorCode: error instanceof Error ? error.message : String(error),
    };
  }

  // close 失败时可能已经提交。让 executeDocumentSave 将异常结算为结果未知。
  await stream.close();
  return { status: "succeeded", commit: "committed", filePath: target.path, warnings: [] };
}

interface PendingWrite {
  handle: FileSystemFileHandleLike;
  done: Promise<boolean>;
}

export class WebFileIO {
  private readonly writes = new Set<PendingWrite>();
  constructor(private readonly recovery: WebRecovery) {}
  private sequence = 0;

  public async waitForWrites(independent: (handle: FileSystemFileHandleLike) => Promise<boolean>) {
    // 在首次 await 之前取得前序集合，避免向后等待自身或后继保存。
    const results = await Promise.all(
      Array.from(this.writes, async (pending) => {
        return (await independent(pending.handle)) ? true : pending.done;
      }),
    );
    return results.every(Boolean);
  }

  private waitForEntry(handle: FileSystemFileHandleLike) {
    return this.waitForWrites(
      async (other) => (await compareEntries(handle, other)) === "different",
    );
  }

  public async readGuard(
    handle: FileSystemFileHandleLike,
    active: FileSystemFileHandleLike | null,
  ) {
    // 本次打开存续期间，只有当前正文可以发起新保存。换正文由宿主的选择代次拦截。
    const sequence = this.sequence;
    const writes = this.waitForEntry(handle);
    const independent = !active || (await compareEntries(active, handle)) === "different";
    const ready = await writes;
    return () => ready && (independent || sequence === this.sequence);
  }

  public async save(
    document: DocumentState,
    target: WritableTarget,
    canWrite: () => Promise<boolean>,
    verifyOriginal?: VerifyOriginal,
  ) {
    this.sequence++;
    const attempt = this.recovery.begin(target.handle, document.getSnapshot());
    const execution = executeDocumentSave(
      document,
      async (checkpoint) => {
        const earlier = this.waitForEntry(target.handle);
        const allowed = await canWrite();
        if (allowed) await earlier;
        // 排队期间可能已发现活动源冲突，不能凭入队时的许可打开流。
        if (!allowed || this.recovery.conflictsWith(target.handle, attempt.generation))
          return {
            status: "failed",
            commit: "not-committed",
            phase: "validation",
            errorCode: t("toasts.editorNotReady"),
          };
        const verify = this.recovery.beforeWrite(attempt, checkpoint.markdownLf, verifyOriginal);
        return writeCheckpoint(target, checkpoint.markdownLf, verify);
      },
      { kind: "current-path", path: target.path },
    );
    const done = execution.then(
      ({ outcome, settlement }) => {
        const current = document.getSnapshot();
        const conflict = attempt.sourceFailure && current.documentGeneration === attempt.generation;
        if (conflict)
          this.recovery.protectSource(target.handle, current, attempt, attempt.sourceFailure);
        const skip = conflict || (outcome.status === "failed" && outcome.phase === "validation");
        const confirmed = outcome.status === "succeeded";
        this.recovery.finish(
          attempt,
          confirmed
            ? "confirmed"
            : skip || settlement.status === "superseded"
              ? "ignored"
              : "failed",
          outcome.status === "indeterminate",
        );
        return confirmed || settlement.status === "superseded";
      },
      () => {
        this.recovery.finish(attempt, "ignored");
        return false;
      },
    );
    const pending = { handle: target.handle, done };
    this.writes.add(pending);
    try {
      const { outcome, settlement } = await execution;
      await done;
      if (settlement.status === "superseded") return;
      // 旧代失败也必须向用户报告，但绝不通过当前文档的检查点结算。
      const name = target.path.split("/").pop();
      if (outcome.status === "indeterminate")
        throw new Error(`${name} · ${t("toasts.saveUncertain")} ${outcome.errorCode}`);
      if (outcome.status === "failed") throw new Error(`${name} · ${outcome.errorCode}`);
      if (settlement.status === "busy" || settlement.status === "rejected")
        throw new Error(`${name} · ${t("toasts.editorNotReady")}`);
    } finally {
      this.writes.delete(pending);
    }
  }
}
