import type { DocumentState } from "@md-editor/core";
import type { WebEntryMutation } from "./web-entry-mutation";
import { compareEntries, type FileSystemFileHandleLike as Handle } from "./web-directory";

type Snapshot = ReturnType<DocumentState["getSnapshot"]>;
export interface RecoveryCopy {
  readonly sequence: number;
  readonly name: string;
  readonly origin: string;
  readonly markdown: string;
  readonly destination?: string;
  readonly conflict?: boolean;
}

interface Attempt extends RecoveryCopy {
  handle: Handle;
  generation: number;
  revision: number;
  baseline: string;
  // 只有比此检查点晚、且暂时无法排除同一条目的确认句柄才需延后核验。
  confirmations?: Set<Handle>;
  destination?: string;
  conflict?: boolean;
}

/** 仅保存本页的未确认版本。脱离原条目的副本只允许手动导出。 */
export class WebRecovery {
  private readonly pending = new Set<Attempt>();
  private readonly failed = new Set<Attempt>();
  private readonly detached = new Set<RecoveryCopy>();
  private readonly baselines = new WeakMap<Handle, string>();

  constructor(private readonly notify?: (copies: RecoveryCopy[]) => void) {}

  public copies() {
    return [...this.detached, ...this.failed].toSorted((a, b) => b.sequence - a.sequence);
  }

  private publish() {
    this.notify?.(this.copies());
  }

  private isolate(item: Attempt) {
    if (!this.failed.delete(item)) return;
    const { sequence, name, origin, markdown, destination } = item;
    this.detached.add({ sequence, name, origin, markdown, destination, conflict: true });
  }

  public begin(handle: Handle, sequence: number, snapshot: Snapshot): Attempt {
    const item = {
      handle,
      sequence,
      name: handle.name,
      origin: snapshot.filePath ?? handle.name,
      markdown: snapshot.markdown,
      generation: snapshot.documentGeneration,
      revision: snapshot.contentRevision,
      baseline: this.baselines.get(handle) ?? snapshot.savedMarkdown,
    };
    this.pending.add(item);
    return item;
  }

  public beforeWrite(item: Attempt) {
    // 保存请求可能在排队时已有前一版本成功落盘。
    item.baseline = this.baselines.get(item.handle) ?? item.baseline;
  }

  public async finish(item: Attempt, status: "confirmed" | "failed" | "ignored") {
    try {
      if (status === "ignored") return;
      const confirmed = status === "confirmed";
      if (confirmed) this.baselines.set(item.handle, item.markdown);
      for (const previous of this.failed) {
        const relation = await compareEntries(previous.handle, item.handle);
        if (relation === "different") continue;
        if (previous.sequence > item.sequence) {
          if (relation === "same") return;
          item.conflict = true;
        } else if (relation === "same") {
          this.failed.delete(previous);
        } else {
          // 比较暂时不可用时不能让旧检查点在之后重新取得覆盖资格。
          previous.conflict = true;
          if (confirmed) (previous.confirmations ??= new Set()).add(item.handle);
        }
      }
      if (!confirmed) this.failed.add(item);
      this.publish();
    } finally {
      this.pending.delete(item);
    }
  }

  public leave(snapshot: Snapshot) {
    for (const item of [...this.pending, ...this.failed]) {
      if (
        item.generation !== snapshot.documentGeneration ||
        item.revision >= snapshot.contentRevision
      )
        continue;
      // 排队中的新保存仍可结清同一文件的旧副本，但旧稿不得覆盖更新的输入。
      item.conflict = true;
    }
    this.publish();
  }

  // 比较期间打开请求可能已被取消。只有 replaceDocument 成功才能结清、迁移或隔离副本。
  public async prepare(handle: Handle, content: string, current: Snapshot) {
    const matches: Attempt[] = [];
    const unknown: Attempt[] = [];
    for (const item of this.failed) {
      const relation = await compareEntries(item.handle, handle);
      if (relation === "same") matches.push(item);
      if (relation === "unknown") unknown.push(item);
    }
    matches.sort((a, b) => b.sequence - a.sequence);
    const latest = matches[0];
    const newerInput =
      latest &&
      latest.generation === current.documentGeneration &&
      current.contentRevision > latest.revision;
    let verified = latest && content === latest.markdown;
    if (latest?.confirmations) {
      for (const confirmed of latest.confirmations) {
        if ((await compareEntries(confirmed, handle)) === "same") {
          verified = true;
          break;
        }
      }
    }
    const restore =
      latest &&
      !verified &&
      !latest.conflict &&
      latest.baseline === content &&
      !unknown.some((item) => item.sequence > latest.sequence);
    return {
      newerInput,
      markdown: restore ? latest.markdown : content,
      commit: (next: Snapshot) => {
        this.baselines.set(handle, content);
        for (const item of unknown) {
          item.conflict = true;
          if (verified && latest.sequence > item.sequence) {
            (item.confirmations ??= new Set()).add(handle);
          }
        }
        for (const item of matches) {
          if (item !== latest || verified) this.failed.delete(item);
          else if (restore) {
            // 可信重开后绑定实际的新包装，后续保存无需再次跨包装推断身份。
            item.handle = handle;
            item.generation = next.documentGeneration;
            item.revision = next.contentRevision;
          } else this.isolate(item);
        }
        this.publish();
      },
    };
  }

  public async prepareMutation(mutation: WebEntryMutation) {
    const affected: { item: Attempt; path: string | null }[] = [];
    for (const item of this.failed) {
      try {
        const path = await mutation.sourcePath(item.handle);
        if (path) affected.push({ item, path });
      } catch {
        affected.push({ item, path: null });
      }
    }
    return async () => {
      for (const { item, path } of affected) {
        const moved = path && mutation.newName ? await mutation.survivingFile(path) : null;
        if (!moved?.handle) this.isolate(item);
        else {
          item.handle = moved.handle;
          item.destination = moved.path;
        }
      }
      this.publish();
    };
  }

  public moveBaseline(from: Handle, to: Handle) {
    const baseline = this.baselines.get(from);
    if (baseline !== undefined) this.baselines.set(to, baseline);
  }
}
