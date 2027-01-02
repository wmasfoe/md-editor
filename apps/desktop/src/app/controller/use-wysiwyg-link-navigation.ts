import { useCallback } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { EditorUiActionsContextValue, RunFileAction } from "@md-editor/app-ui";
import { isExternalSchemeLink, isHttpLink, splitLinkHref } from "@md-editor/file-system";
import { inspectLocalLinkTarget, openExternalTarget } from "../../desktop/link-service";
import { runtime } from "../runtime/editor-runtime";
import { useDocumentUiStore } from "../stores/document-ui-store";
import {
  beginWorkspaceNavigation,
  endWorkspaceNavigation,
  getWorkspaceUserNavigationVersion,
  ownsWorkspaceNavigation,
  useFileTreeStore,
} from "../stores/file-tree-store";
import type { DocumentActionsController } from "./useDocumentActionsController";
import { openInEditorWindow } from "../../desktop/editor-window-routing";

interface WysiwygLinkNavigationOptions {
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly jumpToMarkdownFragment: EditorUiActionsContextValue["jumpToMarkdownFragment"];
  readonly openAssetPath: (path: string) => void;
  readonly openWorkspaceDocumentAtPath: DocumentActionsController["openWorkspaceDocumentAtPath"];
  readonly runFileAction: RunFileAction;
  readonly showToast: (message: string) => void;
}

/** Route editor links through the same workspace navigation transaction as the other entry points. */
export function useWysiwygLinkNavigation({
  getRendererPorts,
  jumpToMarkdownFragment,
  openAssetPath,
  openWorkspaceDocumentAtPath,
  runFileAction,
  showToast,
}: WysiwygLinkNavigationOptions) {
  return useCallback(
    async (href: string) => {
      const parts = splitLinkHref(href);
      if (parts.path === "" && parts.fragment !== null) {
        const anchorIntent = beginWorkspaceNavigation();
        if (!ownsWorkspaceNavigation(anchorIntent)) return;
        endWorkspaceNavigation(anchorIntent);
        if (parts.fragment) {
          jumpToMarkdownFragment(runtime.document.getSnapshot().markdown, parts.fragment);
          return;
        }
        // 空片段（`[回到顶部](#)`）：按浏览器语义滚到文档顶部。
        const access = getRendererPorts();
        if (access.status === "available") {
          access.ports.scrollToLine(1);
        }
        return;
      }

      if (
        isHttpLink(href) ||
        (isExternalSchemeLink(href) && !href.trim().toLowerCase().startsWith("file:"))
      ) {
        await runFileAction("正在打开链接", async () => {
          await openExternalTarget(href);
        });
        return;
      }

      const current = runtime.document.getSnapshot();
      if (!current.filePath) {
        showToast("请先保存当前文档，再打开相对链接。");
        return;
      }

      const intent = beginWorkspaceNavigation();
      const userNavigationVersion = getWorkspaceUserNavigationVersion();
      try {
        if (!ownsWorkspaceNavigation(intent)) return;
        const linked = await inspectLocalLinkTarget(
          current.filePath!,
          href,
          useFileTreeStore.getState().folder?.rootPath ?? null,
        );
        const latest = runtime.document.getSnapshot();
        if (
          !ownsWorkspaceNavigation(intent) ||
          latest.documentGeneration !== current.documentGeneration ||
          latest.filePath !== current.filePath ||
          latest.contentRevision !== current.contentRevision
        )
          return;
        if (!linked) {
          showToast("无法解析链接目标。");
          return;
        }

        if (linked.kind === "asset") {
          openAssetPath(linked.path);
          return;
        }

        if (linked.kind === "markdown") {
          if (isTauri()) {
            const target = await openInEditorWindow(
              "document",
              linked.path,
              parts.fragment === null ? undefined : { kind: "fragment", fragment: parts.fragment },
            );
            if (
              parts.fragment !== null &&
              target.outcome !== "cancelled" &&
              target.outcome !== "positioned"
            ) {
              throw new Error("无法定位链接目标。");
            }
            return;
          }
          const opened = await openWorkspaceDocumentAtPath(linked.path, { intent });
          const displayed = runtime.document.getSnapshot();
          if (
            opened &&
            getWorkspaceUserNavigationVersion() === userNavigationVersion &&
            useDocumentUiStore.getState().openedAsset === null &&
            parts.fragment &&
            opened.filePath === displayed.filePath &&
            opened.documentGeneration === displayed.documentGeneration &&
            opened.contentRevision === displayed.contentRevision
          ) {
            jumpToMarkdownFragment(opened.markdown, parts.fragment);
          }
          return;
        }

        await openExternalTarget(linked.path);
      } catch (error) {
        if (ownsWorkspaceNavigation(intent)) {
          await runFileAction("正在打开链接", () => {
            throw error;
          });
        }
      } finally {
        endWorkspaceNavigation(intent);
      }
    },
    [
      getRendererPorts,
      jumpToMarkdownFragment,
      openAssetPath,
      openWorkspaceDocumentAtPath,
      runFileAction,
      showToast,
    ],
  );
}
