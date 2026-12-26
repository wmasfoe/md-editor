import type { DocumentState } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import { sourceConflictError, type WebEntryMutation } from "./web-entry-mutation";
import { readHandle } from "./web-file-system";
import { compareEntries, type FileSystemFileHandleLike as Handle } from "./web-directory";

type Snapshot = ReturnType<DocumentState["getSnapshot"]>;
export interface RecoveryCopy {
  readonly sequence: number;
  readonly name: string;
  readonly origin: string;
  readonly markdown: string;
  readonly conflict?: boolean;
}

interface Attempt extends RecoveryCopy {
  handle: Handle;
  generation: number;
  revision: number;
  baseline: string;
  uncertain?: boolean;
  guard?: WebEntryMutation;
  conflict?: boolean;
}

/** 仅保存本页的未确认版本。脱离原条目的副本只允许手动导出。 */
export class WebRecovery {
  private sequence = 0;
  private confirmed?: { generation: number; revision: number };
  private readonly pending = new Set<Attempt>();
  private readonly failed = new Set<Attempt>();
  private readonly detached = new Set<RecoveryCopy>();
  private readonly baselines = new WeakMap<Handle, { text: string; raw?: Uint8Array }>();
  private guard?: WebEntryMutation;
  private sourceConflict?: { handle: Handle; generation: number };

  constructor(private readonly notify?: (copies: RecoveryCopy[]) => void) {}

  public copies() {
    return [...this.detached, ...this.failed].toSorted((a, b) => b.sequence - a.sequence);
  }

  private publish() {
    this.notify?.(this.copies());
  }

  private isolate(item: Attempt) {
    if (!this.failed.delete(item)) return;
    const { sequence, name, origin, markdown } = item;
    this.detached.add({ sequence, name, origin, markdown, conflict: true });
  }

  private checkpoint(handle: Handle, snapshot: Snapshot): Attempt {
    return {
      handle,
      sequence: ++this.sequence,
      name: handle.name,
      origin: snapshot.filePath ?? handle.name,
      markdown: snapshot.markdown,
      generation: snapshot.documentGeneration,
      revision: snapshot.contentRevision,
      baseline: this.baselines.get(handle)?.text ?? snapshot.savedMarkdown,
    };
  }

  // 每次请求入队时捕获检查。改名前已经在途的保存不得解除之后设置的保护。
  public guardNextSave(mutation: WebEntryMutation) {
    this.guard = mutation;
  }

  public begin(handle: Handle, snapshot: Snapshot): Attempt {
    const item = this.checkpoint(handle, snapshot);
    item.guard = this.guard;
    this.pending.add(item);
    return item;
  }

  private sourceBytes(handle: Handle) {
    const baseline = this.baselines.get(handle);
    if (!baseline) throw new Error(t("toasts.externalChangeUnreadable"));
    return baseline.raw ?? new TextEncoder().encode(baseline.text);
  }

  public conflictsWith(handle: Handle, generation: number) {
    return this.sourceConflict?.handle === handle && this.sourceConflict.generation === generation;
  }

  // 冲突只约束已验证的活动绑定。未采用的稿件仍各自保留，显式重开只读磁盘。
  public protectSource(handle: Handle, snapshot: Snapshot, attempt?: Attempt) {
    this.sourceConflict = { handle, generation: snapshot.documentGeneration };
    let retained = false;
    for (const item of this.failed) {
      if (item.generation !== snapshot.documentGeneration) continue;
      item.conflict = true;
      if (item.markdown === snapshot.markdown) retained = true;
    }
    if (snapshot.isDirty && !retained) {
      const copy =
        attempt && attempt.revision === snapshot.contentRevision
          ? attempt
          : this.checkpoint(handle, snapshot);
      copy.conflict = true;
      this.failed.add(copy);
      this.publish();
      return copy;
    }
    this.publish();
  }

  public beforeWrite(item: Attempt) {
    // 保存请求可能在排队时已有前一版本成功落盘。
    item.baseline = this.baselines.get(item.handle)?.text ?? item.baseline;
    const previous = [...this.failed].find(
      (copy) => !copy.conflict && copy.generation === item.generation,
    );
    if (!previous && !item.guard) return;
    // 恢复后磁盘仍可能变化。仅首次核实结果未知的 close 时允许读回之前的检查点。
    let unconfirmed = previous?.uncertain ? previous.markdown : undefined;
    return async () => {
      if (item.guard) {
        try {
          if (await item.guard.matchesSource(item.handle)) {
            const { content, raw } = await readHandle(item.handle);
            const bytes = raw ?? new TextEncoder().encode(content);
            const expected = this.sourceBytes(item.handle);
            if (
              bytes.length !== expected.length ||
              !bytes.every((byte, i) => byte === expected[i])
            ) {
              // 上一次 close 的确认可能丢失，仅允许读回该次写入的完整内容。
              if (raw || content !== unconfirmed) throw new Error(t("externalConflict.title"));
              this.baselines.set(item.handle, { text: content });
              item.baseline = content;
            }
            unconfirmed = undefined;
            return;
          }
        } catch {
          item.conflict = true;
          throw sourceConflictError();
        }
      }
      if (!previous) return;
      const disk = await (await item.handle.getFile()).text();
      if (disk !== item.baseline && disk !== unconfirmed)
        throw new Error(t("externalConflict.title"));
      unconfirmed = undefined;
      if (item.baseline !== disk) {
        item.baseline = disk;
        this.baselines.set(item.handle, { text: disk });
      }
    };
  }

