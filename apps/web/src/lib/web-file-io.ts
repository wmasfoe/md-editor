import { executeDocumentSave, type DocumentState, type SaveOutcome } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import type { FileSystemFileHandleLike, FileSystemHandleLike } from "./web-directory";
import type { FileTarget } from "./web-file-system";

// 未知不能证明可沿用文档身份，也不能证明两次写入可以并发。
export async function compareEntries(a: FileSystemHandleLike, b: FileSystemHandleLike) {
  if (a === b) return "same";
  try {
    const result = await a.isSameEntry?.(b);
    if (result === true) return "same";
    if (result === false) return "different";
  } catch {
    // 句柄已失效或浏览器无法比较。
  }
  return "unknown";
}

type WritableTarget = Exclude<FileTarget, { kind: "import" }>;

async function writeCheckpoint(target: WritableTarget, markdown: string): Promise<SaveOutcome> {
  let stream;
  try {
    // createWritable 在用户保存时检查写权限。拒绝时不能改走目录或下载。
    stream = await target.handle.createWritable();
    await stream.write(markdown);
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
  // 仅在本次会话保存失败检查点。重开明确同一条目时恢复到编辑器，绝不后台覆盖文件。
  private readonly recovery = new Map<FileSystemFileHandleLike, string>();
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

  public async findRecovery(handle: FileSystemFileHandleLike) {
    for (const [entry, markdown] of this.recovery) {
      if ((await compareEntries(entry, handle)) === "same") return { entry, markdown };
    }
    return null;
  }

  public async save(
    document: DocumentState,
    target: WritableTarget,
    canWrite: () => Promise<boolean>,
  ) {
    this.sequence++;
    const execution = executeDocumentSave(document, async (checkpoint) => {
      const earlier = this.waitForEntry(target.handle);
      if (!(await canWrite()))
        return {
          status: "failed",
          commit: "not-committed",
          phase: "validation",
          errorCode: t("toasts.editorNotReady"),
        };
      await earlier;
      return writeCheckpoint(target, checkpoint.markdownLf);
    });
    const done = execution.then(
      async ({ outcome, checkpoint, settlement }) => {
        if (settlement.status === "superseded") return true;
        if (outcome.status === "failed" && outcome.phase === "validation") return false;
        const previous = await this.findRecovery(target.handle);
        if (previous) this.recovery.delete(previous.entry);
        if (outcome.status === "succeeded") return true;
        this.recovery.set(target.handle, checkpoint.markdownLf);
        return false;
      },
      () => false,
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
