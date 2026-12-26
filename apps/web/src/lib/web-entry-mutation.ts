import { getCurrentLocale, t } from "@md-editor/i18n";
import type {
  DirectorySnapshot,
  FileSystemDirectoryHandleLike,
  FileSystemFileHandleLike,
  FileSystemHandleLike,
} from "./web-directory";
import { compareEntries, lookupEntry } from "./web-directory";

type Entry = FileSystemFileHandleLike | FileSystemDirectoryHandleLike;
const changed = () => new Error(t("toasts.externalChangeUnreadable"));

// getFileHandle(create) 不提供排他创建证明，失败后不能把其他进程的空文件当成本次残留删除。
const copyWarning = {
  en: "A copy may remain. Check the destination and retry with a different name.",
  zh: "目标位置可能残留副本。请检查后换名重试。",
  "zh-Hant": "目的地可能殘留副本。請檢查後換名重試。",
  ja: "コピーが残っている可能性があります。保存先を確認し、別の名前で再試行してください。",
};

interface ActiveSource {
  baseline(): Uint8Array;
  conflict(): Error;
}

export function sourceConflictError(name: string) {
  const instructions = {
    en: "Saving is blocked. Export any edits, then reopen the file to review it.",
    zh: "已停止保存。请先导出未保存的修改，再重新打开文件核对。",
    "zh-Hant": "已停止儲存。請先匯出未儲存的修改，再重新開啟檔案核對。",
    ja: "保存を停止しました。変更をエクスポートしてから、ファイルを開き直して確認してください。",
  };
  return new Error(`${name} · ${t("externalConflict.title")} ${instructions[getCurrentLocale()]}`);
}

function sameBytes(actual: Uint8Array, expected: Uint8Array) {
  return actual.length === expected.length && actual.every((byte, i) => byte === expected[i]);
}

async function verify(
  parent: FileSystemDirectoryHandleLike,
  name: string,
  expected: FileSystemHandleLike,
) {
  const actual = await lookupEntry(parent, name);
  if (!actual || (await compareEntries(expected, actual)) !== "same") throw changed();
}

async function descendant(parent: FileSystemDirectoryHandleLike, relative: string) {
  let entry: Entry | null = parent;
  for (const part of relative.split("/")) {
    if (entry?.kind !== "directory") return null;
    entry = await lookupEntry(entry, part);
  }
  return entry?.kind === "file" ? entry : null;
}

/** 一个目录操作的源、后代和目的条目。在做第一次异步检查之前由 session 登记。 */
export class WebEntryMutation {
  private readonly files: Map<string, FileSystemFileHandleLike>;
  // move 开始之后，旧路径上的别名可能已经不再相等。已确认的绑定必须锁到操作结束。
  private readonly aliases = new Map<FileSystemFileHandleLike, string>();
  private readonly parent: FileSystemDirectoryHandleLike;
  private readonly source: Entry;
  private readonly name: string;
  private destination?: FileSystemFileHandleLike;
  private readonly parentPath: string;

  constructor(
    readonly directory: DirectorySnapshot,
    readonly path: string,
    readonly newName?: string,
  ) {
    this.parentPath = path.slice(0, path.lastIndexOf("/"));
    this.name = path.slice(this.parentPath.length + 1);
    const source = directory.files.get(path) ?? directory.directories.get(path);
    const parent = directory.directories.get(this.parentPath);
    if (!source || !parent) throw changed();
    this.source = source;
    this.parent = parent;
    this.files = new Map(
      Array.from(directory.files).filter(([key]) => key === path || key.startsWith(path + "/")),
    );
  }

  public async sourcePath(handle: FileSystemFileHandleLike) {
    const locked = this.aliases.get(handle);
    if (locked) return locked;
    let unknown = false;
    for (const [path, entry] of this.files) {
      const relation = await compareEntries(handle, entry);
      if (relation === "same") {
        this.aliases.set(handle, path);
        return path;
      }
      if (relation === "unknown") unknown = true;
    }
    // 通过单文件选择器打开的 .txt 等条目可能没有出现在过滤后的目录树中。
    if (this.source.kind === "directory" && this.source.resolve) {
      const relative = await this.source.resolve(handle);
      if (relative?.length) {
        const path = this.path + "/" + relative.join("/");
        const previous = this.files.get(path);
        if (previous && (await compareEntries(previous, handle)) !== "same") throw changed();
        if (!previous) this.files.set(path, handle);
        this.aliases.set(handle, path);
        return path;
      }
    }
    if (unknown) throw changed();
    return null;
  }

  public async allows(handle: FileSystemFileHandleLike) {
    // 复制目标在 getFileHandle 返回前已经可能可见。此时不能仅凭未登记句柄放行。
    if (this.newName && handle.name === this.newName && !this.destination) return false;
    if (this.destination && (await compareEntries(handle, this.destination)) !== "different")
      return false;
    try {
      return !(await this.sourcePath(handle));
    } catch {
      return false;
    }
  }

