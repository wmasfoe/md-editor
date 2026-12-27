import { normalizeLineEndings } from "@md-editor/shared";
import type { MarkdownDocumentFile } from "@md-editor/file-system";
import { findWorkspaceMatches, literalSearchPattern } from "./workspace-search-matches";
import {
  WORKSPACE_SEARCH_MAX_BYTES,
  type WorkspaceSearchCandidate,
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
      readonly candidate: Extract<WorkspaceSearchCandidate, { kind: "live" }>;
    }
  | {
      readonly kind: "read";
      readonly document: MarkdownDocumentFile & { readonly version: string };
    }
  | {
      readonly kind: "skipped";
      readonly reason: WorkspaceSearchIssueReason;
      readonly message?: string;
    };

export function createWorkspaceTextSearch(
  ports: WorkspaceSearchPorts,
  limits: SearchLimits = defaultLimits,
): WorkspaceTextSearch {
  let current: { generation: number; rootPath: string | null; controller: AbortController } | null =
    null;
  let disposed = false;
  const unsubscribe = ports.subscribeToRootChange(cancel);

  function cancel(): void {
    current?.controller.abort();
    current = null;
  }

  function isCurrent(generation: number): boolean {
    return current?.generation === generation;
  }

  function candidateIssue(
    root: string,
    candidate: WorkspaceSearchCandidate,
  ): "missing" | "changed" | undefined {
    const scope = ports.getScope();
    if (scope?.rootPath !== root) return "changed";
    const latest = scope.getCandidate(candidate.id);
    if (!latest) return "missing";
    if (latest.kind !== candidate.kind || latest.path !== candidate.path) return "changed";
    if (
      candidate.kind === "live" &&
      latest.kind === "live" &&
      (latest.documentGeneration !== candidate.documentGeneration ||
        latest.contentRevision !== candidate.contentRevision)
    )
      return "changed";
  }

  async function load(
    root: string,
    candidate: WorkspaceSearchCandidate,
    signal: AbortSignal,
  ): Promise<Loaded | undefined> {
    const before = candidateIssue(root, candidate);
    if (before) return { kind: "skipped", reason: before };
    let read: WorkspaceSearchRead | undefined;
    const path = candidate.path;
    if (path !== null) {
      try {
        read = await withReadSlot(signal, async () => {
          const issue = candidateIssue(root, candidate);
          return issue
            ? { kind: "skipped", reason: issue }
            : ports.read(root, path, candidate.kind === "live");
        });
      } catch (error) {
        return { kind: "skipped", reason: "read-failed", message: describeError(error) };
      }
      if (signal.aborted) return;
      const after = candidateIssue(root, candidate);
      if (after) return { kind: "skipped", reason: after };
      if (read?.kind === "skipped") return read;
    }
    if (candidate.kind === "live") {
      // Validate the named file without reading disk content. A retargeted alias
      // cannot expose a buffer which was opened under a different physical path.
      if (path !== null && (read?.kind !== "eligible" || !ports.isSamePath(path, read.filePath))) {
        return { kind: "skipped", reason: "changed" };
      }
      return exceedsByteLimit(candidate.markdown)
        ? { kind: "skipped", reason: "too-large" }
        : { kind: "live", candidate };
    }
    return read?.kind === "read" && read.document.version
      ? { kind: "read", document: { ...read.document, version: read.document.version } }
      : {
          kind: "skipped",
          reason: "read-failed",
          message: "Missing workspace file snapshot or version",
        };
  }

  function start(
    request: Parameters<WorkspaceTextSearch["start"]>[0],
    onBatch?: Parameters<WorkspaceTextSearch["start"]>[1],
  ) {
    cancel();
    const runGeneration = ++lastGeneration;
    const scope = disposed ? null : ports.getScope();
    const rootPath = scope?.rootPath ?? null;
    const controller = new AbortController();
    const { signal } = controller;
    const base = { generation: runGeneration, rootPath };
    if (!disposed) current = { ...base, controller };
    const query = normalizeLineEndings(request.query);

    function finish(
      status: WorkspaceSearchResult["status"],
      progress = snapshotProgress(),
    ): WorkspaceSearchResult {
      return { ...base, status, progress };
    }

    async function scan(): Promise<WorkspaceSearchResult> {
      if (disposed) return finish("cancelled");
      if (!query) return finish("empty-query");
      if (!scope) return finish("no-workspace");
      if (query.length > MAX_QUERY_LENGTH) return finish("query-too-long");
      const { rootPath: scanRoot, candidates } = scope;
      const pattern = literalSearchPattern(query, request.caseSensitive ?? false);
      const queue = candidates[Symbol.iterator]();
      const yieldWhenBusy = createYieldBudget();
      const counters = createProgress();
      let issueSamples = 0;
      let groups: WorkspaceSearchGroup[] = [];
      let issues: WorkspaceSearchIssue[] = [];
      let lastBatchAt = -Infinity;
      let publishedMatch = false;

      function publish(force = false): void {
        const pending = groups.length + issues.length;
        if (!pending || signal.aborted) return;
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

      function recordIssue(
        { id, path }: WorkspaceSearchCandidate,
        reason: WorkspaceSearchIssueReason,
        message?: string,
      ): void {
        counters.skippedFiles += 1;
        counters.issueCounts[reason] += 1;
        if (issueSamples >= ISSUE_SAMPLE_LIMIT) return;
        issueSamples += 1;
        issues.push({ id, path, reason, message });
      }

      async function scanCandidate(candidate: WorkspaceSearchCandidate): Promise<void> {
        const loaded = await load(scanRoot, candidate, signal);
        if (!loaded || signal.aborted) return;
        if (loaded.kind === "skipped") {
          recordIssue(candidate, loaded.reason, loaded.message);
          return;
        }
        const previewLimit = Math.min(
          limits.previewsPerFile,
          limits.totalPreviews - counters.returnedMatches,
        );
        const { matches, totalMatches } = await findWorkspaceMatches(
          loaded.kind === "live" ? loaded.candidate.markdown : loaded.document.markdown,
          pattern,
          previewLimit,
          signal,
          yieldWhenBusy,
        );
        if (signal.aborted) return;
        const issue = candidateIssue(scanRoot, candidate);
        if (issue) {
          recordIssue(candidate, issue);
          return;
        }
        counters.scannedFiles += 1;
        if (!totalMatches) return;
        counters.matchedFiles += 1;
        counters.totalMatches += totalMatches;
        // Other readers may have used the remaining preview quota while this file yielded.
        const retained = matches.slice(0, limits.totalPreviews - counters.returnedMatches);
        if (!retained.length) return;
        counters.returnedMatches += retained.length;
        const source: WorkspaceSearchSource =
          loaded.kind === "live"
            ? {
                kind: "live",
                documentGeneration: loaded.candidate.documentGeneration,
                contentRevision: loaded.candidate.contentRevision,
              }
            : {
                kind: "disk",
                version: loaded.document.version,
                filePath: loaded.document.filePath,
              };
        groups.push({
          id: candidate.id,
          path: candidate.path,
          source,
          matches: retained,
          totalMatches,
        });
      }

      await Promise.all(
        Array.from({ length: READ_CONCURRENCY }, async () => {
          while (!signal.aborted) {
            const next = queue.next();
            if (next.done) return;
            await scanCandidate(next.value);
            publish();
            const pause = yieldWhenBusy();
            if (pause) await pause;
          }
        }),
      );
      if (signal.aborted) return finish("cancelled");
      publish(true);
      return finish("complete", snapshotProgress(counters));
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
    return { generation: runGeneration, done };
  }

  async function resolve(
    generation: number,
    group: WorkspaceSearchGroup,
  ): Promise<WorkspaceSearchResolution> {
    const stale: WorkspaceSearchResolution = { kind: "stale" };
    if (!isCurrent(generation) || !current || current.controller.signal.aborted) return stale;
    const { rootPath, controller } = current;
    const scope = ports.getScope();
    if (!scope || scope.rootPath !== rootPath) return stale;
    const candidate = scope.getCandidate(group.id);
    if (!candidate || candidate.path !== group.path || candidate.kind !== group.source.kind)
      return stale;
    const loaded = await load(scope.rootPath, candidate, controller.signal);
    if (
      !isCurrent(generation) ||
      controller.signal.aborted ||
      !loaded ||
      candidateIssue(scope.rootPath, candidate)
    )
      return stale;
    if (loaded.kind === "live" && group.source.kind === "live") {
      const { documentGeneration, contentRevision, path } = loaded.candidate;
      if (
        documentGeneration === group.source.documentGeneration &&
        contentRevision === group.source.contentRevision
      ) {
        return { kind: "live", path, revision: { documentGeneration, contentRevision } };
      }
    }
    if (loaded.kind === "read" && group.source.kind === "disk") {
      const { document } = loaded;
      if (
        document.version === group.source.version &&
        document.filePath === group.source.filePath
      ) {
        return { kind: "disk", document };
      }
    }
    return stale;
  }

  return {
    start,
    isCurrent,
    cancel,
    resolve,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancel();
      unsubscribe();
    },
  };
}
