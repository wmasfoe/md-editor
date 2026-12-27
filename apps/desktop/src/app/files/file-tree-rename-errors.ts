import { basename, dirname, isSamePath, joinPath } from "@md-editor/file-system";
import type { MarkdownFileTreeNode } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import { fileTreeRenameTargetName, isFileTreeChildName } from "./file-tree-item-names";

/** Native mutations and the isolated browser service report the conflicting target path. */
export function formatFileTreeRenameError(
  detail: string,
  source: MarkdownFileTreeNode,
  requestedName: string,
): string {
  const conflict = /^(.*) already exists\.$/su.exec(detail)?.[1];
  if (
    conflict &&
    isFileTreeChildName(requestedName) &&
    isSamePath(
      conflict,
      joinPath(dirname(source.path), fileTreeRenameTargetName(source, requestedName)),
    )
  ) {
    return t("fileTree.errors.renameConflict", { name: basename(conflict) });
  }
  return t("fileTree.errors.renameFailed", { error: detail });
}
