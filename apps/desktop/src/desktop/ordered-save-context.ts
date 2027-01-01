import type {
  NativeFileSaveJob,
  NativeSaveAdapter,
  NativeSaveResult,
} from "@md-editor/file-system";

export interface DesktopSaveRequest {
  readonly batchId: number;
  readonly documentGeneration: number;
  readonly sourcePath: string | null;
  readonly protectedPaths: readonly string[];
  isCurrent(): boolean;
  prepare(): Promise<boolean>;
}

interface NativeSaveContext extends Omit<DesktopSaveRequest, "isCurrent" | "prepare"> {
  readonly previousConfirmedSequence: number | null;
}

interface ConfirmedChain {
  readonly batchId: number;
  readonly generation: number;
  readonly sourcePath: string;
  readonly commitSequence: number;
  readonly throughSequence: number;
}

const requests = new Map<string, DesktopSaveRequest>();

export function registerDesktopSaveRequest(jobId: string, request: DesktopSaveRequest) {
  requests.set(jobId, request);
  return () => requests.delete(jobId);
}

function rejectedWrite(runtimeSequence: number, errorCode: string): NativeSaveResult {
  return {
    status: "not-committed",
    disposition: "failed",
    phase: "validation",
    runtimeSequence,
    errorCode,
  };
}

function canContinueAfterNoWrite(result: NativeSaveResult, job: NativeFileSaveJob): boolean {
  if (result.status !== "not-committed") return false;
  if (result.disposition === "cancelled")
    return job.destination.kind === "prompt" && result.phase === "dialog";
  return (
    result.disposition === "failed" &&
    job.destination.kind === "current-path" &&
    typeof result.errorCode === "string" &&
    (result.phase === "temp-write" || result.phase === "temp-sync" || result.phase === "rename")
  );
}

/** Add desktop-only admission metadata without changing the shared FIFO or its job contract. */
export function createOrderedDesktopSaveAdapter(
  save: (job: NativeFileSaveJob, context: NativeSaveContext) => Promise<NativeSaveResult>,
): NativeSaveAdapter {
  let confirmed: ConfirmedChain | undefined;
  let lastStartedSequence = 0;

  return {
    async saveMarkdownJob(job) {
      const request = requests.get(job.jobId);
      const { runtimeSequence } = job.orderingToken;
      const predecessor = confirmed;
      // Until this attempt is acknowledged, another queued job must treat the gap as unknown.
      confirmed = undefined;
      lastStartedSequence = runtimeSequence;
      if (
        !request ||
        request.documentGeneration !== job.documentGeneration ||
        !request.isCurrent()
      ) {
        return rejectedWrite(runtimeSequence, "save-document-changed");
      }
      const prepared = await request.prepare().catch(() => false);
      // The scheduler may time out and remove the request while the draft IPC is pending.
      if (requests.get(job.jobId) !== request || !request.isCurrent())
        return rejectedWrite(runtimeSequence, "save-document-changed");
      if (!prepared) return rejectedWrite(runtimeSequence, "save-draft-protection-failed");
      const proven =
        predecessor?.batchId === request.batchId &&
        predecessor.generation === job.documentGeneration &&
        predecessor.sourcePath === request.sourcePath &&
        predecessor.throughSequence + 1 === runtimeSequence
          ? predecessor
          : undefined;
      const result = await save(job, {
        batchId: request.batchId,
        documentGeneration: job.documentGeneration,
        sourcePath: request.sourcePath,
        protectedPaths: request.protectedPaths,
        previousConfirmedSequence: proven?.commitSequence ?? null,
      });
      if (
        requests.get(job.jobId) !== request ||
        lastStartedSequence !== runtimeSequence ||
        result.runtimeSequence !== runtimeSequence
      ) {
        return result;
      }
      if (
        result.status === "committed" &&
        request.sourcePath !== null &&
        result.filePath === request.sourcePath &&
        typeof result.version === "string" &&
        result.version.length > 0 &&
        Array.isArray(result.warnings) &&
        result.warnings.every(
          (warning) =>
            warning?.code === "asset-directory-registration-failed" &&
            typeof warning.message === "string",
        )
      ) {
        confirmed = {
          batchId: request.batchId,
          generation: job.documentGeneration,
          sourcePath: request.sourcePath,
          commitSequence: runtimeSequence,
          throughSequence: runtimeSequence,
        };
      } else if (proven && canContinueAfterNoWrite(result, job)) {
        confirmed = { ...proven, throughSequence: runtimeSequence };
      }
      return result;
    },
  };
}
