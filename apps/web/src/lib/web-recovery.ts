import type { DocumentState } from "@md-editor/core";
import { t } from "@md-editor/i18n";
import {
  sourceConflictError,
  type SourceCheckFailure,
  type verifyTreeFile,
  type WebEntryMutation,
} from "./web-entry-mutation";
import { readHandle } from "./web-file-system";
import { compareEntries, type FileSystemFileHandleLike as Handle } from "./web-directory";

type Snapshot = ReturnType<DocumentState["getSnapshot"]>;
export type VerifyOriginal = () => ReturnType<typeof verifyTreeFile>;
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
  baseline: Uint8Array;
  submitted?: Uint8Array;
  uncertain?: boolean;
  sources: Set<WebEntryMutation>;
  verifiedSources: Set<WebEntryMutation>;
  status?: "confirmed" | "failed" | "ignored";
  retainOnFailure?: boolean;
  sourceFailure?: SourceCheckFailure;
  conflict?: boolean;
  binding?: SaveBinding;
  verifiedOriginal?: OriginalCheck;
}

interface OriginalCheck {
  readonly verify?: VerifyOriginal;
  readonly baseline?: Uint8Array;
}

interface SaveBinding {
  readonly handle: Handle;
  readonly generation: number;
  original?: OriginalCheck;
}

interface Refusals {
  handle: Handle;
  generation: number;
  sources: Set<WebEntryMutation>;
}

const utf8 = new TextEncoder();

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a === b || (a.length === b.length && a.every((byte, i) => byte === b[i]));
}

function fileBytes(content: string, raw?: Uint8Array) {
  return raw ?? utf8.encode(content);
}

