import { normalizeLineEndings } from "@md-editor/shared";
import { findWorkspaceMatches, literalSearchPattern } from "./workspace-search-matches";
import { projectSearchResults, type SearchContribution } from "./workspace-search-results";
import { sameLiveRevision } from "./workspace-search-scope";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  WORKSPACE_SEARCH_READ_CONCURRENCY,
  type WorkspaceSearchCandidate,
  type WorkspaceSearchDiskDocument,
  type WorkspaceSearchGroup,
  type WorkspaceSearchIssueReason,
  type WorkspaceSearchLiveDocument,
  type WorkspaceSearchPorts,
  type WorkspaceSearchResult,
  type WorkspaceSearchScope,
  type WorkspaceSearchSource,
  type WorkspaceTextSearch,
} from "./workspace-search-types";

const MAX_QUERY_LENGTH = 4096;
const BATCH_SIZE = 20;
const BATCH_INTERVAL_MS = 16;
const INTERACTION_BUDGET_MS = 8;
const DRAFT_REFRESH_MS = 200;

export interface SearchLimits {
  readonly totalPreviews: number;
  readonly previewsPerFile: number;
}

export type Loaded =
  | {
      readonly kind: "live";
      readonly document: WorkspaceSearchLiveDocument;
      readonly filePath: string | null;
      readonly searchStamp?: string | undefined;
    }
  | {
      readonly kind: "read";
      readonly document: WorkspaceSearchDiskDocument;
      readonly searchStamp?: string | undefined;
    }
  | {
      readonly kind: "skipped";
      readonly reason: WorkspaceSearchIssueReason;
      readonly filePath?: string;
      readonly message?: string;
    };

export type Session = Pick<WorkspaceSearchScope, "rootPath" | "session">;

export type SearchLoad = (
  session: Session,
  memberId: string,
  signal: AbortSignal,
  metadataOnly?: boolean,
  stillValid?: () => boolean,
  readDisk?: boolean,
) => Promise<Loaded | undefined>;

function createYieldBudget() {
  let resumedAt = performance.now();
  let paused: Promise<void> | undefined;
  return () => {
    if (performance.now() - resumedAt < INTERACTION_BUDGET_MS) return;
    // Yield to input even when an adapter resolves reads synchronously from memory.
    paused ??= new Promise<void>((resolve) => {
      setTimeout(() => {
        resumedAt = performance.now();
        paused = undefined;
        resolve();
      }, 0);
    });
    return paused;
  };
}

function exceedsByteLimit(markdown: string): boolean {
  // A UTF-16 code unit accounts for between one and three UTF-8 bytes on average.
  if (markdown.length > WORKSPACE_SEARCH_MAX_BYTES) return true;
  if (markdown.length <= WORKSPACE_SEARCH_MAX_BYTES / 3) return false;
  return new TextEncoder().encode(markdown).byteLength > WORKSPACE_SEARCH_MAX_BYTES;
}

type Entry = {
  value: SearchContribution;
  disk?: SearchContribution | undefined;
  diskEpoch?: number | undefined;
  checkedEpoch?: number;
  searchStamp?: string | undefined;
  draft?: Pick<WorkspaceSearchLiveDocument, "filePath" | "documentGeneration" | "contentRevision">;
};

/** Reuse old hits only for a stamped, fully verified disk group at the exact tree path. */
function hasReusableContribution(candidate: WorkspaceSearchCandidate, entry: Entry): boolean {
  return (
    Boolean(candidate.searchStamp) &&
    entry.searchStamp === candidate.searchStamp &&
    entry.value === entry.disk &&
    "group" in entry.value &&
    entry.value.group.path === candidate.path &&
    entry.value.group.source.filePath === candidate.path
  );
}

/**
 * The old projection may stay visible but inert while a full recheck rebuilds it.
 * Skipped/issue, alias and other contributions without reusable evidence are allowed here
 * because their hits are never reused; only stable membership/identity is required.
 */
function hasRetainableViewContribution(candidate: WorkspaceSearchCandidate, entry: Entry): boolean {
  if (entry.searchStamp !== undefined && entry.searchStamp !== candidate.searchStamp) return false;
  if ("group" in entry.value) {
    return entry.value.group.path === candidate.path;
  }
  if ("issue" in entry.value) {
    return entry.value.issue.id === candidate.id && entry.value.issue.path === candidate.path;
  }
  return false;
}

