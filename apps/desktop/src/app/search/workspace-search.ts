import { normalizeLineEndings } from "@md-editor/shared";
import { sameLiveRevision } from "./workspace-search-scope";
import { findWorkspaceMatches, literalSearchPattern } from "./workspace-search-matches";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchCandidate,
  type WorkspaceSearchDiskDocument,
  type WorkspaceSearchLiveDocument,
  type WorkspaceSearchOrigin,
  type WorkspaceSearchOriginResolution,
  type WorkspaceSearchScope,
  type WorkspaceSearchGroup,
  type WorkspaceSearchIssue,
  type WorkspaceSearchIssueReason,
  type WorkspaceSearchPorts,
  type WorkspaceSearchProgress,
  type WorkspaceSearchRead,
  type WorkspaceSearchResolution,
  type WorkspaceSearchResult,
  type WorkspaceSearchSource,
  type WorkspaceTextSearch,
} from "./workspace-search-types";

const READ_CONCURRENCY = 6;
const MAX_QUERY_LENGTH = 4096;
const ISSUE_SAMPLE_LIMIT = 100;
const BATCH_SIZE = 20;
const BATCH_INTERVAL_MS = 16;
const INTERACTION_BUDGET_MS = 8;

interface SearchLimits {
  readonly totalPreviews: number;
  readonly previewsPerFile: number;
}

const defaultLimits: SearchLimits = { totalPreviews: 1000, previewsPerFile: 100 };

