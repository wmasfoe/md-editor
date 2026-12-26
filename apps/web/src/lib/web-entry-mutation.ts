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

// 当前 Web 句柄的 move(name) 无法保证不覆盖目标。预查名称也不能消除竞争，
// 因此在任何目录访问、权限申请或写入前拒绝，绝不通过复制后删除模拟移动。
const guidance = {
  en: "The original is unchanged. You can export unsaved edits first. Rename the item in your system file manager, then reopen it.",
  zh: "原件已保留。未保存的修改可先手动导出。请在系统文件管理器中重命名后重新打开。",
  "zh-Hant": "已保留原件。未儲存的修改可先手動匯出。請在系統檔案管理員中重新命名後再開啟。",
  ja: "元の項目はそのままです。未保存の編集内容は先に書き出せます。システムのファイルマネージャーで名前を変更してから開き直してください。",
};

export function renameGuidance() {
  return guidance[getCurrentLocale()];
}

export function sourceConflictError(name?: string) {
  const instructions = {
    en: "Saving is blocked. Export any edits, then reopen the file to review it.",
    zh: "已停止保存。请先导出未保存的修改，再重新打开文件核对。",
    "zh-Hant": "已停止儲存。請先匯出未儲存的修改，再重新開啟檔案核對。",
    ja: "保存を停止しました。変更をエクスポートしてから、ファイルを開き直して確認してください。",
  };
  const message = [name, t("externalConflict.title"), instructions[getCurrentLocale()]]
    .filter(Boolean)
    .join(" · ");
  return new Error(message);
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

/** 保存拒绝改名的源证据，也用于显式删除时核验绑定。 */
export class WebEntryMutation {
  private readonly files?: ReadonlyMap<string, FileSystemFileHandleLike>;
  private readonly resolvedFiles = new Map<string, FileSystemFileHandleLike>();
  // 删除开始之后，旧路径上的别名可能已经不再相等。已确认的绑定必须锁到操作结束。
  private readonly aliases = new Map<FileSystemFileHandleLike, string>();
  private readonly parent: FileSystemDirectoryHandleLike;
  private readonly source: Entry;
  private readonly name: string;

  constructor(
    directory: DirectorySnapshot,
    readonly path: string,
    readonly newName?: string,
  ) {
    const parentPath = path.slice(0, path.lastIndexOf("/"));
    this.name = path.slice(parentPath.length + 1);
    const source = directory.files.get(path) ?? directory.directories.get(path);
    const parent = directory.directories.get(parentPath);
    if (!source || !parent) throw changed();
    this.source = source;
    this.parent = parent;
    if (source.kind === "directory") this.files = directory.files;
  }

  public sameBinding(other: WebEntryMutation) {
    return (
      this.parent === other.parent &&
      this.name === other.name &&
      this.source === other.source &&
      this.files === other.files
    );
  }

  public async sourcePath(handle: FileSystemFileHandleLike) {
    const locked = this.aliases.get(handle);
    if (locked) return locked;
    if (this.source.kind === "file") {
      const relation = await compareEntries(handle, this.source);
      if (relation === "unknown") throw changed();
      if (relation === "different") return null;
      this.aliases.set(handle, this.path);
      return this.path;
    }
    let unknown = false;
    for (const entries of [this.files, this.resolvedFiles]) {
      if (!entries) continue;
      for (const [path, entry] of entries) {
        if (!path.startsWith(this.path + "/")) continue;
        const relation = await compareEntries(handle, entry);
        if (relation === "same") {
          this.aliases.set(handle, path);
          return path;
        }
        if (relation === "unknown") unknown = true;
      }
    }
    // 通过单文件选择器打开的 .txt 等条目可能没有出现在过滤后的目录树中。
    if (this.source.resolve) {
      const relative = await this.source.resolve(handle);
      if (relative?.length) {
        const path = this.path + "/" + relative.join("/");
        const previous = this.files?.get(path) ?? this.resolvedFiles.get(path);
        if (previous && (await compareEntries(previous, handle)) !== "same") throw changed();
        if (!previous) this.resolvedFiles.set(path, handle);
        this.aliases.set(handle, path);
        return path;
      }
    }
    if (unknown) throw changed();
    return null;
  }

  public async allows(handle: FileSystemFileHandleLike) {
    try {
      return !(await this.sourcePath(handle));
    } catch {
      return false;
    }
  }

  // 拒绝改名不会读写磁盘。之后若用户显式保存，先确认原路径仍属于活动条目。
  public async matchesSource(handle: FileSystemFileHandleLike) {
    const activePath = await this.sourcePath(handle);
    if (!activePath) return false;
    await this.verifyBinding(activePath);
    return true;
  }

  private async verifyBinding(activePath: string | null) {
    await verify(this.parent, this.name, this.source);
    if (activePath && this.source.kind === "directory") {
      const child = await descendant(this.source, activePath.slice(this.path.length + 1));
      const expected = this.files?.get(activePath) ?? this.resolvedFiles.get(activePath);
      if (!child || !expected || (await compareEntries(expected, child)) !== "same")
        throw changed();
    }
  }

  public async apply(current: () => boolean, activePath: string | null) {
    // 即使绕过会话直接传入新名字，也不能落入按名删除的分支。
    if (this.newName !== undefined) throw new Error(renameGuidance());
    await this.verifyBinding(activePath);
    if (!current()) throw changed();
    await this.parent.removeEntry(this.name, { recursive: this.source.kind === "directory" });
  }
}