  public finish(item: Attempt, status: "confirmed" | "failed" | "ignored", uncertain = false) {
    item.uncertain = uncertain;
    this.pending.delete(item);
    if (status === "confirmed" && this.guard === item.guard) this.guard = undefined;
    item.guard = undefined;
    if (status === "ignored") return;
    if (status === "confirmed") {
      this.baselines.set(item.handle, { text: item.markdown });
      // 迟到的旧文档回执不能取代当前代次的确认版本。
      if (!this.confirmed || this.confirmed.generation <= item.generation) {
        this.confirmed = { generation: item.generation, revision: item.revision };
      }
    }

    // 只有成功采用过该副本的编辑代次才有权结算它。句柄相等并不代表
    // 用户采用了另一份稿件，更不能保留一个待比较的确认句柄跨越路径复用。
    for (const previous of this.failed) {
      if (previous.conflict || previous.generation !== item.generation) continue;
      if (previous.sequence > item.sequence) return;
      this.failed.delete(previous);
    }
    if (status === "failed") this.failed.add(item);
    this.publish();
  }

  // 在异步打开开始时记录在途版本，防止读取期间保存先结束而遗漏后续输入。
  public latest(snapshot: Snapshot) {
    let latest: Attempt | undefined;
    for (const item of [...this.pending, ...this.failed]) {
      if (item.generation !== snapshot.documentGeneration || item.conflict) continue;
      if (!latest || item.sequence > latest.sequence) latest = item;
    }
    return latest;
  }

  public leave(snapshot: Snapshot, started?: Attempt) {
    this.guard = undefined;
    if (this.sourceConflict?.generation === snapshot.documentGeneration) {
      const copy = this.protectSource(this.sourceConflict.handle, snapshot);
      this.sourceConflict = undefined;
      return copy;
    }
    // 读取另一文件时，打开之初的失败可能已经由同代的新保存结清。
    if (
      this.confirmed?.generation === snapshot.documentGeneration &&
      this.confirmed.revision === snapshot.contentRevision
    )
      return;
    const last = this.latest(snapshot) ?? started;
    if (!last || snapshot.contentRevision <= last.revision || last.markdown === snapshot.markdown)
      return;
    // 新输入没有写入请求，不把它当作已确认或可自动回灌的检查点。
    // 给它独立的导出编号，旧请求返回也不能结清这份稿件。
    last.conflict = true;
    const copy: Attempt = {
      ...last,
      guard: undefined,
      sequence: ++this.sequence,
      revision: snapshot.contentRevision,
      markdown: snapshot.markdown,
      conflict: true,
    };
    this.failed.add(copy);
    this.publish();
    return copy;
  }

  // 比较期间打开请求可能已被取消。只有 replaceDocument 成功才能结清、迁移或隔离副本。
  public async prepare(handle: Handle, content: string, current: Snapshot, raw?: Uint8Array) {
    const matches: Attempt[] = [];
    const unknown: Attempt[] = [];
    for (const item of this.failed) {
      const relation = await compareEntries(item.handle, handle);
      if (relation === "same") matches.push(item);
      if (relation === "unknown") unknown.push(item);
    }
    const latest = matches
      .filter((item) => !item.conflict)
      .toSorted((a, b) => b.sequence - a.sequence)[0];
    const newerInput =
      latest &&
      latest.generation === current.documentGeneration &&
      current.contentRevision > latest.revision;
    const verified = latest && content === latest.markdown;
    const restore =
      latest &&
      !verified &&
      latest.baseline === content &&
      !unknown.some((item) => item.sequence > latest.sequence);
    return {
      newerInput,
      markdown: restore ? latest.markdown : content,
      commit: (next: Snapshot) => {
        this.baselines.set(handle, { text: content, raw });
        for (const item of unknown) item.conflict = true;
        for (const item of matches) {
          // 独立冲突稿只接受当前有效条目逐字相符的读回证明。
          if (item.markdown === content) this.failed.delete(item);
          else if (item === latest && restore) {
            // 可信重开后绑定实际的新包装，后续保存无需再次跨包装推断身份。
            item.uncertain = false;
            item.handle = handle;
            item.generation = next.documentGeneration;
            item.revision = next.contentRevision;
          } else item.conflict = true;
        }
        this.publish();
      },
    };
  }

  public async prepareDeletion(mutation: WebEntryMutation) {
    const affected: Attempt[] = [];
    for (const item of this.failed) {
      try {
        if (await mutation.sourcePath(item.handle)) affected.push(item);
      } catch {
        // 身份无法核实时也要隔离旧稿，避免同名重建后误恢复。
        affected.push(item);
      }
    }
    return (deleted?: Snapshot) => {
      if (deleted) {
        const copy = this.leave(deleted);
        if (copy) this.isolate(copy);
      }
      for (const item of affected) this.isolate(item);
      this.publish();
    };
  }
}
