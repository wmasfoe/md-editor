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

  public async apply(current: () => boolean, activePath: string | null) {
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
    await this.assertAbsent(name);
    check();
    const destination = await this.parent.getFileHandle(name, { create: true });
    this.destination = destination;
    try {
      await this.copyAndRemove(this.source, destination, name, bytes, check);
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
  ) {
    if ((await compareEntries(source, destination)) !== "different") throw changed();
    await verify(this.parent, name, destination);
    // getFileHandle(create) 并非排他创建。若在探测与创建之间出现有内容的文件，不得截断。
    if ((await (await destination.getFile()).arrayBuffer()).byteLength) throw changed();
    check();
    const stream = await destination.createWritable();
    try {
      // 获得写流时可能等过权限提示。再次排除期间被替换或写入的目标。
      await verify(this.parent, name, destination);
      if ((await (await destination.getFile()).arrayBuffer()).byteLength) throw changed();
      check();
      await stream.write(bytes);
      check();
      await stream.close();
    } catch (error) {
      await stream.abort?.().catch(() => {});
      throw error;
    }
    // close 只确认流已提交。还要排除原地更新，以及同路径重新出现的别名。
    for (const entry of [destination, source]) {
      const actual = new Uint8Array(await (await entry.getFile()).arrayBuffer());
      const original = new Uint8Array(bytes);
      if (actual.length !== original.length || actual.some((byte, i) => byte !== original[i]))
        throw changed();
    }
    await verify(this.parent, name, destination);
    await verify(this.parent, this.name, source);
    if ((await compareEntries(source, destination)) !== "different") throw changed();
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
