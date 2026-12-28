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
}

interface NativeSaveContext extends Omit<DesktopSaveRequest, "isCurrent"> {
  readonly previousConfirmedSequence: number | null;
}

const requests = new Map<string, DesktopSaveRequest>();

export function registerDesktopSaveRequest(jobId: string, request: DesktopSaveRequest) {
  requests.set(jobId, request);
  return () => requests.delete(jobId);
}

/** Add desktop-only admission metadata without changing the shared FIFO or its job contract. */
export function createOrderedDesktopSaveAdapter(
  save: (job: NativeFileSaveJob, context: NativeSaveContext) => Promise<NativeSaveResult>,
): NativeSaveAdapter {
  let batchId: number | undefined;
  let previousConfirmedSequence: number | null = null;

  return {
    async saveMarkdownJob(job) {
      const request = requests.get(job.jobId);
      const { runtimeSequence } = job.orderingToken;
      if (
        !request ||
        request.documentGeneration !== job.documentGeneration ||
        !request.isCurrent()
      ) {
        return {
          status: "not-committed",
          disposition: "failed",
          phase: "validation",
          runtimeSequence,
          errorCode: "save-document-changed",
        };
      }
      if (batchId !== request.batchId) {
        batchId = request.batchId;
        previousConfirmedSequence = null;
      }
      const predecessor = previousConfirmedSequence;
      // A lost response must not authorize rebasing onto a native commit the host never confirmed.
      previousConfirmedSequence = null;
      const result = await save(job, {
        batchId,
        documentGeneration: job.documentGeneration,
        sourcePath: request.sourcePath,
        protectedPaths: request.protectedPaths,
        previousConfirmedSequence: predecessor,
      });
      if (result.runtimeSequence === runtimeSequence && result.status === "committed") {
        previousConfirmedSequence = runtimeSequence;
      }
      return result;
    },
  };
}
