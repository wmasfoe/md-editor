export type RevealTreeMemberResult = "revealed" | "stale" | "missing" | "cancelled";

/** A3 owns tree expansion and focus; this boundary forwards only an explicit request. */
export type RevealTreeMember = (request: {
  readonly workspaceSession: number;
  readonly path: string;
  readonly signal?: AbortSignal;
}) => Promise<RevealTreeMemberResult>;

export async function revealSearchMember(request: {
  readonly workspaceSession: number;
  readonly path: string;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly reveal: RevealTreeMember;
  readonly onFailure: (result: "stale" | "missing") => void;
}): Promise<void> {
  if (request.signal.aborted || !request.isCurrent()) return;
  const result = await request.reveal({
    workspaceSession: request.workspaceSession,
    path: request.path,
    signal: request.signal,
  });
  if (request.signal.aborted || !request.isCurrent()) return;
  if (result === "stale" || result === "missing") request.onFailure(result);
}
