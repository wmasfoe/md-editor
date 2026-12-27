import type { MarkdownDocumentFile } from "@md-editor/file-system";

/** Same hard ceiling as the native bounded reader, measured in UTF-8 bytes. */
export const WORKSPACE_SEARCH_MAX_BYTES = 2 * 1024 * 1024;

export type WorkspaceSearchIssueReason =
  | "too-large"
  | "missing"
  | "outside-workspace"
  | "unsupported"
  | "changed"
  | "invalid-utf8"
  | "read-failed";

export type WorkspaceSearchRead =
  | { readonly kind: "read"; readonly document: MarkdownDocumentFile }
  | { readonly kind: "eligible"; readonly filePath: string }
  | {
      readonly kind: "skipped";
      readonly reason: Exclude<WorkspaceSearchIssueReason, "read-failed">;
    };

export interface LiveSearchRevision {
  readonly documentGeneration: number;
  readonly contentRevision: number;
}

export type WorkspaceSearchSource =
  | ({ readonly kind: "live" } & LiveSearchRevision)
  | { readonly kind: "disk"; readonly version: string; readonly filePath: string };

export type WorkspaceSearchCandidate =
  | { readonly kind: "disk"; readonly id: string; readonly path: string }
  | ({
      readonly kind: "live";
      readonly id: string;
      readonly path: string | null;
      readonly markdown: string;
    } & LiveSearchRevision);

export interface WorkspaceSearchScope {
  readonly rootPath: string;
  readonly candidates: Iterable<WorkspaceSearchCandidate>;
  readonly getCandidate: (id: string) => WorkspaceSearchCandidate | undefined;
}

export interface WorkspaceSearchPorts {
  readonly getScope: () => WorkspaceSearchScope | null;
  readonly subscribeToRootChange: (callback: () => void) => () => void;
  readonly read: (
    rootPath: string,
    path: string,
    metadataOnly: boolean,
  ) => Promise<WorkspaceSearchRead>;
  readonly isSamePath: (left: string, right: string) => boolean;
}

export interface WorkspaceSearchRequest {
  readonly query: string;
  readonly caseSensitive?: boolean;
}

export interface WorkspaceTextMatch {
  /** Half-open UTF-16 range in the LF-normalized Markdown. */
  readonly from: number;
  readonly to: number;
  /** One-based starting line. */
  readonly line: number;
  readonly context: {
    readonly text: string;
    readonly from: number;
    readonly leadingClipped: boolean;
    readonly trailingClipped: boolean;
  };
}

export interface WorkspaceSearchGroup {
  readonly id: string;
  /** The tree path for named files; null groups belong to the live untitled document. */
  readonly path: string | null;
  readonly source: WorkspaceSearchSource;
  readonly matches: readonly WorkspaceTextMatch[];
  /** Exact count, including matches beyond the preview limit. */
  readonly totalMatches: number;
}

export interface WorkspaceSearchIssue {
  readonly id: string;
  readonly path: string | null;
  readonly reason: WorkspaceSearchIssueReason;
  readonly message?: string;
}

export interface WorkspaceSearchProgress {
  readonly scannedFiles: number;
  readonly matchedFiles: number;
  readonly totalMatches: number;
  readonly returnedMatches: number;
  readonly truncated: boolean;
  readonly issuesTruncated: boolean;
  readonly issueCounts: Readonly<Record<WorkspaceSearchIssueReason, number>>;
}

interface WorkspaceSearchEvent {
  readonly generation: number;
  readonly rootPath: string | null;
  readonly progress: WorkspaceSearchProgress;
}

export interface WorkspaceSearchBatch extends WorkspaceSearchEvent {
  /** Append these groups and issue samples to the current generation. */
  readonly groups: readonly WorkspaceSearchGroup[];
  readonly issues: readonly WorkspaceSearchIssue[];
}

export interface WorkspaceSearchResult extends WorkspaceSearchEvent {
  readonly status:
    "complete" | "cancelled" | "empty-query" | "no-workspace" | "query-too-long" | "failed";
  readonly error?: string;
}

export interface WorkspaceSearchRun {
  readonly generation: number;
  readonly done: Promise<WorkspaceSearchResult>;
}

export type WorkspaceSearchResolution =
  | { readonly kind: "live"; readonly path: string | null; readonly revision: LiveSearchRevision }
  | { readonly kind: "disk"; readonly document: MarkdownDocumentFile }
  | { readonly kind: "stale" };

export interface WorkspaceTextSearch {
  start(
    request: WorkspaceSearchRequest,
    onBatch?: (batch: WorkspaceSearchBatch) => void,
  ): WorkspaceSearchRun;
  isCurrent(generation: number): boolean;
  cancel(): void;
  /** A fresh scoped check for an explicit navigation, using the same bounded reader. */
  resolve(generation: number, group: WorkspaceSearchGroup): Promise<WorkspaceSearchResolution>;
  dispose(): void;
}
