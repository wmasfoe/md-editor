import { basename, dirname, isSamePath, joinPath } from "@md-editor/file-system";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";

/** Native mutations and the isolated browser service report the conflicting target path. */
export function formatFileTreeRenameError(
  detail: string,
  source: MarkdownFileTreeNode,
  requestedName: string,
): string {
  const conflict = /^(.*) already exists\.$/su.exec(detail)?.[1];
  if (
    conflict &&
    requestedName !== "." &&
    requestedName !== ".." &&
    !/[\\/]/u.test(requestedName) &&
    isSamePath(conflict, joinPath(dirname(source.path), renameTargetName(source, requestedName)))
  ) {
    return t("fileTree.errors.renameConflict", { name: basename(conflict) });
  }
  return t("fileTree.errors.renameFailed", { error: detail });
}

/** Verify the path in the diagnostic even when the service added an extension. */
function renameTargetName(source: MarkdownFileTreeNode, name: string): string {
  if (source.kind === "directory") return name;
  const dot = name.lastIndexOf(".");
  if (source.kind === "markdown") return dot > 0 ? name : `${name}.md`;
  if (dot > 0 && dot < name.length - 1) return name;
  const ext = /\.[^.]+$/u.exec(source.name)?.[0] ?? "";
  const stem = dot > 0 && dot === name.length - 1 ? name.slice(0, -1) : name;
  return stem + ext;
}