/** 仅保存本页的未确认版本。脱离原条目的副本只允许手动导出。 */
export class WebRecovery {
  private sequence = 0;
  private confirmed?: { generation: number; revision: number };
  private readonly pending = new Set<Attempt>();
  private readonly failed = new Set<Attempt>();
  private readonly detached = new Set<RecoveryCopy>();
  private readonly baselines = new WeakMap<Handle, Uint8Array>();
  private refusals?: Refusals;
  private saveBinding?: SaveBinding;
  private sourceConflict?: { handle: Handle; generation: number; failure: SourceCheckFailure };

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
      baseline: this.baselines.get(handle) ?? utf8.encode(snapshot.savedMarkdown),
      sources: new Set(),
      verifiedSources: new Set(),
    };
  }

  // 每次请求入队时捕获检查。改名前已经在途的保存不得解除之后设置的保护。
  public guardNextSave(handle: Handle, generation: number, source: WebEntryMutation) {
    if (this.conflictsWith(handle, generation)) return;
    const binding = this.saveBinding;
    if (binding?.handle === handle && binding.generation === generation && binding.original) {
      // 已经进入 close 的旧保存只能结清它实际核验的记录。
      binding.original = { ...binding.original };
    }
    if (this.refusals?.handle !== handle || this.refusals.generation !== generation) {
      this.refusals = { handle, generation, sources: new Set() };
    }
    const { sources } = this.refusals;
    for (const previous of sources) {
      if (source.sameBinding(previous)) {
        sources.delete(previous);
        break;
      }
    }
    sources.add(source);
    // 正在等待或暂存的写入也要在 close 前纳入本次拒绝。
    for (const item of this.pending) {
      if (item.handle === handle && item.generation === generation) item.sources.add(source);
    }
  }

  private removeSource(item: Attempt, source: WebEntryMutation) {
    const refusals = this.refusals;
    if (refusals?.handle === item.handle && refusals.generation === item.generation) {
      refusals.sources.delete(source);
      if (!refusals.sources.size) this.refusals = undefined;
    }
  }

  public begin(handle: Handle, snapshot: Snapshot): Attempt {
    const item = this.checkpoint(handle, snapshot);
    if (this.saveBinding?.handle !== handle || this.saveBinding.generation !== item.generation) {
      this.saveBinding = { handle, generation: item.generation };
    }
    item.binding = this.saveBinding;
    const refusals = this.refusals;
    if (refusals?.handle === handle && refusals.generation === item.generation) {
      item.sources = new Set(refusals.sources);
    }
    this.pending.add(item);
    return item;
  }

  public conflictsWith(handle: Handle, generation: number) {
    if (this.sourceConflict?.handle === handle && this.sourceConflict.generation === generation) {
      return this.sourceConflict.failure;
    }
  }

  // 冲突只约束已验证的活动绑定。未采用的稿件仍各自保留，显式重开只读磁盘。
  public protectSource(
    handle: Handle,
    snapshot: Snapshot,
    attempt?: Attempt,
    failure: SourceCheckFailure = "changed",
  ) {
    if (failure !== "unverified" && !attempt?.binding?.original) {
      this.sourceConflict = { handle, generation: snapshot.documentGeneration, failure };
      if (this.refusals?.generation === snapshot.documentGeneration) this.refusals = undefined;
    }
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

  public beforeWrite(item: Attempt, markdown: string, verifyOriginal?: VerifyOriginal) {
    // 保存请求可能在排队时已有前一版本成功落盘。
    const confirmed = this.baselines.get(item.handle);
    item.baseline = confirmed ?? item.baseline;
    item.submitted = utf8.encode(markdown);
    const previous = [...this.failed].find(
      (copy) => !copy.conflict && copy.generation === item.generation,
    );
    const unconfirmed = previous?.uncertain ? previous.submitted : undefined;
    // 同一代次的排队请求在实际执行时共享原绑定；离开后旧请求只持有旧代的记录。
    const binding = item.binding!;
    let expected = confirmed;
    let requiresSourceBytes = false;
    const stop = (failure: SourceCheckFailure): never => {
      item.sourceFailure = failure;
      item.conflict = true;
      throw sourceConflictError(undefined, failure);
    };
    return async (phase: "before-stream" | "before-close") => {
      const checked = new Set<WebEntryMutation>();
      do {
        for (const source of item.sources) {
          if (checked.has(source)) continue;
          checked.add(source);
          const relation = await source.checkSource(item.handle);
          if (relation === "changed") stop("rebound");
          if (relation === "unverified") stop("unverified");
          if (relation === "different") {
            this.removeSource(item, source);
            item.sources.delete(source);
            continue;
          }
          if (relation === "unknown") {
            binding.original ??= { verify: verifyOriginal, baseline: confirmed };
          }
          if (relation === "same" && binding.original && !binding.original.verify) {
            // 单文件选择器没有根目录。身份恢复后，可用已验证的树别名核对同一原件。
            binding.original = {
              ...binding.original,
              verify: async () => {
                const current = await source.checkSource(binding.handle);
                if (current === "changed") return "different";
                return current === "same" ? "same" : "unknown";
              },
            };
          }
          requiresSourceBytes = true;
          item.verifiedSources.add(source);
        }
        const original = binding.original;
        // 原绑定核验与候选集合分别结算。失败后，下一次实际保存仍需验证。
        if (original) {
          const relation = await original.verify?.();
          if (relation === "different") stop("rebound");
          if (relation !== "same") stop("unverified");
        }
        if (original || requiresSourceBytes) {
          const baseline = (original ? original.baseline : expected) ?? stop("unverified");
          const { content, raw } = await readHandle(item.handle).catch(() => stop("unverified"));
          const bytes = fileBytes(content, raw);
          if (!sameBytes(bytes, baseline)) {
            // 只在开流前接受已知的旧提交内容，盘面本身不能提供新基线。
            if (
              original ||
              phase !== "before-stream" ||
              !unconfirmed ||
              !sameBytes(bytes, unconfirmed)
            )
              stop("changed");
            expected = unconfirmed;
          }
          item.baseline = original ? baseline : (expected ?? baseline);
        } else if (previous) {
          const { content, raw } = await readHandle(item.handle);
          const bytes = fileBytes(content, raw);
          if (!sameBytes(bytes, item.baseline)) {
            if (phase !== "before-stream" || !unconfirmed || !sameBytes(bytes, unconfirmed)) {
              throw new Error(t("externalConflict.title"));
            }
            item.baseline = unconfirmed;
            expected = unconfirmed;
          }
        }
        item.verifiedOriginal = original;
      } while (
        binding.original !== item.verifiedOriginal ||
        [...item.sources].some((source) => !checked.has(source))
      );
    };
  }

  public finish(item: Attempt, status: NonNullable<Attempt["status"]>, uncertain = false) {
    item.status = status;
    item.uncertain = uncertain;
    this.pending.delete(item);
    if (status === "confirmed") {
      for (const source of item.verifiedSources) this.removeSource(item, source);
      const binding = item.binding;
      if (binding?.original && item.verifiedOriginal && item.submitted) {
        // 保留较新请求的保护，只用本次已提交的字节推进其确认基线。
        binding.original =
          binding.original === item.verifiedOriginal
            ? undefined
            : { ...binding.original, baseline: item.submitted };
      }
    }
    item.binding = undefined;
    item.verifiedOriginal = undefined;
    item.sources.clear();
    item.verifiedSources.clear();
    const retain = status !== "confirmed" && item.retainOnFailure;
    if (retain) item.conflict = true;
    if (status === "ignored" && !retain) return;
    if (status === "confirmed") {
      if (item.submitted) this.baselines.set(item.handle, item.submitted);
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
    if (status === "failed" || retain) this.failed.add(item);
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

  public leave(
    snapshot: Snapshot,
    started?: Attempt,
    reopened?: { handle: Handle; content: string; raw?: Uint8Array },
  ) {
    const refusals = this.refusals;
    this.refusals = undefined;
    const conflict = this.sourceConflict;
    this.sourceConflict = undefined;
    const binding = this.saveBinding;
    this.saveBinding = undefined;
    const original = binding?.generation === snapshot.documentGeneration && binding.original;
    const refused = refusals?.generation === snapshot.documentGeneration ? refusals : undefined;
    const handle = original ? binding.handle : refused?.handle;
    const pending = handle
      ? [...this.pending].filter(
          (item) => item.generation === snapshot.documentGeneration && item.handle === handle,
        )
      : [];
    // 离开已经生效。比较拒绝来源之前，先阻止迟到的失败被重开自动采用。
    for (const item of pending) item.retainOnFailure = true;
    // 读取另一文件时，打开之初的失败可能已经由同代的新保存结清。
    if (
      this.confirmed?.generation === snapshot.documentGeneration &&
      this.confirmed.revision === snapshot.contentRevision
    )
      return {};
    const last = this.latest(snapshot) ?? started;
    if (last && snapshot.contentRevision > last.revision && last.markdown !== snapshot.markdown) {
      // 新输入没有写入请求。给它独立的导出编号，旧请求返回也不能结清这份稿件。
      last.conflict = true;
      const copy = this.checkpoint(last.handle, snapshot);
      copy.conflict = true;
      this.failed.add(copy);
      this.publish();
      return { copy };
    }
    if (conflict?.generation === snapshot.documentGeneration) {
      const copy = this.protectSource(conflict.handle, snapshot, undefined, conflict.failure);
      this.sourceConflict = undefined;
      return { copy };
    }
    if (snapshot.isDirty && handle) {
      return {
        verify: this.retainProtectedDraft(
          handle,
          original ? undefined : refused?.sources,
          snapshot,
          last,
          pending,
          reopened,
        ),
      };
    }
    return {};
  }

  private async retainProtectedDraft(
    handle: Handle,
    sources: ReadonlySet<WebEntryMutation> | undefined,
    snapshot: Snapshot,
    last: Attempt | undefined,
    pending: readonly Attempt[],
    reopened?: { handle: Handle; content: string; raw?: Uint8Array },
  ) {
    // 只需要判断拒绝是否涉及旧绑定，切换时无需为它重新读盘。
    let related = !sources;
    for (const source of sources ?? []) {
      try {
        if (!(await source.sourcePath(handle))) continue;
      } catch {
        // 无法证明无关时仍保留正文，以免切换丢失唯一副本。
      }
      related = true;
      break;
    }
    if (!related) {
      // 已在比较完成前失败的稿件保持独立，避免旧核验改变已经打开的新会话。
      for (const item of pending) {
        if (this.pending.has(item)) item.retainOnFailure = false;
      }
      return;
    }
    if (
      reopened &&
      sameBytes(fileBytes(reopened.content, reopened.raw), utf8.encode(snapshot.markdown)) &&
      (await compareEntries(handle, reopened.handle)) === "same"
    )
      return;
    if (last?.markdown === snapshot.markdown && last.status === "confirmed") return;
    const submitted = pending.at(-1);
    if (submitted?.markdown === snapshot.markdown) {
      if (
        submitted.status === "confirmed" ||
        this.pending.has(submitted) ||
        this.failed.has(submitted)
      )
        return;
    }
    const existing = [...this.failed].find(
      (item) =>
        item.generation === snapshot.documentGeneration && item.markdown === snapshot.markdown,
    );
    // 离开前已失败的检查点保留可信重开资格。
    if (existing) return;
    const copy = this.checkpoint(handle, snapshot);
    // 新输入没有写入请求，不把它当作已确认或可自动回灌的检查点。
    copy.conflict = true;
    this.failed.add(copy);
    this.publish();
  }

  // 比较期间打开请求可能已被取消。只有 replaceDocument 成功才能结清、迁移或隔离副本。
  public async prepare(handle: Handle, content: string, current: Snapshot, raw?: Uint8Array) {
    const bytes = fileBytes(content, raw);
    const isOnDisk = (item: Attempt) =>
      sameBytes(bytes, item.submitted ?? utf8.encode(item.markdown));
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
    const verified = latest && isOnDisk(latest);
    const restore =
      latest &&
      !verified &&
      sameBytes(latest.baseline, bytes) &&
      !unknown.some((item) => item.sequence > latest.sequence);
    return {
      newerInput,
      markdown: restore ? latest.markdown : content,
      commit: (next: Snapshot) => {
        this.baselines.set(handle, bytes);
        for (const item of unknown) item.conflict = true;
        for (const item of matches) {
          // 独立冲突稿只接受当前有效条目逐字相符的读回证明。
          if (isOnDisk(item)) this.failed.delete(item);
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
        const { copy } = this.leave(deleted);
        if (copy) this.isolate(copy);
      }
      for (const item of affected) this.isolate(item);
      this.publish();
    };
  }
}