  private async assertAbsent(name: string) {
    if (await lookupEntry(this.parent, name)) throw new Error(t("fileTree.errors.alreadyExists"));
  }

  public async apply(current: () => boolean, activePath: string | null, active?: ActiveSource) {
    const check = () => {
      if (!current()) throw changed();
    };
    const name = this.newName;
    if (name) await this.assertAbsent(name);
    await verify(this.parent, this.name, this.source);
    if (activePath && this.source.kind === "directory") {
      const child = await descendant(this.source, activePath.slice(this.path.length + 1));
      const expected = this.files.get(activePath);
      if (!child || !expected || (await compareEntries(expected, child)) !== "same")
        throw changed();
    }
    check();
    if (!name) {
      await this.parent.removeEntry(this.name, { recursive: this.source.kind === "directory" });
      return;
    }
    if (this.source.move) {
      await this.source.move(name);
      return;
    }
    if (this.source.kind !== "file") throw new Error(t("web.unsupportedDirRename"));
    const permission = await this.parent.queryPermission?.({ mode: "readwrite" });
    if (permission === "denied") throw new Error(`${name} · ${t("editor.diagram.readOnly")}`);
    const bytes = await (await this.source.getFile()).arrayBuffer();
    // 以最近一次成功读取或保存的磁盘字节为准，不能用已规范化换行的编辑器正文。
    if (active && !sameBytes(new Uint8Array(bytes), active.baseline())) throw active.conflict();
    await this.assertAbsent(name);
    check();
    const destination = await this.parent.getFileHandle(name, { create: true });
    this.destination = destination;
    try {
      await this.copyAndRemove(this.source, destination, name, bytes, check, active);
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${name} · ${copyWarning[getCurrentLocale()]} ${reason}`, { cause });
    }
  }

  private async copyAndRemove(
    source: FileSystemFileHandleLike,
    destination: FileSystemFileHandleLike,
    name: string,
    bytes: ArrayBuffer,
    check: () => void,
    active?: ActiveSource,
  ) {
    const verifySourceBinding = async () => {
      try {
        await verify(this.parent, this.name, source);
      } catch (error) {
        throw active?.conflict() ?? error;
      }
    };
    const verifyPair = async () => {
      try {
        await verify(this.parent, name, destination);
        if ((await compareEntries(source, destination)) !== "different") throw changed();
      } finally {
        // 删除按名称执行，最后复查源绑定。即便目标失效也要保护被替换的活动源。
        await verifySourceBinding();
      }
      check();
    };
    const original = new Uint8Array(bytes);
    const verifyContent = async (entry: FileSystemFileHandleLike, expected: Uint8Array) => {
      const actual = new Uint8Array(await (await entry.getFile()).arrayBuffer());
      if (!sameBytes(actual, expected)) throw changed();
    };
    const verifySource = async () => {
      try {
        await verifyContent(source, original);
      } catch (error) {
        throw active?.conflict() ?? error;
      }
    };
    const empty = new Uint8Array();
    // 非排他创建不能证明空目标的归属。在每个可中止的阶段检查可观察到的变化。
    await verifyPair();
    await verifyContent(destination, empty);
    check();
    const stream = await destination.createWritable();
    try {
      await verifyPair();
      await verifyContent(destination, empty);
      check();
      await stream.write(bytes);
      // 先完成可能挂起的目录和身份查找，再尽量靠近提交点复读字节。
      await verifyPair();
      await verifySource();
      await verifyContent(destination, empty);
      // File 快照返回期间，两端的名称都可能已指向其他条目。
      await verifyPair();
      check();
      await stream.close();
    } catch (error) {
      await stream.abort?.().catch(() => {});
      // write 或 close 也可能在外部修改之后直接抛错。
      if (active) await verifySource();
      throw error;
    }
    // close 与删除不具备原子性。删除前最后检查源，双方任一不符都保留源。
    try {
      await verifyPair();
      await verifyContent(destination, original);
    } finally {
      // 即使目标也有冲突，仍需让会话知道源已变化，避免下一次保存覆盖它。
      await verifySource();
    }
    await verifyPair();
    check();
    await this.parent.removeEntry(this.name);
  }

  public async survivingFile(sourcePath: string) {
    if (!this.newName) throw changed();
    const relative = sourcePath.slice(this.path.length);
    const path = this.parentPath + "/" + this.newName + relative;
    const expected = this.destination ?? this.files.get(sourcePath);
    try {
      // 父目录 move 可能使旧子句柄仍指向旧路径，必须从移动后的父目录重新解析。
      const moved = await lookupEntry(this.parent, this.newName);
      const entry =
        moved?.kind === "directory" && (await compareEntries(this.source, moved)) === "same"
          ? await descendant(moved, relative.slice(1))
          : moved;
      if (expected && entry?.kind === "file" && (await compareEntries(expected, entry)) === "same")
        return { path, handle: entry };
    } catch {
      // 已经发生移动，无法确认新句柄时只同步标题并禁止继续使用旧句柄。
    }
    return { path, handle: null };
  }
}
