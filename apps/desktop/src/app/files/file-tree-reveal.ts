export interface RevealTreeMemberRequest {
  readonly workspaceSession: number;
  readonly path: string;
  readonly signal?: AbortSignal;
}

export type RevealTreeMemberResult = "revealed" | "stale" | "missing" | "cancelled";
export type RevealTreeMember = (
  request: RevealTreeMemberRequest,
) => Promise<RevealTreeMemberResult>;
