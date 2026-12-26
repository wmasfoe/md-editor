import type { DocumentState } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { compareEntries, type FileSystemFileHandleLike } from "./web-directory";
import {
  WebEntryMutation,
  renameGuidance,
  sourceConflictError,
  verifyTreeFile,
} from "./web-entry-mutation";
import { WebRecovery, type RecoveryCopy } from "./web-recovery";
import { WebFileIO } from "./web-file-io";
import {
  readHandle,
  type CreatedFile,
  type FileTarget,
  type WebFileSystem,
} from "./web-file-system";
import { clearSavedDraft, saveDraft } from "./web-settings";

function findFirstMd(node: MarkdownFileTreeNode): string | null {
  if (node.kind === "markdown") return node.path;
  for (const child of node.children || []) {
    const found = findFirstMd(child);
    if (found) return found;
  }
  return null;
}

async function sameDocument(a: FileTarget | null, b: FileTarget): Promise<boolean> {
  if (!a?.handle || !b.handle || a.kind !== b.kind) return false;
  if (a.kind === "tree" && b.kind === "tree" && (await compareEntries(a.root, b.root)) !== "same")
    return false;
  return (await compareEntries(a.handle, b.handle)) === "same";
}

type OpenRequest =
  { kind: "folder" } | { kind: "single" } | { kind: "tree"; path: string; created?: CreatedFile };

/** Web 宿主只管理句柄、选择顺序和写入顺序。正文、脏状态和检查点均由 core 持有。 */
export class WebDocumentSession {
  private target: FileTarget | null = null;
  private generation: number;
  private choice = 0;
  readonly recovery: WebRecovery;
  private readonly io: WebFileIO;
  private mutation: WebEntryMutation | null = null;
  private blocked = false;
  private creating = false;

  constructor(
    private readonly document: DocumentState,
    private readonly fs: WebFileSystem,
    notify?: (copies: RecoveryCopy[]) => void,
  ) {
    this.recovery = new WebRecovery(notify);
    this.io = new WebFileIO(this.recovery);
    this.generation = document.getSnapshot().documentGeneration;
  }

  public cancelChoice() {
    this.choice++;
  }

  private startChoice() {
    const choice = ++this.choice;
    const before = this.document.getSnapshot();
    const ownsChoice = (now = this.document.getSnapshot()) =>
      choice === this.choice && now.documentGeneration === before.documentGeneration;
    return {
      ownsChoice,
      current: () => {
        const now = this.document.getSnapshot();
        return ownsChoice(now) && now.contentRevision === before.contentRevision;
      },
    };
  }

  public beginChoice() {
    return this.startChoice().current;
  }

