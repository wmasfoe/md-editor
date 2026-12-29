import { invoke, isTauri } from "@tauri-apps/api/core";

export type WorkspaceRootPresence = "present" | "missing" | "unknown";

/** The native port only inspects the main window's currently authorized workspace root. */
export async function inspectAuthorizedWorkspaceRoot(
  expectedRoot: string,
): Promise<WorkspaceRootPresence> {
  if (!isTauri()) return "unknown";
  try {
    const status = await invoke("inspect_workspace_root_presence", { expectedRoot });
    return status === "present" || status === "missing" ? status : "unknown";
  } catch {
    return "unknown";
  }
}

export async function isAuthorizedWorkspaceRootMissing(expectedRoot: string): Promise<boolean> {
  return (await inspectAuthorizedWorkspaceRoot(expectedRoot)) === "missing";
}