/** In-flight native calls keep their slots until they settle, even after cancellation. */
function createReadQueue() {
  let inFlight = 0;
  const waiting = new Set<() => void>();

  async function acquire(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    if (inFlight < READ_CONCURRENCY) {
      inFlight += 1;
      return true;
    }
    return new Promise((resolve) => {
      const grant = () => {
        signal.removeEventListener("abort", cancel);
        resolve(true);
      };
      const cancel = () => {
        waiting.delete(grant);
        resolve(false);
      };
      waiting.add(grant);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  return async function withReadSlot<T>(
    signal: AbortSignal,
    job: () => Promise<T>,
  ): Promise<T | undefined> {
    if (!(await acquire(signal))) return;
    try {
      if (!signal.aborted) return await job();
    } finally {
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else {
        inFlight -= 1;
      }
    }
  };
}

// A reopened search panel shares native capacity with calls from its previous instance.
const withReadSlot = createReadQueue();
let lastGeneration = 0;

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

function emptyIssueCounts(): Record<WorkspaceSearchIssueReason, number> {
  return {
    "too-large": 0,
    missing: 0,
    "outside-workspace": 0,
    unsupported: 0,
    changed: 0,
    "invalid-utf8": 0,
    "read-failed": 0,
  };
}

function createProgress() {
  return {
    scannedFiles: 0,
    matchedFiles: 0,
    totalMatches: 0,
    returnedMatches: 0,
    skippedFiles: 0,
    issueCounts: emptyIssueCounts(),
  };
}

function snapshotProgress(counters = createProgress()): WorkspaceSearchProgress {
  const { scannedFiles, matchedFiles, totalMatches, returnedMatches, skippedFiles, issueCounts } =
    counters;
  return {
    scannedFiles,
    matchedFiles,
    totalMatches,
    returnedMatches,
    truncated: totalMatches > returnedMatches,
    issuesTruncated: skippedFiles > ISSUE_SAMPLE_LIMIT,
    issueCounts: { ...issueCounts },
  };
}

function exceedsByteLimit(markdown: string): boolean {
  // A UTF-16 code unit accounts for between one and three UTF-8 bytes on average.
  if (markdown.length > WORKSPACE_SEARCH_MAX_BYTES) return true;
  if (markdown.length <= WORKSPACE_SEARCH_MAX_BYTES / 3) return false;
  return new TextEncoder().encode(markdown).byteLength > WORKSPACE_SEARCH_MAX_BYTES;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Loaded =
  | {
      readonly kind: "live";
      readonly document: WorkspaceSearchLiveDocument;
      readonly filePath: string | null;
    }
  | { readonly kind: "read"; readonly document: WorkspaceSearchDiskDocument }
  | {
      readonly kind: "skipped";
      readonly reason: WorkspaceSearchIssueReason;
      readonly filePath?: string;
      readonly message?: string;
    };

type Session = Pick<WorkspaceSearchScope, "rootPath" | "session">;
type OriginRecord = {
  readonly session: Session;
  readonly memberId: string;
  readonly canonicalPath: string;
  readonly version: string;
  readonly retained: AbortController;
};
type StaleReason = Extract<WorkspaceSearchOriginResolution, { kind: "stale" }>["reason"];

function sameSession(left: Session, right: Session | null): boolean {
  return right?.session === left.session && right.rootPath === left.rootPath;
}

function liveIdentity({
  filePath,
  documentGeneration,
  contentRevision,
}: WorkspaceSearchLiveDocument) {
  return { filePath, documentGeneration, contentRevision };
}

export function createWorkspaceTextSearch(
  ports: WorkspaceSearchPorts,
  limits: SearchLimits = defaultLimits,
): WorkspaceTextSearch {
  type Query = {
    generation: number;
    scope: WorkspaceSearchScope | null;
    live: ReturnType<typeof liveIdentity>;
    controller: AbortController;
  };
  let current: Query | null = null;
  const lifetime = new AbortController();
  let origins = new WeakMap<WorkspaceSearchOrigin, OriginRecord>();
  let liveMember: { session: number; memberId: string; canonicalPath: string } | null = null;
  const scopeListeners = new Set<() => void>();
  const pendingChecks = new Set<() => void>();
  let observedScope = ports.getScope();
  const unsubscribe = ports.subscribeToScopeChange(() => {
    const latest = ports.getScope();
    if (
      latest?.session !== observedScope?.session ||
      latest?.rootPath !== observedScope?.rootPath
    ) {
      origins = new WeakMap();
    }
    if (latest?.tree !== observedScope?.tree || latest?.session !== observedScope?.session)
      liveMember = null;
    observedScope = latest;
    if (current && !queryScopeIsCurrent(current)) cancel();
    for (const check of pendingChecks) check();
    for (const callback of scopeListeners) callback();
  });

  function cancel(): void {
    const old = current;
    current = null;
    old?.controller.abort();
  }

  function queryScopeIsCurrent(query: Query): boolean {
    const latest = ports.getScope();
    const scope = query.scope;
    return (
      latest?.rootPath === scope?.rootPath &&
      latest?.session === scope?.session &&
      latest?.tree === scope?.tree &&
      sameLiveRevision(query.live, ports.getDocument())
    );
  }

  function isCurrent(generation: number): boolean {
    return current?.generation === generation && queryScopeIsCurrent(current);
  }

  function targetIsLive(canonicalPath: string, filePath: string | null): boolean {
    return filePath !== null && ports.pathIdentity(canonicalPath) === ports.pathIdentity(filePath);
  }

  function memberIn(session: Session, memberId: string): WorkspaceSearchCandidate | undefined {
    const scope = ports.getScope();
    return scope && sameSession(session, scope) ? scope.getCandidate(memberId) : undefined;
  }

  async function load(
    session: Session,
    memberId: string,
    signal: AbortSignal,
    metadataOnly = false,
    stillValid = () => true,
  ): Promise<Loaded | undefined> {
    if (signal.aborted || !stillValid()) return;
    const initial = memberIn(session, memberId);
    if (!initial) return { kind: "skipped", reason: "missing" };
    if (initial.path === null) {
      return { kind: "live", document: ports.getDocument(), filePath: null };
    }
    let reply: WorkspaceSearchRead | undefined;
    try {
      reply = await withReadSlot(signal, async () => {
        if (!stillValid()) return;
        const path = memberIn(session, memberId)?.path;
        return path
          ? ports.read(session.rootPath, path, metadataOnly, ports.getDocument().filePath)
          : { kind: "skipped", reason: "missing" };
      });
    } catch (error) {
      return { kind: "skipped", reason: "read-failed", message: describeError(error) };
    }
    if (signal.aborted || !stillValid()) return;
    if (!memberIn(session, memberId)) return { kind: "skipped", reason: "missing" };
    if (!reply) return;

    const canonical = reply.kind === "read" ? reply.document.filePath : reply.filePath;
    const live = ports.getDocument();
    // Identity is the canonical path of the actual opened handle, never the tree spelling.
    if (canonical && targetIsLive(canonical, live.filePath)) {
      return { kind: "live", document: live, filePath: canonical };
    }
    if (reply.kind === "eligible") return { kind: "skipped", reason: "changed" };
    if (reply.kind === "read" && !reply.document.version?.trim()) {
      return { kind: "skipped", reason: "read-failed", message: "Missing workspace file version" };
    }
    return reply;
  }

  function start(
    request: Parameters<WorkspaceTextSearch["start"]>[0],
    onBatch?: Parameters<WorkspaceTextSearch["start"]>[1],
  ) {
    cancel();
    const scope = lifetime.signal.aborted ? null : ports.getScope();
    const controller = new AbortController();
    const { signal } = controller;
    const generation = ++lastGeneration;
    const queryRun: Query = {
      generation,
      scope,
      live: liveIdentity(ports.getDocument()),
      controller,
    };
    const base = { generation, rootPath: scope?.rootPath ?? null };
    if (!lifetime.signal.aborted) current = queryRun;
    const query = normalizeLineEndings(request.query);

    function finish(
      status: WorkspaceSearchResult["status"],
      progress = snapshotProgress(),
    ): WorkspaceSearchResult {
      return { ...base, status, progress };
    }

    function validate(): boolean {
      if (signal.aborted) return false;
      if (isCurrent(generation)) return true;
      if (current === queryRun) cancel();
      return false;
    }

    async function scan(): Promise<WorkspaceSearchResult> {
      if (lifetime.signal.aborted) return finish("cancelled");
      if (!query) return finish("empty-query");
      if (!scope) return finish("no-workspace");
      if (query.length > MAX_QUERY_LENGTH) return finish("query-too-long");
      const scanScope = scope;
      const pattern = literalSearchPattern(query, request.caseSensitive ?? false);
      const queue = scope.candidates[Symbol.iterator]();
      const yieldWhenBusy = createYieldBudget();
      const counters = createProgress();
      // A failed snapshot cannot settle a known target while another visible alias
      // can still read it. Retain only identity and issue metadata until the scan ends.
      const targets = new Map<string, WorkspaceSearchIssue | null>();
      let issueSamples = 0;
      let groups: WorkspaceSearchGroup[] = [];
      let issues: WorkspaceSearchIssue[] = [];
      let lastBatchAt = -Infinity;
      let publishedMatch = false;

      function publish(force = false): void {
        if (!validate()) return;
        const pending = groups.length + issues.length;
        if (!pending) return;
        const now = performance.now();
        const firstMatch = !publishedMatch && groups.length > 0;
        if (!force && !firstMatch && pending < BATCH_SIZE && now - lastBatchAt < BATCH_INTERVAL_MS)
          return;
        lastBatchAt = now;
        publishedMatch ||= groups.length > 0;
        const batch = { ...base, groups, issues, progress: snapshotProgress(counters) };
        groups = [];
        issues = [];
        onBatch?.(batch);
      }

      function recordIssue(issue: WorkspaceSearchIssue): void {
        counters.skippedFiles += 1;
        counters.issueCounts[issue.reason] += 1;
        if (issueSamples >= ISSUE_SAMPLE_LIMIT) return;
        issueSamples += 1;
        issues.push(issue);
      }

      function acceptIssue(
        candidate: WorkspaceSearchCandidate,
        reason: WorkspaceSearchIssueReason,
        target?: string,
        message?: string,
      ): void {
        const issue = { id: candidate.id, path: candidate.path, reason, message };
        if (target === undefined) {
          recordIssue(issue);
        } else if (!targets.has(target)) {
          targets.set(target, issue);
        }
      }

      async function accept(candidate: WorkspaceSearchCandidate, loaded: Loaded): Promise<void> {
        if (loaded.kind === "skipped") {
          acceptIssue(
            candidate,
            loaded.reason,
            loaded.filePath ? ports.pathIdentity(loaded.filePath) : undefined,
            loaded.message,
          );
          return;
        }
        const canonical = loaded.kind === "live" ? loaded.filePath : loaded.document.filePath;
        const target = canonical === null ? candidate.id : ports.pathIdentity(canonical);
        if (targets.get(target) === null) return;
        if (loaded.kind === "live") {
          if (canonical !== null) {
            liveMember = {
              session: scanScope.session,
              memberId: candidate.id,
              canonicalPath: target,
            };
          }
          if (exceedsByteLimit(loaded.document.markdown)) {
            acceptIssue(candidate, "too-large", target);
            return;
          }
        }
        targets.set(target, null);
        const previewLimit = Math.min(
          limits.previewsPerFile,
          limits.totalPreviews - counters.returnedMatches,
        );
        const { matches, totalMatches } = await findWorkspaceMatches(
          loaded.document.markdown,
          pattern,
          previewLimit,
          signal,
          yieldWhenBusy,
        );
        if (!validate()) return;
        counters.scannedFiles += 1;
        if (!totalMatches) return;
        counters.matchedFiles += 1;
        counters.totalMatches += totalMatches;
        if (!matches.length) return;
        counters.returnedMatches += matches.length;
        const source: WorkspaceSearchSource =
          loaded.kind === "live"
            ? {
                kind: "live",
                filePath: canonical,
                documentGeneration: loaded.document.documentGeneration,
                contentRevision: loaded.document.contentRevision,
              }
            : {
                kind: "disk",
                version: loaded.document.version,
                filePath: loaded.document.filePath,
              };
        groups.push({ id: candidate.id, path: candidate.path, source, matches, totalMatches });
      }

      // Read ahead by six, but commit as soon as the next tree member settles. A late
      // tail cannot hold a confirmed prefix, and a fast alias cannot claim its owner.
      const pending: {
        candidate: WorkspaceSearchCandidate;
        result: Promise<Loaded | undefined>;
      }[] = [];
      function enqueue(): void {
        const next = queue.next();
        if (!next.done)
          pending.push({
            candidate: next.value,
            result: load(scanScope, next.value.id, signal, false, validate),
          });
      }
      for (let index = 0; index < READ_CONCURRENCY; index += 1) enqueue();
      while (pending.length && validate()) {
        const next = pending.shift()!;
        const loaded = await next.result;
        if (!validate()) break;
        if (loaded) await accept(next.candidate, loaded);
        if (!validate()) break;
        publish();
        if (!validate()) break;
        enqueue();
        const pause = yieldWhenBusy();
        if (pause) await pause;
      }
      if (!validate()) return finish("cancelled");
      for (const issue of targets.values()) {
        if (issue) recordIssue(issue);
      }
      publish(true);
      return validate() ? finish("complete", snapshotProgress(counters)) : finish("cancelled");
    }

    const done = new Promise<WorkspaceSearchResult>((finishRun) => {
      const cancelled = () => finishRun(finish("cancelled"));
      signal.addEventListener("abort", cancelled, { once: true });
      void scan().then(
        (result) => {
          signal.removeEventListener("abort", cancelled);
          finishRun(result);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", cancelled);
          finishRun({ ...finish("failed"), error: describeError(error) });
          controller.abort();
        },
      );
    });
    return { generation, done };
  }

  function guarded<T>(
    signals: readonly (AbortSignal | undefined)[],
    check: () => boolean,
    stale: () => T,
    job: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const recheck = () => {
      if (!check()) abort();
    };
    const linked = [lifetime.signal, ...signals];
    if (linked.some((signal) => signal?.aborted) || !check()) return Promise.resolve(stale());
    for (const signal of linked) signal?.addEventListener("abort", abort);
    pendingChecks.add(recheck);
    const cancelled = new Promise<T>((finishCancelled) => {
      controller.signal.addEventListener("abort", () => finishCancelled(stale()), { once: true });
    });
    return Promise.race([cancelled, job(controller.signal)]).finally(() => {
      pendingChecks.delete(recheck);
      for (const signal of linked) signal?.removeEventListener("abort", abort);
    });
  }

  function resolve(
    generation: number,
    group: WorkspaceSearchGroup,
    signal?: AbortSignal,
  ): Promise<WorkspaceSearchResolution> {
    const query = current;
    const scope = query?.scope;
    const stale = { kind: "stale" } as const;
    if (!query || !scope || !isCurrent(generation)) return Promise.resolve(stale);
    const valid = () => isCurrent(generation) && memberIn(scope, group.id)?.path === group.path;
    return guarded<WorkspaceSearchResolution>(
      [query.controller.signal, signal],
      valid,
      () => stale,
      async (request) => {
        const loaded = await load(scope, group.id, request, false, valid);
        if (request.aborted || !valid()) return stale;
        if (loaded?.kind === "live" && group.source.kind === "live") {
          const { filePath, documentGeneration, contentRevision } = loaded.document;
          if (
            group.source.filePath === loaded.filePath &&
            group.source.documentGeneration === documentGeneration &&
            group.source.contentRevision === contentRevision
          ) {
            return {
              kind: "live",
              path: filePath,
              revision: { documentGeneration, contentRevision },
            };
          }
        }
        if (
          loaded?.kind === "read" &&
          group.source.kind === "disk" &&
          loaded.document.filePath === group.source.filePath &&
          loaded.document.version === group.source.version
        ) {
          return { kind: "disk", document: loaded.document };
        }
        return stale;
      },
    );
  }

  function originBaseline() {
    if (lifetime.signal.aborted) return;
    const scope = ports.getScope();
    const live = liveIdentity(ports.getDocument());
    if (!scope || live.filePath === null) return;
    const version = ports.expectedVersionFor(live.filePath);
    if (!version?.trim()) return;
    return {
      scope,
      live,
      filePath: live.filePath,
      canonicalPath: ports.pathIdentity(live.filePath),
      version,
    };
  }

  function resolveTreeMember({
    workspaceSession,
    path,
    signal,
  }: Parameters<WorkspaceTextSearch["resolveTreeMember"]>[0]): ReturnType<
    WorkspaceTextSearch["resolveTreeMember"]
  > {
    type Resolution = Awaited<ReturnType<WorkspaceTextSearch["resolveTreeMember"]>>;
    const scope = ports.getScope();
    if (lifetime.signal.aborted || signal?.aborted)
      return Promise.resolve({ kind: "stale", reason: "cancelled" });
    if (!scope || scope.session !== workspaceSession)
      return Promise.resolve({ kind: "stale", reason: "workspace-changed" });
    const member = scope.getMemberByPath(path);
    if (!member || member.path !== path)
      return Promise.resolve({ kind: "stale", reason: "missing" });
    const live = liveIdentity(ports.getDocument());
    const reason = (): Extract<Resolution, { kind: "stale" }>["reason"] | undefined => {
      if (lifetime.signal.aborted || signal?.aborted) return "cancelled";
      const latest = ports.getScope();
      if (!latest || !sameSession(scope, latest)) return "workspace-changed";
      if (latest.getCandidate(member.id)?.path !== path) return "missing";
      if (latest.tree !== scope.tree || !sameLiveRevision(live, ports.getDocument()))
        return "changed";
    };
    const valid = () => !reason();
    const stale = (): Resolution => ({ kind: "stale", reason: reason() ?? "cancelled" });
    return guarded<Resolution>([signal], valid, stale, async (request) => {
      const loaded = await load(scope, member.id, request, false, valid);
      if (request.aborted || !valid() || !loaded) return stale();
      if (loaded.kind === "skipped") return { kind: "stale", reason: loaded.reason };
      if (loaded.kind === "read")
        return { kind: "disk", document: loaded.document, isCurrent: valid };
      const { filePath, documentGeneration, contentRevision } = loaded.document;
      return {
        kind: "live",
        path: filePath,
        revision: { documentGeneration, contentRevision },
        isCurrent: valid,
      };
    });
  }

  function issueOrigin(
    session: Session,
    memberId: string,
    canonicalPath: string,
    version: string,
  ): WorkspaceSearchOrigin {
    const token = Object.freeze({}) as WorkspaceSearchOrigin;
    origins.set(token, {
      session: { rootPath: session.rootPath, session: session.session },
      memberId,
      canonicalPath,
      version,
      retained: new AbortController(),
    });
    return token;
  }

  function captureOrigin(): WorkspaceSearchOrigin | null {
    const baseline = originBaseline();
    if (!baseline) return null;
    const { scope, canonicalPath, version } = baseline;
    const direct = scope.getMemberByPath(canonicalPath);
    const verifiedAlias =
      liveMember?.session === scope.session && liveMember.canonicalPath === canonicalPath
        ? scope.getCandidate(liveMember.memberId)
        : undefined;
    const member = direct ?? verifiedAlias;
    return member ? issueOrigin(scope, member.id, canonicalPath, version) : null;
  }

  function captureOriginFromSource({
    sourcePath,
    signal,
  }: Parameters<
    WorkspaceTextSearch["captureOriginFromSource"]
  >[0]): Promise<WorkspaceSearchOrigin | null> {
    const baseline = originBaseline();
    if (!baseline) return Promise.resolve(null);
    const { scope, live, filePath, canonicalPath, version } = baseline;
    const member = scope.getMemberByPath(sourcePath);
    if (!member) return Promise.resolve(null);
    const valid = () =>
      sameLiveRevision(live, ports.getDocument()) &&
      ports.expectedVersionFor(filePath) === version &&
      !!memberIn(scope, member.id);
    return guarded<WorkspaceSearchOrigin | null>(
      [signal],
      valid,
      () => null,
      async (request) => {
        const loaded = await load(scope, member.id, request, true, valid);
        if (
          request.aborted ||
          !valid() ||
          loaded?.kind !== "live" ||
          loaded.filePath === null ||
          ports.pathIdentity(loaded.filePath) !== canonicalPath
        )
          return null;
        return issueOrigin(scope, member.id, canonicalPath, version);
      },
    );
  }

  function resolveOrigin({
    origin,
    signal,
  }: Parameters<
    WorkspaceTextSearch["resolveOrigin"]
  >[0]): Promise<WorkspaceSearchOriginResolution> {
    const record = origins.get(origin);
    if (!record) return Promise.resolve({ kind: "stale", reason: "invalid-origin" });
    const reason = (): StaleReason | undefined => {
      if (!sameSession(record.session, ports.getScope())) return "workspace-changed";
      if (!origins.has(origin)) return "invalid-origin";
      if (!memberIn(record.session, record.memberId)) return "missing";
      if (targetIsLive(record.canonicalPath, ports.getDocument().filePath)) return "live";
    };
    const stale = (): WorkspaceSearchOriginResolution => ({
      kind: "stale",
      reason: reason() ?? "cancelled",
    });
    return guarded<WorkspaceSearchOriginResolution>(
      [signal, record.retained.signal],
      () => !reason(),
      stale,
      async (request) => {
        const loaded = await load(record.session, record.memberId, request, false, () => !reason());
        if (request.aborted || reason() || !loaded) return stale();
        if (loaded.kind === "skipped") return { kind: "stale", reason: loaded.reason };
        if (loaded.kind === "live") return { kind: "stale", reason: "live" };
        if (
          ports.pathIdentity(loaded.document.filePath) !== record.canonicalPath ||
          loaded.document.version !== record.version
        )
          return { kind: "stale", reason: "changed" };
        return { kind: "disk", document: loaded.document };
      },
    );
  }

  return {
    start,
    isCurrent,
    cancel,
    resolve,
    resolveTreeMember,
    captureOrigin,
    captureOriginFromSource,
    resolveOrigin,
    releaseOrigin(origin) {
      const record = origins.get(origin);
      origins.delete(origin);
      record?.retained.abort();
    },
    subscribeToScopeChange(callback) {
      scopeListeners.add(callback);
      return () => {
        scopeListeners.delete(callback);
      };
    },
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      cancel();
      origins = new WeakMap();
      liveMember = null;
      unsubscribe();
      scopeListeners.clear();
    },
  };
}
