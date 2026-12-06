import { invoke, isTauri } from "@tauri-apps/api/core";
import { resolveReferenceTarget } from "@md-editor/file-system";
import { checkPathExists } from "./file-adapter";

export type LinkedFileKind = "markdown" | "asset" | "file";

export interface LinkedFileTarget {
  readonly path: string;
  readonly kind: LinkedFileKind;
}

export async function inspectLinkedFileTarget(
  documentPath: string,
  href: string,
): Promise<LinkedFileTarget> {
  assertDesktopRuntime();
  return invoke<LinkedFileTarget>("inspect_linked_file", { documentPath, href });
}

export async function inspectResolvedPath(
  documentPath: string,
  targetPath: string,
): Promise<LinkedFileTarget> {
  assertDesktopRuntime();
  return invoke<LinkedFileTarget>("inspect_resolved_path", { documentPath, targetPath });
}

/**
 * 解析并检查一个本地链接目标。
 *
 * 先走共享的 `resolveReferenceTarget`（query 剥离、百分号解码、工作区根候选与回退），
 * 再把解析出的绝对路径交给 `inspect_resolved_path`（只做 canonicalize / 存在性 / 资产授权）。
 * 返回 `null` 表示无法解析成文件（外链形状但未走外部打开时才会发生）。
 */
export async function inspectLocalLinkTarget(
  documentPath: string,
  href: string,
  workspaceRoot: string | null,
): Promise<LinkedFileTarget | null> {
  const resolved = await resolveReferenceTarget({
    rawTarget: href,
    documentPath,
    workspaceRoot,
    fileExists: checkPathExists,
  });
  if (resolved.absolutePath === null) return null;
  return inspectResolvedPath(documentPath, resolved.absolutePath);
}

export async function openExternalTarget(target: string): Promise<void> {
  if (!isTauri()) {
    window.open(target, "_blank", "noopener,noreferrer");
    return;
  }

  await invoke("open_external_target", { target });
}

function assertDesktopRuntime() {
  if (!isTauri()) {
    throw new Error("Link file operations are available in the Tauri desktop app.");
  }
}
