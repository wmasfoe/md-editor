import { sameLiveRevision } from "./workspace-search-scope";
import {
  createWorkspaceSearchRun,
  type Loaded,
  type SearchLimits,
  type Session,
} from "./workspace-search-run";
import {
  WORKSPACE_SEARCH_READ_CONCURRENCY,
  type WorkspaceSearchCandidate,
  type WorkspaceSearchLiveDocument,
  type WorkspaceSearchOrigin,
  type WorkspaceSearchOriginResolution,
  type WorkspaceSearchScope,
  type WorkspaceSearchGroup,
  type WorkspaceSearchPorts,
  type WorkspaceSearchRead,
  type WorkspaceSearchResolution,
  type WorkspaceSearchScopeChange,
  type WorkspaceTextSearch,
} from "./workspace-search-types";

const defaultLimits: SearchLimits = { totalPreviews: 1000, previewsPerFile: 100 };

/** In-flight native calls keep their slots until they settle, even after cancellation. */
function createReadQueue() {
  let inFlight = 0;
  const waiting = new Set<() => void>();

  async function acquire(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    if (inFlight < WORKSPACE_SEARCH_READ_CONCURRENCY) {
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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

function sameMembership(previous: WorkspaceSearchScope | null, next: WorkspaceSearchScope | null) {
  if (previous?.session !== next?.session || previous?.rootPath !== next?.rootPath) return false;
  if (!previous || !next || previous.tree === next.tree) return true;
  const members = next.members[Symbol.iterator]();
  for (const old of previous.members) {
    const candidate = members.next();
    if (candidate.done || candidate.value.id !== old.id || candidate.value.path !== old.path)
      return false;
  }
  return Boolean(members.next().done);
}

function saveCheckpoint(document: WorkspaceSearchLiveDocument): string | null {
  const status = document.persistenceStatus;
  return status?.kind === "verified" ? status.checkpointId : null;
}

export function createWorkspaceTextSearch(
  ports: WorkspaceSearchPorts,
  limits: SearchLimits = defaultLimits,
): WorkspaceTextSearch {
  type Query = ReturnType<typeof createWorkspaceSearchRun> & {
    generation: number;
    scope: WorkspaceSearchScope | null;
    controller: AbortController;
  };
  type Handoff = {
    readonly query: Query;
    readonly scope: WorkspaceSearchScope;
    readonly draft: WorkspaceSearchLiveDocument;
    readonly refreshRequest: number;
    readonly externalChangeRevision: number;
    readonly isIntentCurrent: () => boolean;
    saved?: WorkspaceSearchLiveDocument;
    destination?: { scope: WorkspaceSearchScope; member: WorkspaceSearchCandidate };
  };
  type FirstSaveInspection =
    | { readonly kind: "retained" }
    | {
        readonly kind: "reverify";
        readonly change: Extract<WorkspaceSearchScopeChange, { kind: "first-save-reverify" }>;
      }
    | { readonly kind: "rejected" };
  let current: Query | null = null;
  let firstSave: Handoff | null = null;
  const lifetime = new AbortController();
  let origins = new WeakMap<WorkspaceSearchOrigin, OriginRecord>();
  let liveMember: { session: number; memberId: string; canonicalPath: string } | null = null;
  const scopeListeners = new Set<(change: WorkspaceSearchScopeChange) => void>();
  const pendingChecks = new Set<() => void>();
  let observedScope = ports.getScope();
  let observedDocument = ports.getDocument();

  const unsubscribe = ports.subscribeToScopeChange(() => {
    const previousScope = observedScope;
    const previousDocument = observedDocument;
    const latest = ports.getScope();
    const scopeChanged = !sameMembership(previousScope, latest);
    const treeChanged = latest?.tree !== previousScope?.tree;
    if (
      latest?.session !== previousScope?.session ||
      latest?.rootPath !== previousScope?.rootPath
    ) {
      origins = new WeakMap();
    }
    if (treeChanged || scopeChanged) liveMember = null;
    // Ordering contract: the saved document snapshot callback must be observed while the old
    // tree is still current so the same-tree branch can record handoff.saved. The folder
    // publication then supplies the savePublication receipt. Reversed, coalesced or late
    // notifications fail inspection and safely fall back to invalidation instead of guessing.
    observedScope = latest;
    observedDocument = ports.getDocument();
    const handoff = firstSave;
    const inspection = handoff ? inspectFirstSave(handoff, latest) : { kind: "rejected" as const };
    if (inspection.kind === "retained") {
      for (const check of pendingChecks) check();
      return;
    }
    if (handoff && (handoff.saved || scopeChanged || !handoff.isIntentCurrent())) firstSave = null;
    if (scopeChanged || handoff?.destination || inspection.kind === "reverify") {
      invalidateScope(inspection.kind === "reverify" ? inspection.change : { kind: "invalidate" });
    } else {
      const sameVerifiedFiles =
        treeChanged && previousScope && latest && current?.canSkipSaveEcho(previousScope, latest);
      current?.refresh(
        handoff?.saved ? handoff.draft : previousDocument,
        treeChanged && !sameVerifiedFiles,
      );
    }
    for (const check of pendingChecks) check();
  });

  function cancel(): void {
    const old = current;
    current = null;
    firstSave = null;
    old?.controller.abort();
  }

  function invalidateScope(change: WorkspaceSearchScopeChange = { kind: "invalidate" }): void {
    cancel();
    for (const callback of scopeListeners) callback(change);
  }

  function inspectFirstSave(
    handoff: Handoff,
    latest: WorkspaceSearchScope | null,
  ): FirstSaveInspection {
    const { scope, draft } = handoff;
    const saved = observedDocument;
    const path = saved.filePath;
    const checkpoint = saveCheckpoint(saved);
    if (
      !handoff.isIntentCurrent() ||
      ports.getExternalChangeRevision?.() !== handoff.externalChangeRevision ||
      !latest ||
      !sameSession(scope, latest) ||
      path === null ||
      saved.isDirty !== false ||
      !checkpoint ||
      checkpoint === saveCheckpoint(draft) ||
      saved.documentGeneration !== draft.documentGeneration ||
      saved.contentRevision !== draft.contentRevision ||
      saved.markdown !== draft.markdown
    )
      return { kind: "rejected" };

    const refreshRequest = ports.getRefreshRequest?.();
    if (latest.tree === scope.tree) {
      if (refreshRequest !== handoff.refreshRequest || !handoff.query.holdFirstSave())
        return { kind: "rejected" };
      handoff.saved = saved;
      return { kind: "retained" };
    }
    const publication = latest.savePublication;
    const member = latest.getMemberByPath(path);
    if (
      !handoff.saved ||
      !sameLiveRevision(handoff.saved, saved) ||
      handoff.destination ||
      !publication ||
      publication.previousTree !== scope.tree ||
      publication.checkpointId !== checkpoint ||
      publication.path !== path ||
      publication.refreshRequest !== handoff.refreshRequest + 1 ||
      refreshRequest !== publication.refreshRequest ||
      !member ||
      member.path !== path ||
      scope.getMemberByPath(path)
    )
      return { kind: "rejected" };

    // Reusing old hits requires complete stamped disk proof. Skipped/issue, alias or other
    // unverified contributions never reuse hits; the exact same-session save may still retain
    // the previous view as an inert placeholder while a full recheck rebuilds every member.
    if (member.searchStamp && handoff.query.canReuseFirstSaveHits(scope, latest, member)) {
      handoff.destination = { member, scope: latest };
      return { kind: "retained" };
    }
    if (!handoff.query.canRetainFirstSaveView(scope, latest, member)) return { kind: "rejected" };
    // Compatibility hosts and unverified members still invalidate and reread every member;
    // only the view may hold its previous completed projection until replacement completes.
    return {
      kind: "reverify",
      change: {
        kind: "first-save-reverify",
        generation: handoff.query.generation,
        rootPath: scope.rootPath,
        session: scope.session,
      },
    };
  }

  function beginFirstSaveHandoff(
    generation: number,
    isIntentCurrent: () => boolean,
  ): ((saved: boolean) => Promise<void>) | null {
    const query = current;
    const scope = ports.getScope();
    const draft = ports.getDocument();
    const refreshRequest = ports.getRefreshRequest?.();
    const externalChangeRevision = ports.getExternalChangeRevision?.();
    if (
      !query ||
      !isCurrent(generation) ||
      firstSave ||
      !scope?.untitled ||
      draft.filePath !== null ||
      refreshRequest === undefined ||
      externalChangeRevision === undefined
    )
      return null;
    const handoff: Handoff = {
      query,
      scope,
      draft,
      refreshRequest,
      externalChangeRevision,
      isIntentCurrent,
    };
    firstSave = handoff;
    return (saved) => settleFirstSave(handoff, saved);
  }

  async function settleFirstSave(handoff: Handoff, saved: boolean): Promise<void> {
    if (firstSave !== handoff) return;
    const { query, destination, draft } = handoff;
    try {
      if (!saved || !destination || !handoff.saved) return;
      const { scope, member } = destination;
      const document = handoff.saved;
      const path = member.path;
      const version = path && ports.expectedVersionFor(path);
      if (!path || !version) return;
      const still = () => {
        const active = ports.getDocument();
        return (
          firstSave === handoff &&
          current === query &&
          handoff.isIntentCurrent() &&
          ports.getScope()?.tree === scope.tree &&
          ports.getRefreshRequest?.() === handoff.refreshRequest + 1 &&
          ports.getExternalChangeRevision?.() === handoff.externalChangeRevision &&
          sameLiveRevision(document, active) &&
          active.isDirty === false &&
          saveCheckpoint(document) === saveCheckpoint(active) &&
          ports.expectedVersionFor(path) === version
        );
      };
      // Use the persisted bytes for the new member before promoting its contribution to disk.
      const loaded = await load(scope, member.id, query.controller.signal, false, still, true);
      if (
        loaded?.kind === "read" &&
        still() &&
        loaded.document.filePath === path &&
        loaded.document.version === version &&
        loaded.searchStamp === member.searchStamp &&
        (await query.migrateFirstSave(scope, member, loaded, draft, still))
      ) {
        firstSave = null;
      }
    } finally {
      if (firstSave === handoff) {
        firstSave = null;
        if (destination) invalidateScope();
        else if (handoff.saved) query.refresh(draft, false);
      }
    }
  }

  function isCurrent(generation: number): boolean {
    if (current?.generation !== generation) return false;
    const latest = ports.getScope();
    return (
      latest?.session === current.scope?.session && latest?.rootPath === current.scope?.rootPath
    );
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
    readDisk = false,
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
          ? ports.read(
              session.rootPath,
              path,
              metadataOnly,
              readDisk ? null : ports.getDocument().filePath,
            )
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
    if (!readDisk && canonical && targetIsLive(canonical, live.filePath)) {
      return {
        kind: "live",
        document: live,
        filePath: canonical,
        searchStamp: reply.kind === "skipped" ? undefined : reply.searchStamp,
      };
    }
    if (reply.kind === "eligible") {
      if (!metadataOnly && !readDisk)
        return load(session, memberId, signal, false, stillValid, true);
      return { kind: "skipped", reason: "changed", filePath: reply.filePath };
    }
    if (reply.kind === "read" && !reply.document.version?.trim()) {
      return { kind: "skipped", reason: "read-failed", message: "Missing workspace file version" };
    }
    return reply;
  }

  function start(...[request, onBatch, onError]: Parameters<WorkspaceTextSearch["start"]>) {
    cancel();
    const disposed = lifetime.signal.aborted;
    const scope = disposed ? null : ports.getScope();
    const controller = new AbortController();
    const generation = ++lastGeneration;
    const run = createWorkspaceSearchRun({
      generation,
      scope,
      controller,
      request,
      onBatch,
      onError,
      isCurrent: () => isCurrent(generation),
      load,
      rememberLiveMember: (session, memberId, canonicalPath) => {
        liveMember = { session, memberId, canonicalPath };
      },
      ports,
      limits,
      disposed,
    });
    if (!disposed) current = { ...run, generation, scope, controller };
    return { generation, done: run.begin() };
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
    if (!query || !scope || firstSave?.saved || !isCurrent(generation))
      return Promise.resolve(stale);
    const originalTree = ports.getScope()?.tree;
    const valid = () =>
      !firstSave?.saved &&
      !query.controller.signal.aborted &&
      !signal?.aborted &&
      isCurrent(generation) &&
      ports.getScope()?.tree === originalTree &&
      memberIn(scope, group.id)?.path === group.path;
    const liveResolution = (
      loaded: Extract<Loaded, { kind: "live" }>,
    ): WorkspaceSearchResolution => {
      const { filePath, documentGeneration, contentRevision } = loaded.document;
      const ownsLiveRevision = () => {
        const snapshot = ports.getDocument();
        if (!valid() || !sameLiveRevision(loaded.document, snapshot)) return false;
        if (group.source.kind === "live") {
          return (
            group.source.documentGeneration === documentGeneration &&
            group.source.contentRevision === contentRevision
          );
        }
        return (
          filePath !== null &&
          snapshot.isDirty === false &&
          ports.expectedVersionFor(filePath) === group.source.version
        );
      };
      if (group.source.filePath !== loaded.filePath || !ownsLiveRevision()) return stale;
      return {
        kind: "live",
        path: filePath,
        revision: { documentGeneration, contentRevision },
        isCurrent: ownsLiveRevision,
      };
    };
    // An exact canonical open already owns these bytes. Aliases always need a fresh handle check.
    const live = ports.getDocument();
    if (
      !signal?.aborted &&
      valid() &&
      query.canUseOpenDocument(group) &&
      group.path === live.filePath &&
      group.source.filePath === live.filePath
    ) {
      return Promise.resolve(
        liveResolution({ kind: "live", document: live, filePath: live.filePath }),
      );
    }
    return guarded<WorkspaceSearchResolution>(
      [query.controller.signal, signal],
      valid,
      () => stale,
      async (request) => {
        const loaded = await load(scope, group.id, request, false, valid);
        if (request.aborted || !valid()) return stale;
        if (loaded?.kind === "live") return liveResolution(loaded);
        if (
          loaded?.kind === "read" &&
          group.source.kind === "disk" &&
          loaded.document.filePath === group.source.filePath &&
          loaded.document.version === group.source.version
        ) {
          return {
            kind: "disk",
            document: loaded.document,
            isCurrent: () =>
              valid() && !targetIsLive(loaded.document.filePath, ports.getDocument().filePath),
          };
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
    beginFirstSaveHandoff,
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
