/** Same hard ceiling as the native bounded reader, measured in UTF-8 bytes. */
export const WORKSPACE_SEARCH_MAX_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_SEARCH_READ_CONCURRENCY = 6;

export type WorkspaceSearchIssueReason =
  | "too-large"
  | "missing"
  | "outside-workspace"
  | "unsupported"
  | "changed"
  | "invalid-utf8"
  | "read-failed";

export type WorkspaceSearchRead =
  | {
      readonly kind: "read";
      readonly document: WorkspaceSearchDiskDocument;
      readonly searchStamp?: string;
    }
  | { readonly kind: "eligible"; readonly filePath: string; readonly searchStamp?: string }
  | {
      readonly kind: "skipped";
      readonly reason: Exclude<WorkspaceSearchIssueReason, "read-failed">;
      readonly filePath?: string;
    };

export interface WorkspaceSearchDiskDocument {
  readonly filePath: string;
  readonly markdown: string;
  readonly version: string;
}

export interface LiveSearchRevision {
  readonly documentGeneration: number;
  readonly contentRevision: number;
}

export type WorkspaceSearchSource =
  | ({ readonly kind: "live"; readonly filePath: string | null } & LiveSearchRevision)
  | { readonly kind: "disk"; readonly version: string; readonly filePath: string };

export interface WorkspaceSearchCandidate {
  readonly id: string;
  readonly path: string | null;
  readonly searchStamp?: string;
}

export interface WorkspaceSearchLiveDocument extends LiveSearchRevision {
  readonly filePath: string | null;
  readonly markdown: string;
  readonly isDirty?: boolean;
  readonly persistenceStatus?: {
    readonly kind: "verified" | "verification-required";
    readonly checkpointId: string | null;
  };
}

/** The exact in-session folder publication initiated by the committed save. */
export interface WorkspaceSearchSavePublication {
  readonly previousTree: object;
  readonly refreshRequest: number;
  readonly checkpointId: string;
  readonly path: string;
}

export interface WorkspaceSearchScope {
  readonly rootPath: string;
  readonly session: number;
  readonly tree: object;
  readonly savePublication?: WorkspaceSearchSavePublication | undefined;
  readonly members: Iterable<WorkspaceSearchCandidate>;
  readonly untitled: WorkspaceSearchCandidate | null;
  readonly getCandidate: (id: string) => WorkspaceSearchCandidate | undefined;
  readonly getMemberByPath: (path: string) => WorkspaceSearchCandidate | undefined;
}

/** Why a query scope was invalidated. Only the exact first-save path may retain its view. */
export type WorkspaceSearchScopeChange =
  | { readonly kind: "invalidate" }
  | {
      readonly kind: "first-save-reverify";
      readonly generation: number;
      readonly rootPath: string;
      readonly session: number;
    };

export interface WorkspaceSearchPorts {
  readonly getScope: () => WorkspaceSearchScope | null;
  readonly getRefreshRequest?: (() => number) | undefined;
  readonly getExternalChangeRevision?: (() => number) | undefined;
  readonly getDocument: () => WorkspaceSearchLiveDocument;
  readonly expectedVersionFor: (filePath: string) => string | undefined;
  readonly subscribeToScopeChange: (callback: () => void) => () => void;
  readonly read: (
    rootPath: string,
    path: string,
    metadataOnly: boolean,
    livePath: string | null,
  ) => Promise<WorkspaceSearchRead>;
  readonly pathIdentity: (path: string) => string;
}

export interface WorkspaceSearchRequest {
  readonly query: string;
  readonly caseSensitive?: boolean;
  readonly isComposing?: () => boolean;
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
  /** Retain the row, selection and scroll anchor when an untitled draft receives its first path. */
  readonly presentationId?: string;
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
  /** Monotonic projection version within this query. */
  readonly revision: number;
  readonly rootPath: string | null;
  readonly progress: WorkspaceSearchProgress;
}

export interface WorkspaceSearchBatch extends WorkspaceSearchEvent {
  /** Incremental document updates replace the visible projection of this generation. */
  readonly replace?: boolean;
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

type VerifiedSearchDocument = (
  | { readonly kind: "live"; readonly path: string | null; readonly revision: LiveSearchRevision }
  | { readonly kind: "disk"; readonly document: WorkspaceSearchDiskDocument }
) & {
  /** Check inside the host navigation guard immediately before landing the result. */
  readonly isCurrent: () => boolean;
};

export type WorkspaceSearchResolution = VerifiedSearchDocument | { readonly kind: "stale" };

export type WorkspaceSearchTreeMemberResolution =
  | VerifiedSearchDocument
  | {
      readonly kind: "stale";
      readonly reason: WorkspaceSearchIssueReason | "workspace-changed" | "cancelled";
    };

declare const originBrand: unique symbol;

/** A window-local reference issued by the search service for the current editing origin. */
export type WorkspaceSearchOrigin = { readonly [originBrand]: true };

export type WorkspaceSearchOriginResolution =
  | { readonly kind: "disk"; readonly document: WorkspaceSearchDiskDocument }
  | {
      readonly kind: "stale";
      readonly reason:
        WorkspaceSearchIssueReason | "invalid-origin" | "workspace-changed" | "live" | "cancelled";
    };

export interface WorkspaceTextSearch {
  start(
    request: WorkspaceSearchRequest,
    onBatch?: (batch: WorkspaceSearchBatch) => void,
    onError?: (result: WorkspaceSearchResult) => void,
  ): WorkspaceSearchRun;
  isCurrent(generation: number): boolean;
  cancel(): void;
  /** Arm a single Save and Continue attempt. Finish with the actual save decision. */
  beginFirstSaveHandoff(
    generation: number,
    isIntentCurrent: () => boolean,
  ): ((saved: boolean) => Promise<void>) | null;
  /** A fresh scoped check for an explicit navigation, using the same bounded reader. */
  resolve(
    generation: number,
    group: WorkspaceSearchGroup,
    signal?: AbortSignal,
  ): Promise<WorkspaceSearchResolution>;
  /** Explicit activation of a Markdown filename result from the latest workspace tree. */
  resolveTreeMember(input: {
    readonly workspaceSession: number;
    readonly path: string;
    readonly signal?: AbortSignal;
  }): Promise<WorkspaceSearchTreeMemberResolution>;
  captureOrigin(): WorkspaceSearchOrigin | null;
  captureOriginFromSource(input: {
    readonly sourcePath: string;
    readonly signal?: AbortSignal;
  }): Promise<WorkspaceSearchOrigin | null>;
  resolveOrigin(input: {
    readonly origin: WorkspaceSearchOrigin;
    readonly signal?: AbortSignal;
  }): Promise<WorkspaceSearchOriginResolution>;
  releaseOrigin(origin: WorkspaceSearchOrigin): void;
  /** Subscribe to changes in workspace session or ordered Markdown membership. */
  subscribeToScopeChange(callback: (change: WorkspaceSearchScopeChange) => void): () => void;
  dispose(): void;
}
