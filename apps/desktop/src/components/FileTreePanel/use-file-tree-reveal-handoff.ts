import { useLayoutEffect, type Dispatch, type SetStateAction } from "react";
import type { MarkdownFolder } from "@md-editor/file-system";
import { findFileTreeAncestors } from "../../app/files/file-tree-mutations";
import type { PendingTreeReveal } from "../AppSidebar/use-sidebar-tree-reveal";
import type { FileTreeFocusRequest } from "./use-file-tree-focus";

export function useFileTreeRevealHandoff({
  pending,
  folder,
  treeReady,
  collapsedPaths,
  indexByPath,
  setCollapsedPaths,
  requestFocus,
}: {
  pending: PendingTreeReveal | null;
  folder: MarkdownFolder | null;
  treeReady: boolean;
  collapsedPaths: ReadonlySet<string>;
  indexByPath: ReadonlyMap<string, number>;
  setCollapsedPaths: Dispatch<SetStateAction<ReadonlySet<string>>>;
  requestFocus: (request: FileTreeFocusRequest) => void;
}): void {
  useLayoutEffect(() => {
    if (!pending || !treeReady) return;
    if (!pending.ownsFocus()) {
      pending.finish("cancelled");
      return;
    }
    const ancestors = folder && findFileTreeAncestors(folder.tree, pending.path);
    if (!ancestors) {
      pending.finish("missing");
      return;
    }
    if (!indexByPath.has(pending.path)) {
      const collapsedAncestors = ancestors.filter((path) => collapsedPaths.has(path));
      if (collapsedAncestors.length === 0) {
        pending.finish("missing");
        return;
      }
      setCollapsedPaths((current) => {
        const next = new Set(current);
        for (const path of collapsedAncestors) next.delete(path);
        return next;
      });
      return;
    }
    requestFocus({
      kind: "rows",
      candidates: [pending.path],
      exact: true,
      showRevealFocus: true,
      // The host owns the lease across both views and releases it when the promise settles.
      lease: { ownsFocus: pending.ownsFocus, release: () => {} },
      onSettled: (focused) =>
        pending.finish(
          focused === pending.path ? "revealed" : pending.ownsFocus() ? "missing" : "cancelled",
        ),
    });
  }, [collapsedPaths, folder, indexByPath, pending, requestFocus, setCollapsedPaths, treeReady]);
}
