import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { FileTreeWorkspace } from "../../app/files/file-tree-action-results";
import type { RevealTreeMember, RevealTreeMemberResult } from "../../app/files/file-tree-reveal";
import {
  getCurrentFileTreeMember,
  getFileTreeWorkspace,
  isCurrentFileTreeWorkspace,
  useFileTreeStore,
} from "../../app/stores/file-tree-store";
import { captureSidebarFocusOwner } from "./sidebar-focus-ownership";

export interface PendingTreeReveal {
  readonly workspace: FileTreeWorkspace;
  readonly path: string;
  readonly ownsFocus: () => boolean;
  readonly finish: (result: RevealTreeMemberResult) => void;
}

/** The request survives the search result's unmount while the host switches to the tree. */
export function useSidebarTreeReveal(showTree: () => () => void) {
  const [pendingTreeReveal, setPendingTreeReveal] = useState<PendingTreeReveal | null>(null);
  const pending = useRef<PendingTreeReveal | null>(null);

  const revealTreeMember: RevealTreeMember = useCallback(
    ({ workspaceSession, path, signal }) => {
      pending.current?.finish("cancelled");
      const workspace = getFileTreeWorkspace();
      if (signal?.aborted) return Promise.resolve("cancelled");
      if (workspace.workspaceSession !== workspaceSession) return Promise.resolve("stale");
      if (!getCurrentFileTreeMember(workspace, path)) return Promise.resolve("missing");

      return new Promise<RevealTreeMemberResult>((resolve) => {
        let restoreSearch: (() => void) | undefined;
        const cancel = () => finish("cancelled");
        const lease = captureSidebarFocusOwner(
          document.activeElement,
          (target, event) =>
            event?.type !== "pointerdown" &&
            target instanceof HTMLElement &&
            target.getAttribute("data-file-tree-item") === path,
          cancel,
        );
        const unsubscribe = useFileTreeStore.subscribe(() => {
          if (!isCurrentFileTreeWorkspace(workspace)) finish("stale");
        });

        function finish(result: RevealTreeMemberResult) {
          if (pending.current !== reveal) return;
          pending.current = null;
          const mayRestore =
            result === "missing" && lease.ownsFocus() && isCurrentFileTreeWorkspace(workspace);
          unsubscribe();
          lease.release();
          signal?.removeEventListener("abort", cancel);
          setPendingTreeReveal(null);
          if (mayRestore) restoreSearch?.();
          resolve(result);
        }

        const reveal: PendingTreeReveal = {
          workspace,
          path,
          ownsFocus: () =>
            pending.current === reveal &&
            isCurrentFileTreeWorkspace(workspace) &&
            lease.ownsFocus(),
          finish,
        };
        pending.current = reveal;
        signal?.addEventListener("abort", cancel, { once: true });
        restoreSearch = showTree();
        setPendingTreeReveal(reveal);
      });
    },
    [showTree],
  );

  useLayoutEffect(() => () => pending.current?.finish("cancelled"), []);
  return { revealTreeMember, pendingTreeReveal };
}
