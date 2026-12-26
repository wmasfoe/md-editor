import { executeDocumentSave, type DocumentState, type SaveOutcome } from "@md-editor/core";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import type { FileSystemFileHandleLike, FileSystemHandleLike } from "./web-directory";
import type { FileTarget, WebFileSystem } from "./web-file-system";
import { clearSavedDraft, saveDraft } from "./web-settings";

function findFirstMd(node: MarkdownFileTreeNode): string | null {
  if (node.kind === "markdown") return node.path;
  for (const child of node.children || []) {
    const found = findFirstMd(child);
    if (found) return found;
  }
  return null;
}

// 文件名和根目录的显示路径都不唯一。比较失败时不能继承另一篇文档的选区。
async function sameEntry(a: FileSystemHandleLike, b: FileSystemHandleLike): Promise<boolean> {
  if (a === b) return true;
  try {
    return (await a.isSameEntry?.(b)) === true;
  } catch {
    return false;
  }
}

async function sameDocument(a: FileTarget | null, b: FileTarget): Promise<boolean> {
  if (!a?.handle || !b.handle || a.kind !== b.kind) return false;
  if (a.kind === "tree" && b.kind === "tree" && !(await sameEntry(a.root, b.root))) return false;
  return sameEntry(a.handle, b.handle);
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

type OpenRequest = { kind: "folder" } | { kind: "single" } | { kind: "tree"; path: string };

/** Web 宿主只管理句柄、选择顺序和写入顺序。正文、脏状态和检查点均由 core 持有。 */
export class WebDocumentSession {
  private target: FileTarget | null = null;
  private generation: number;
  private choice = 0;
  private readonly writes = new Set<{ handle: FileSystemFileHandleLike; done: Promise<void> }>();
  private moving: FileTarget | null = null;
  private pendingRename: Extract<FileTarget, { kind: "tree" }> | null = null;

  constructor(
    private readonly document: DocumentState,
    private readonly fs: WebFileSystem,
  ) {
    this.generation = document.getSnapshot().documentGeneration;
  }

  public cancelChoice() {
    this.choice++;
  }

  public beginChoice() {
    const choice = ++this.choice;
    const before = this.document.getSnapshot();
    return () => {
      const now = this.document.getSnapshot();
      return (
        choice === this.choice &&
        now.documentGeneration === before.documentGeneration &&
        now.contentRevision === before.contentRevision
      );
    };
  }

  public async open(request: OpenRequest): Promise<boolean> {
    const current = this.beginChoice();
    try {
      const folder = request.kind === "folder" ? await this.fs.pickDirectory() : null;
      if (!current() || (request.kind === "folder" && !folder)) return false;
      const path =
        request.kind === "tree" ? request.path : folder && findFirstMd(folder.folder.tree);
      if (folder && !path) {
        // 空目录仍可供新建文件；没有待替换的正文，原文档及其保存句柄保持不变。
        this.fs.commitDirectory(folder);
        return true;
      }
      const opened = path
        ? await this.fs.readFile(path, folder ?? undefined)
        : await this.fs.openSingleFile();
      if (!opened || !current()) return false;
      const { target, content } = opened;
      const same =
        this.generation === this.document.getSnapshot().documentGeneration &&
        (await sameDocument(this.target, target));
      if (!current()) return false;
      const result = this.document.replaceDocument(
        {
          markdown: content,
          savedMarkdown: content,
          filePath: target.path,
          replaceIntent: same ? "same" : "different",
        },
        {
          kind: "command",
          commandId: folder
            ? "file.openFirst"
            : request.kind === "tree"
              ? "file.openTreeItem"
              : "file.openSingle",
        },
      );
      if (result.status !== "applied") return false;
      this.pendingRename = null;
      this.target = target;
      this.generation = result.snapshot.documentGeneration;
      if (folder) this.fs.commitDirectory(folder);
      return true;
    } catch (error) {
      if (!current()) return false;
      throw error;
    }
  }

  public newDraft(markdown: string, commandId: string): boolean {
    this.choice++;
    const result = this.document.replaceDocument(
      { markdown, savedMarkdown: markdown, filePath: null, replaceIntent: "different" },
      { kind: "command", commandId },
    );
    if (result.status !== "applied") return false;
    this.pendingRename = null;
    this.target = null;
    this.generation = result.snapshot.documentGeneration;
    clearSavedDraft();
    return true;
  }

  private async waitForWrites(handle: FileSystemFileHandleLike) {
    // 只等待已经发起的同一条目写入，避免后发的 close 被先发的旧内容覆盖。
    // 快照必须在首次 await 前建立，避免迭代集合时等到当前请求本身。
    await Promise.all(
      Array.from(this.writes, async (pending) => {
        if (await sameEntry(handle, pending.handle)) await pending.done;
      }),
    );
  }

  public async save() {
    this.syncRenamedPath();
    const target = this.target;
    const snapshot = this.document.getSnapshot();
    if (
      snapshot.documentGeneration !== this.generation ||
      snapshot.filePath !== (target?.path ?? null)
    ) {
      throw new Error("Document target changed");
    }
    if (!target?.handle) {
      saveDraft(snapshot.markdown);
      return;
    }
    if (this.moving === target) throw new Error("File rename in progress");
    // 在首次 await 前绑定当前句柄和 core 检查点；队列只推迟 I/O，不延迟采样正文。
    const execution = executeDocumentSave(this.document, async (checkpoint) => {
      if (this.writes.size) await this.waitForWrites(target.handle);
      return writeCheckpoint(target, checkpoint.markdownLf);
    });
    const pending = {
      handle: target.handle,
      done: execution.then(
        () => {},
        () => {},
      ),
    };
    this.writes.add(pending);
    try {
      const { outcome, settlement } = await execution;
      if (
        this.target !== target ||
        settlement.status === "stale-generation" ||
        settlement.status === "superseded"
      )
        return;
      if (outcome.status === "indeterminate" || outcome.status === "failed")
        throw new Error(outcome.errorCode);
      if (settlement.status === "busy" || settlement.status === "rejected")
        throw new Error(settlement.status);
    } finally {
      this.writes.delete(pending);
    }
  }

  public ownsTreePath(path: string) {
    const target = this.target;
    return (
      target?.kind === "tree" &&
      target.root === this.fs.getDirectory()?.root &&
      (target.path === path || target.path.startsWith(path + "/"))
    );
  }

  // 磁盘操作已经完成，但 core 可能正忙。保留迁移结果，下次保存先重试元数据，
  // 在路径得到确认之前，不能再用已删除的旧句柄或按名称猜测新目标。
  private syncRenamedPath() {
    const pending = this.pendingRename;
    if (!pending) return;
    const snapshot = this.document.getSnapshot();
    const result = this.document.setDocumentPath({
      filePath: pending.path,
      expectedGeneration: this.generation,
      expectedStateRevision: snapshot.stateRevision,
      origin: { kind: "command", commandId: "file.rename" },
    });
    if (
      (result.status !== "applied" && result.status !== "noop") ||
      result.snapshot.filePath !== pending.path
    ) {
      throw new Error("Document path update failed: " + result.status);
    }
    this.target = pending;
    this.pendingRename = null;
  }

  public async rename(path: string, name: string) {
    this.syncRenamedPath();
    const target = this.target;
    const directory = this.fs.getDirectory();
    if (!directory) return;
    const active = target?.kind === "tree" && this.ownsTreePath(path) ? target : null;
    if (this.moving) throw new Error("File rename in progress");
    this.cancelChoice();
    this.moving = active;
    try {
      if (active) {
        await this.waitForWrites(active.handle);
        const entry = directory.files.get(active.path);
        if (!entry || !(await sameEntry(active.handle, entry))) throw new Error("File changed");
        if (this.target !== active || this.fs.getDirectory() !== directory) return;
      }
      const renamed = await this.fs.renameItem(path, name);
      try {
        if (active && this.target === active) {
          // 复制删除后使用实际创建的句柄；移动父目录时子文件仍是原条目。
          this.pendingRename = {
            ...active,
            path: renamed.path + active.path.slice(path.length),
            handle: renamed.handle ?? active.handle,
          };
          this.syncRenamedPath();
        }
      } finally {
        if (this.fs.getDirectory()?.root === directory.root) await this.fs.refreshDirectory();
      }
    } finally {
      this.moving = null;
    }
  }
}