export function createWorkspaceSearchRun(options: {
  generation: number;
  scope: WorkspaceSearchScope | null;
  controller: AbortController;
  request: Parameters<WorkspaceTextSearch["start"]>[0];
  onBatch: Parameters<WorkspaceTextSearch["start"]>[1];
  onError: Parameters<WorkspaceTextSearch["start"]>[2];
  isCurrent: () => boolean;
  load: SearchLoad;
  rememberLiveMember: (session: number, memberId: string, canonicalPath: string) => void;
  ports: WorkspaceSearchPorts;
  limits: SearchLimits;
  disposed: boolean;
}) {
  const {
    generation,
    scope,
    controller,
    request,
    onBatch,
    onError,
    isCurrent,
    load,
    rememberLiveMember,
    ports,
    limits,
    disposed,
  } = options;
  const { signal } = controller;
  const targetIsLive = (canonicalPath: string, filePath: string | null) =>
    filePath !== null && ports.pathIdentity(canonicalPath) === ports.pathIdentity(filePath);
  const base = { generation, rootPath: scope?.rootPath ?? null };
  const query = normalizeLineEndings(request.query);
  const pattern =
    query.length <= MAX_QUERY_LENGTH
      ? literalSearchPattern(query, request.caseSensitive ?? false)
      : null;
  const yieldWhenBusy = createYieldBudget();
  const named = new Map<string, Entry>();
  let untitled: Entry | undefined;
  let complete = false;
  let migratedDraft = false;
  let failed = false;
  const empty = projectSearchResults([], limits.totalPreviews, false);
  let published = empty;
  let revision = 0;
  let lastBatchAt = -Infinity;
  let pending = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshVersion = 0;
  let refreshWork: AbortController | undefined;
  const dirtyPaths = new Set<string | null>();
  let verifiedTreeEpoch = 0;
  let treeEpoch = 0;
  let documentEpoch = 0;
  let draftRefreshAfter = 0;
  const changedDrafts = new Map<string, number>();

  const validate = () => !signal.aborted && isCurrent();

  function* contributions() {
    if (untitled) yield untitled.value;
    for (const entry of named.values()) yield entry.value;
  }

  function publish(replace: boolean) {
    if (!validate()) return;
    const next = projectSearchResults(contributions(), limits.totalPreviews, complete);
    const groups = replace ? next.groups : next.groups.slice(published.groups.length);
    const issues = replace ? next.issues : next.issues.slice(published.issues.length);
    published = next;
    revision++;
    pending = 0;
    lastBatchAt = performance.now();
    if (replace || groups.length || issues.length)
      onBatch?.({ ...base, revision, groups, issues, replace, progress: next.progress });
  }

  function sourceFor(loaded: Exclude<Loaded, { kind: "skipped" }>): WorkspaceSearchSource {
    if (loaded.kind === "read") {
      const { filePath, version } = loaded.document;
      return { kind: "disk", filePath, version };
    }
    const { filePath, document } = loaded;
    const version =
      filePath && document.isDirty === false ? ports.expectedVersionFor(filePath) : undefined;
    if (filePath && version?.trim()) return { kind: "disk", filePath, version };
    const { documentGeneration, contentRevision } = document;
    return { kind: "live", filePath, documentGeneration, contentRevision };
  }

  async function evaluate(
    candidate: WorkspaceSearchCandidate,
    loaded: Loaded,
    workSignal: AbortSignal,
    previous?: Entry,
  ): Promise<Entry> {
    const disk = previous?.disk;
    const diskEpoch = previous?.diskEpoch;
    const issue = (
      reason: WorkspaceSearchIssueReason,
      canonical?: string,
      message?: string,
    ): Entry => ({
      disk,
      diskEpoch,
      value: {
        target: canonical === undefined ? undefined : ports.pathIdentity(canonical),
        issue: { id: candidate.id, path: candidate.path, reason, message },
      },
    });
    if (loaded.kind === "skipped") return issue(loaded.reason, loaded.filePath, loaded.message);
    const draft =
      loaded.kind === "live"
        ? {
            filePath: loaded.document.filePath,
            documentGeneration: loaded.document.documentGeneration,
            contentRevision: loaded.document.contentRevision,
          }
        : undefined;
    const source = sourceFor(loaded);
    const searchStamp = loaded.searchStamp;
    const presentationId =
      previous && "group" in previous.value ? previous.value.group.presentationId : undefined;
    const target = source.filePath === null ? candidate.id : ports.pathIdentity(source.filePath);
    if (
      draft &&
      previous?.draft &&
      sameLiveRevision(draft, previous.draft) &&
      previous.value.target === target &&
      "group" in previous.value
    ) {
      const value = { target, group: { ...previous.value.group, source } };
      return { value, disk: source.kind === "disk" ? value : disk, diskEpoch, draft, searchStamp };
    }
    if (
      source.kind === "disk" &&
      disk &&
      "group" in disk &&
      disk.group.source.kind === "disk" &&
      disk.group.source.version === source.version &&
      disk.target === target
    ) {
      return { value: disk, disk, searchStamp, ...(draft ? { draft } : {}) };
    }
    if (loaded.kind === "live" && exceedsByteLimit(loaded.document.markdown)) {
      return issue("too-large", loaded.filePath ?? undefined);
    }
    const { matches, totalMatches } = await findWorkspaceMatches(
      loaded.document.markdown,
      pattern!,
      limits.previewsPerFile,
      workSignal,
      yieldWhenBusy,
    );
    const value = {
      target,
      group: {
        id: candidate.id,
        path: candidate.path,
        source,
        matches,
        totalMatches,
        ...(presentationId ? { presentationId } : {}),
      },
    };
    return {
      value,
      disk: source.kind === "disk" ? value : disk,
      diskEpoch,
      searchStamp,
      ...(draft ? { draft } : {}),
    };
  }

  function liveStillMatches(loaded: Loaded, candidate: WorkspaceSearchCandidate) {
    const live = ports.getDocument();
    if (loaded.kind === "live") {
      return (
        sameLiveRevision(loaded.document, live) &&
        loaded.document.isDirty === live.isDirty &&
        (loaded.filePath !== null || ports.getScope()?.untitled?.id === candidate.id)
      );
    }
    const canonical = loaded.kind === "read" ? loaded.document.filePath : loaded.filePath;
    return !canonical || !targetIsLive(canonical, live.filePath);
  }

  function setEntry(candidate: WorkspaceSearchCandidate, entry: Entry) {
    const checked = {
      ...entry,
      checkedEpoch: treeEpoch,
      diskEpoch: entry.disk === entry.value ? documentEpoch : entry.diskEpoch,
    };
    if (candidate.path === null) untitled = checked;
    else named.set(candidate.id, checked);
    if (
      scope &&
      "group" in entry.value &&
      entry.value.group.source.filePath !== null &&
      targetIsLive(entry.value.group.source.filePath, ports.getDocument().filePath)
    ) {
      rememberLiveMember(scope.session, candidate.id, entry.value.target);
    }
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!validate() || failed) return;
      if (request.isComposing?.()) {
        schedule(DRAFT_REFRESH_MS);
        return;
      }
      void update().catch((error: unknown) => {
        if (!validate()) return;
        failed = true;
        onError?.({
          ...base,
          revision,
          status: "failed",
          progress: published.progress,
          error: error instanceof Error ? error.message : String(error),
        });
        controller.abort();
      });
    }, delay);
  }

  function refresh(previous: WorkspaceSearchLiveDocument, treeChanged: boolean) {
    if (!scope || !query || query.length > MAX_QUERY_LENGTH || failed) return;
    const latest = ports.getDocument();
    const documentChanged =
      !sameLiveRevision(previous, latest) || previous.isDirty !== latest.isDirty;
    if (!documentChanged && !treeChanged) return;
    refreshVersion++;
    refreshWork?.abort();
    if (documentChanged) {
      const before = previous.filePath === null ? null : ports.pathIdentity(previous.filePath);
      const after = latest.filePath === null ? null : ports.pathIdentity(latest.filePath);
      dirtyPaths.add(before);
      dirtyPaths.add(after);
      // A retained disk read may have begun before a save while the file was open.
      if (
        after !== null &&
        latest.isDirty === false &&
        previous.documentGeneration === latest.documentGeneration &&
        (previous.isDirty === true || before !== after)
      )
        changedDrafts.set(after, ++documentEpoch);
      draftRefreshAfter = Date.now() + DRAFT_REFRESH_MS;
    }
    if (treeChanged) treeEpoch++;
    schedule(Math.max(0, draftRefreshAfter - Date.now()));
  }

  async function update() {
    if (!scope) return;
    const work = new AbortController();
    refreshWork = work;
    const version = refreshVersion;
    const epoch = treeEpoch;
    const live = ports.getDocument();
    const latest = ports.getScope();
    if (!latest) return;
    const liveTarget = live.filePath === null ? null : ports.pathIdentity(live.filePath);
    const still = () =>
      validate() &&
      !work.signal.aborted &&
      version === refreshVersion &&
      sameLiveRevision(live, ports.getDocument()) &&
      !request.isComposing?.();
    const mutations: Array<{ candidate: WorkspaceSearchCandidate; entry: Entry }> = [];

    for (const [id, entry] of named) {
      const candidate = latest.getCandidate(id);
      if (!candidate?.path) continue;
      const target = entry.value.target ?? ports.pathIdentity(candidate.path);
      const checkTree = verifiedTreeEpoch !== epoch && entry.checkedEpoch !== epoch;
      if (!checkTree && !dirtyPaths.has(target)) continue;
      if (!still()) break;
      const isLive = target === liveTarget;
      // A verified clean open or save can reuse its exact disk contribution.
      if (
        !checkTree &&
        isLive &&
        entry.value === entry.disk &&
        "group" in entry.value &&
        entry.value.group.source.kind === "disk" &&
        live.isDirty === false &&
        ports.expectedVersionFor(live.filePath!) === entry.value.group.source.version
      )
        continue;
      const diskMayHaveChanged = (changedDrafts.get(target) ?? 0) > (entry.diskEpoch ?? 0);
      if (!checkTree && !isLive && entry.disk && !diskMayHaveChanged) {
        if (entry.value !== entry.disk)
          mutations.push({ candidate, entry: { value: entry.disk, disk: entry.disk } });
        continue;
      }
      // Folder refresh has no changed-path receipt. A fresh version or canonical
      // handle is needed even when size/mtime are indistinguishable.
      const loaded =
        !checkTree && isLive && entry.value.target !== undefined
          ? { kind: "live" as const, document: live, filePath: live.filePath }
          : await load(scope, id, work.signal, false, still, checkTree);
      if (!loaded || !still()) break;
      let next = await evaluate(candidate, loaded, work.signal, entry);
      if (!still()) break;
      if (checkTree) {
        const disk = next.value;
        if (disk.target !== undefined && disk.target === liveTarget) {
          next = await evaluate(
            candidate,
            { kind: "live", document: live, filePath: live.filePath },
            work.signal,
            { ...entry, disk: next.disk },
          );
          // A clean buffer can have a different version from a new external disk snapshot.
          next.disk = disk;
          next.diskEpoch = documentEpoch;
        } else {
          next.disk = disk;
        }
      } else if (!isLive && diskMayHaveChanged) {
        // Saving and immediately navigating away can race the draft debounce.
        next.disk = next.value;
      }
      if (!still()) break;
      if (named.get(id) === entry) mutations.push({ candidate, entry: next });
    }

    let nextUntitled = untitled;
    if (dirtyPaths.has(null)) {
      const candidate = latest.untitled;
      nextUntitled = candidate
        ? await evaluate(
            candidate,
            { kind: "live", document: live, filePath: null },
            work.signal,
            untitled,
          )
        : undefined;
    }
    if (!still()) {
      if (validate() && version === refreshVersion) schedule(DRAFT_REFRESH_MS);
      return;
    }
    dirtyPaths.clear();
    verifiedTreeEpoch = epoch;
    const changed = mutations.length > 0 || nextUntitled !== untitled;
    if (nextUntitled !== untitled)
      untitled = nextUntitled && { ...nextUntitled, checkedEpoch: epoch };
    for (const { candidate, entry } of mutations) setEntry(candidate, entry);
    if (changed) publish(true);
  }

  /** Keep the old projection only while the exact save publication can still be proven. */
  function holdFirstSave() {
    if (!complete || failed || treeEpoch !== verifiedTreeEpoch) return false;
    clearTimeout(timer);
    refreshVersion++;
    refreshWork?.abort();
    return true;
  }

  /**
   * Ordered membership and identity evidence shared by body reuse and inert view retention.
   * Stamps must either agree on every existing member or be omitted consistently by the host;
   * an addition may not share a stamp with an existing member. Conflicting evidence is rejected.
   */
  function sameOrderedMembers(
    before: WorkspaceSearchScope,
    after: WorkspaceSearchScope,
    addition: WorkspaceSearchCandidate | undefined,
    contribution: (candidate: WorkspaceSearchCandidate, entry: Entry) => boolean,
  ): boolean {
    const previous = before.members[Symbol.iterator]();
    for (const candidate of after.members) {
      if (candidate.id === addition?.id) continue;
      const old = previous.next();
      if (old.done || old.value.id !== candidate.id || old.value.path !== candidate.path)
        return false;
      if (old.value.searchStamp !== candidate.searchStamp) return false;
      if (addition?.searchStamp !== undefined && candidate.searchStamp === addition.searchStamp)
        return false;
      const entry = named.get(candidate.id);
      if (!entry || !contribution(candidate, entry)) return false;
    }
    return Boolean(previous.next().done);
  }

  async function migrateFirstSave(
    next: WorkspaceSearchScope,
    candidate: WorkspaceSearchCandidate,
    saved: Extract<Loaded, { kind: "read" }>,
    draft: WorkspaceSearchLiveDocument,
    still: () => boolean,
  ): Promise<boolean> {
    const oldDraft = untitled;
    const oldGroup = oldDraft && "group" in oldDraft.value ? oldDraft.value.group : undefined;
    let evaluated: Entry;
    if (oldDraft?.draft && oldGroup && sameLiveRevision(oldDraft.draft, draft)) {
      const { filePath, version } = saved.document;
      const value = {
        target: ports.pathIdentity(filePath),
        group: {
          ...oldGroup,
          id: candidate.id,
          path: candidate.path,
          presentationId: oldGroup.id,
          source: { kind: "disk" as const, filePath, version },
        },
      };
      evaluated = { value, disk: value, searchStamp: saved.searchStamp };
    } else {
      evaluated = await evaluate(candidate, saved, signal);
    }
    if (!still()) return false;
    const previous = new Map(named);
    previous.set(candidate.id, { ...evaluated, checkedEpoch: treeEpoch, diskEpoch: documentEpoch });
    named.clear();
    for (const member of next.members) named.set(member.id, previous.get(member.id)!);
    untitled = undefined;
    dirtyPaths.clear();
    migratedDraft = true;
    publish(true);
    return true;
  }

  function enqueueRead(candidate: WorkspaceSearchCandidate) {
    return {
      epoch: treeEpoch,
      documentEpoch,
      loaded: load(scope!, candidate.id, signal, false, validate),
    };
  }

  async function scan(): Promise<WorkspaceSearchResult> {
    const finish = (status: WorkspaceSearchResult["status"], progress = empty.progress) => ({
      ...base,
      revision,
      status,
      progress,
    });
    if (disposed) return finish("cancelled");
    if (!query) return finish("empty-query");
    if (!scope) return finish("no-workspace");
    if (!pattern) return finish("query-too-long");

    function* candidates() {
      if (scope!.untitled) yield scope!.untitled;
      yield* scope!.members;
    }

    const queue = candidates();
    const reads: Array<{
      candidate: WorkspaceSearchCandidate;
      read: ReturnType<typeof enqueueRead>;
    }> = [];
    const accepted = new Map<string, SearchContribution>();
    function enqueue() {
      const next = queue.next();
      if (!next.done) reads.push({ candidate: next.value, read: enqueueRead(next.value) });
    }

    for (let index = 0; index < WORKSPACE_SEARCH_READ_CONCURRENCY; index++) enqueue();
    while (reads.length && validate()) {
      const { candidate, read } = reads.shift()!;
      let next = read;
      const currentCandidate = () => ports.getScope()?.getCandidate(candidate.id);
      while (validate() && currentCandidate()) {
        const loaded = await next.loaded;
        if (!validate() || !currentCandidate() || !loaded) break;
        const canonical =
          loaded.kind === "live"
            ? loaded.filePath
            : loaded.kind === "read"
              ? loaded.document.filePath
              : undefined;
        const target = canonical ? ports.pathIdentity(canonical) : candidate.id;
        const prior = accepted.get(target);
        const source = loaded.kind === "skipped" ? undefined : sourceFor(loaded);
        const cached =
          source &&
          prior &&
          "group" in prior &&
          ((source.kind === "disk" &&
            prior.group.source.kind === "disk" &&
            source.version === prior.group.source.version) ||
            (source.kind === "live" &&
              prior.group.source.kind === "live" &&
              sameLiveRevision(source, prior.group.source)))
            ? { ...prior, group: { ...prior.group, id: candidate.id, path: candidate.path } }
            : undefined;
        const entry: Entry = cached
          ? {
              value: cached,
              disk: source?.kind === "disk" ? cached : undefined,
              searchStamp: loaded.kind === "skipped" ? undefined : loaded.searchStamp,
            }
          : await evaluate(candidate, loaded, signal);
        if (!validate() || !currentCandidate()) break;
        if (
          next.epoch !== treeEpoch ||
          (changedDrafts.get(target) ?? 0) > next.documentEpoch ||
          !liveStillMatches(loaded, candidate)
        ) {
          // Refresh a raced candidate before it can enter the ordered prefix. An edit
          // to the same live target needs no additional native read.
          const latest = ports.getDocument();
          next =
            next.epoch === treeEpoch &&
            loaded.kind === "live" &&
            (loaded.filePath === null
              ? latest.filePath === null
              : targetIsLive(loaded.filePath, latest.filePath))
              ? {
                  epoch: treeEpoch,
                  documentEpoch,
                  loaded: Promise.resolve({ ...loaded, document: latest }),
                }
              : enqueueRead(candidate);
          continue;
        }
        setEntry(candidate, entry);
        if ("group" in entry.value) accepted.set(target, entry.value);
        const firstHit =
          "group" in entry.value &&
          entry.value.group.matches.length > 0 &&
          !published.groups.length;
        if (
          "group" in entry.value
            ? entry.value.group.matches.length > 0 &&
              published.progress.returnedMatches < limits.totalPreviews
            : entry.value.target === undefined
        ) {
          pending++;
          if (
            firstHit ||
            pending >= BATCH_SIZE ||
            performance.now() - lastBatchAt >= BATCH_INTERVAL_MS
          )
            publish(false);
        }
        break;
      }
      enqueue();
      const pause = yieldWhenBusy();
      if (pause) await pause;
    }
    if (!validate()) return finish("cancelled");
    complete = true;
    publish(false);
    return validate() ? finish("complete", published.progress) : finish("cancelled");
  }

  const begin = () =>
    new Promise<WorkspaceSearchResult>((finishRun) => {
      const cancelled = () => {
        clearTimeout(timer);
        refreshWork?.abort();
        finishRun({ ...base, revision, status: "cancelled", progress: empty.progress });
      };
      signal.addEventListener("abort", cancelled, { once: true });
      void scan().then(finishRun, (error: unknown) => {
        failed = true;
        clearTimeout(timer);
        refreshWork?.abort();
        finishRun({
          ...base,
          revision,
          status: "failed",
          progress: published.progress,
          error: error instanceof Error ? error.message : String(error),
        });
        controller.abort();
      });
    });
  return {
    begin,
    refresh,
    holdFirstSave,
    canReuseFirstSaveHits: (
      before: WorkspaceSearchScope,
      after: WorkspaceSearchScope,
      addition?: WorkspaceSearchCandidate,
    ) => sameOrderedMembers(before, after, addition, hasReusableContribution),
    canRetainFirstSaveView: (
      before: WorkspaceSearchScope,
      after: WorkspaceSearchScope,
      addition?: WorkspaceSearchCandidate,
    ) => sameOrderedMembers(before, after, addition, hasRetainableViewContribution),
    migrateFirstSave,
    canSkipSaveEcho: (before: WorkspaceSearchScope, after: WorkspaceSearchScope) =>
      migratedDraft && sameOrderedMembers(before, after, undefined, hasReusableContribution),
    canUseOpenDocument: (group: WorkspaceSearchGroup) =>
      (group.path === null ? untitled : named.get(group.id))?.checkedEpoch === treeEpoch,
  };
}