  public async open(request: OpenRequest, onNewerInput?: () => void): Promise<boolean> {
    const { current, ownsChoice } = this.startChoice();
    const snapshot = this.document.getSnapshot();
    const started = this.recovery.latest(snapshot);
    const active =
      !this.blocked && this.generation === snapshot.documentGeneration
        ? this.target?.handle
        : undefined;
    const notify =
      active && (request.kind === "single" || (request.kind === "tree" && !request.created))
        ? onNewerInput
        : undefined;
    let selected: FileSystemFileHandleLike | undefined;
    let validRead: (() => boolean) | undefined;
    const canReport = () => ownsChoice() && validRead?.() !== false;
    const reportEditDuringReopen = async (): Promise<false> => {
      // 当前选择只因编辑过期时，仍需确认选中的是原件。等身份比较返回后再次核对选择。
      if (
        notify &&
        active &&
        selected &&
        canReport() &&
        (await compareEntries(active, selected)) === "same" &&
        canReport()
      ) {
        notify();
      }
      return false;
    };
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

      const read = async (handle: FileSystemFileHandleLike) => {
        selected = handle;
        if (this.mutation && !(await this.mutation.allows(handle))) {
          // 用户已完成选择。明确告知忙碌条目，避免误以为编辑器已经切换到它。
          throw new Error(`${handle.name} · ${t("editor.diagram.readOnly")}`);
        }
        validRead = await this.io.readGuard(handle, this.target?.handle ?? null);
        if (!validRead() || !current()) return null;
        return readHandle(handle);
      };
      const tree = path ? this.fs.treeTarget(path, folder ?? undefined) : null;
      const created = request.kind === "tree" ? request.created : null;
      if (created && tree) await this.fs.verifyCreated(created, tree.handle);
      const opened = tree
        ? { target: tree, ...(await read(tree.handle)) }
        : await this.fs.openSingleFile(read);
      if (!current()) return reportEditDuringReopen();
      if (!opened || opened.content === undefined) return false;
      const { target, content } = opened;
      const same =
        !this.blocked &&
        this.generation === this.document.getSnapshot().documentGeneration &&
        (await sameDocument(this.target, target));
      const before = this.document.getSnapshot();
      const recovery = target.handle
        ? await this.recovery.prepare(target.handle, content, before, opened.raw)
        : null;
      if (!current()) return reportEditDuringReopen();
      if (validRead?.() === false) return false;
      if (recovery?.newerInput || (same && started && before.contentRevision > started.revision)) {
        notify?.();
        return false;
      }
      if (created && tree) {
        if (content !== "") throw new Error(t("toasts.externalChangeLoadFailed"));
        await this.fs.verifyCreated(created, tree.handle);
      }
      if (!current() || validRead?.() === false) return false;
      const leaving = this.document.getSnapshot();
      const result = this.document.replaceDocument(
        {
          markdown: recovery?.markdown ?? content,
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
      const departure = this.recovery.leave(
        leaving,
        started,
        target.handle ? { handle: target.handle, content, raw: opened.raw } : undefined,
      );
      recovery?.commit(result.snapshot);
      this.blocked = false;
      this.target = target;
      this.generation = result.snapshot.documentGeneration;
      if (folder) this.fs.commitDirectory(folder);
      if (departure.verify) await departure.verify;
      return true;
    } catch (error) {
      if (!current()) return false;
      throw error;
    }
  }

  public newDraft(markdown: string, commandId: string): boolean {
    this.choice++;
    const before = this.document.getSnapshot();
    const result = this.document.replaceDocument(
      { markdown, savedMarkdown: markdown, filePath: null, replaceIntent: "different" },
      { kind: "command", commandId },
    );
    if (result.status !== "applied") return false;
    this.recovery.leave(before);
    this.blocked = false;
    this.target = null;
    this.generation = result.snapshot.documentGeneration;
    clearSavedDraft();
    return true;
  }

  public async save() {
    const target = this.target;
    const snapshot = this.document.getSnapshot();
    if (
      this.blocked ||
      snapshot.documentGeneration !== this.generation ||
      snapshot.filePath !== (target?.path ?? null)
    ) {
      throw new Error(t("toasts.externalChangeUnreadable"));
    }
    if (!target?.handle) {
      saveDraft(snapshot.markdown);
      return;
    }
    const conflict = this.recovery.conflictsWith(target.handle, snapshot.documentGeneration);
    if (conflict) {
      this.recovery.protectSource(target.handle, snapshot, undefined, conflict);
      throw sourceConflictError(target.handle.name, conflict);
    }
    const mutation = this.mutation;
    return this.io.save(
      this.document,
      target,
      async () => !mutation || mutation.allows(target.handle),
      target.kind === "tree"
        ? () => verifyTreeFile(target.root, target.path, target.handle)
        : undefined,
    );
  }

  public async createItem(parentPath: string, name: string, kind: "markdown" | "directory") {
    if (this.mutation || this.creating) throw new Error(t("toasts.editorNotReady"));
    const current = this.beginChoice();
    this.creating = true;
    try {
      const created = await this.fs.createItem(parentPath, name, kind);
      // 已删除条目的正文仍可能有待取回的输入，同名新建不能自动解除隔离。
      if (!created || !current() || this.blocked) return false;
      return this.open({ kind: "tree", path: created.path, created });
    } finally {
      this.creating = false;
    }
  }

  public async rename(path: string, name?: string) {
    if (name !== undefined) {
      const trimmed = name.trim();
      if (trimmed === path.split("/").pop()) return;
      if (!trimmed) throw new Error(t("fileTree.errors.nameEmpty"));
    }
    // 不改变打开代次或干扰在途保存。只在之后的显式保存中检查相关原件。
    const directory = this.fs.getDirectory();
    const target = this.target;
    const snapshot = this.document.getSnapshot();
    if (
      directory &&
      target?.handle &&
      !this.blocked &&
      snapshot.documentGeneration === this.generation &&
      snapshot.filePath === target.path &&
      (directory.files.has(path) || directory.directories.has(path)) &&
      directory.directories.has(path.slice(0, path.lastIndexOf("/")))
    ) {
      this.recovery.guardNextSave(
        target.handle,
        this.generation,
        new WebEntryMutation(directory, path, name ?? ""),
      );
    }
    throw new Error(renameGuidance());
  }

  public async delete(path: string) {
    const directory = this.fs.getDirectory();
    if (!directory) return false;
    if (this.mutation || this.creating) throw new Error(t("toasts.editorNotReady"));
    const mutation = new WebEntryMutation(directory, path);
    this.mutation = mutation;
    this.cancelChoice();
    const target = this.target;
    const before = this.document.getSnapshot();
    const bound = () =>
      this.target === target &&
      this.document.getSnapshot().documentGeneration === before.documentGeneration;
    const current = () =>
      this.mutation === mutation && directory === this.fs.getDirectory() && bound();
    try {
      const writes = this.io.waitForWrites((handle) => mutation.allows(handle));
      const source =
        !this.blocked && target?.handle ? await mutation.sourcePath(target.handle) : null;
      if (!(await writes) || !current()) throw new Error(t("toasts.externalChangeUnreadable"));
      const onDeleted = await this.recovery.prepareDeletion(mutation);
      await mutation.apply(current, source);
      try {
        onDeleted(source && bound() ? this.document.getSnapshot() : undefined);
        if (!source || !target?.handle || !bound()) return false;
        this.blocked = true;
        // 删除只结束已确认的绑定，不应清空浏览器中另一份草稿。
        if (before.contentRevision !== this.document.getSnapshot().contentRevision) return false;
        const result = this.document.replaceDocument(
          { markdown: "# Untitled\n\n", filePath: null, replaceIntent: "different" },
          { kind: "command", commandId: "file.delete" },
        );
        if (result.status !== "applied") return false;
        this.target = null;
        this.blocked = false;
        this.generation = result.snapshot.documentGeneration;
        return true;
      } finally {
        if (this.fs.getDirectory()?.root === directory.root) await this.fs.refreshDirectory();
      }
    } finally {
      this.mutation = null;
    }
  }
}
