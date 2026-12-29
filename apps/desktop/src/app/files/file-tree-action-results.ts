type UnappliedFileTreeAction =
  | { readonly kind: "unchanged" | "cancelled" | "busy" | "stale" }
  | { readonly kind: "failed"; readonly message: string };

export type FileTreeActionResult<AffectedPath extends string | null = string> = {
  readonly workspaceSession: number;
} & ({ readonly kind: "applied"; readonly affectedPath: AffectedPath } | UnappliedFileTreeAction);

export interface RenameResultItemRequest {
  readonly workspaceSession: number;
  readonly sourcePath: string;
  readonly newName: string;
}

export interface FileTreeWorkspace {
  readonly rootPath: string | null;
  readonly workspaceSession: number;
}

/**
 * Desktop-only rename port for result views. The initiating view owns the input,
 * displays a returned failure once, and decides whether it can move focus.
 */
export type RenameResultItem = (request: RenameResultItemRequest) => Promise<FileTreeActionResult>;
