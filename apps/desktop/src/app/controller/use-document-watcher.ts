/**
 * @file use-document-watcher.ts
 * @module apps/desktop/app/controller/use-document-watcher
 * @description
 * 当前文档的**原生监听生命周期**与外部变更裁决接线。
 *
 * 职责边界：
 * - 监听什么（哪一篇文档）与切文档/关闭/卸载时的原生 watch 切换，在这里；
 * - 怎么裁决（刷新/合并/冲突/让路）在 `document-disk-sync.ts`，这里只投递事件与播报结果；
 * - 目录树刷新由 folder watcher 负责，两者的分工写在 `document_watcher.rs` 与
 *   `folder_watcher.rs` 的模块注释里。
 *
 * 为什么单独成模块：原生监听是进程级状态（Rust `DocumentWatcherState`），
 * 「切文档 / 关文档 / 卸载」三种时机都必须落到同一台串行链上，才有可验证的调用顺序。
 */

import { useCallback, useEffect, useRef } from "react";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import { listenToDocumentChanged } from "../../desktop/document-watcher-events";
import { unwatchDocument, watchDocument } from "../../desktop/file-adapter";
import { runtime } from "../runtime/editor-runtime";
import { reconcileExternalDiskChange } from "./document-disk-sync";
import { desktopDiskSyncPorts } from "./desktop-disk-sync-ports";

export interface UseDocumentWatcherInput {
  /** 当前打开的文档路径；`null` 表示没有文档 */
  readonly filePath: string | null;
  readonly getRendererPorts: EditorUiActionsContextValue["getRendererPorts"];
  readonly showToast: (message: string | null) => void;
  /** 「磁盘内容读不出来」的本地化轻提示文案 */
  readonly unreadableNotice: string;
}

export function useDocumentWatcher({
  filePath,
  getRendererPorts,
  showToast,
  unreadableNotice,
}: UseDocumentWatcherInput): void {
  const watchedDocumentPath = useRef<string | null>(null);
  // 原生监听切换走一条串行链：`watchDocument` / `unwatchDocument` 都是异步 IPC，
  // 快速切换文档或卸载时，晚到的 watch 不能盖掉后一次 unwatch（反之亦然）。
  const watcherTransitions = useRef<Promise<void>>(Promise.resolve());
  const enqueueWatcherTransition = useCallback((path: string | null) => {
    const apply = () => (path === null ? unwatchDocument() : watchDocument(path));
    // 前一次切换即使失败也不能把后续切换一起挡死，所以成功、失败都继续往下走。
    watcherTransitions.current = watcherTransitions.current.then(apply, apply);
  }, []);

  useEffect(() => {
    if (filePath === watchedDocumentPath.current) {
      return;
    }
    watchedDocumentPath.current = filePath;
    // 原生侧切换监听时自带幂等：同一路径重复调用不会重建 debouncer。
    enqueueWatcherTransition(filePath);
  }, [filePath, enqueueWatcherTransition]);

  // 卸载（窗口销毁 / 热重载）时把原生监听一起摘掉：Rust 侧的监听器是进程级状态，
  // 不摘会一直盯着上一份文档，并在其上继续发事件。
  useEffect(() => {
    return () => {
      watchedDocumentPath.current = null;
      enqueueWatcherTransition(null);
    };
  }, [enqueueWatcherTransition]);

  /** 已经提示过「读不出磁盘内容」的文档身份（路径 + 代际）；同一篇只提示一次。 */
  const unreadableNoticeKey = useRef<string | null>(null);

  useEffect(() => {
    return listenToDocumentChanged((changedPath) => {
      // 事件可能属于刚刚被替换掉的上一份文档；基线不匹配时裁决会自行让路。
      const current = runtime.document.getSnapshot();
      if (!current.filePath || current.filePath !== changedPath) {
        return;
      }
      const documentGeneration = current.documentGeneration;
      // 与保存/打开同一约定：整篇重装载前先把编辑器里缓冲中的输入（含输入法提交、
      // 表格单元格编辑）落进文档模型，否则裁决后的重装载会把它一起替换掉。
      const access = getRendererPorts();
      if (access.status === "available") {
        access.ports.flushPendingEdits?.();
      }
      void reconcileExternalDiskChange(desktopDiskSyncPorts)
        .then((result) => {
          if (
            result.kind === "refreshed" ||
            result.kind === "merged" ||
            result.kind === "conflict" ||
            result.kind === "unchanged"
          ) {
            // 这一轮读到了磁盘：下一次读失败是另一件事，需要重新提示。
            unreadableNoticeKey.current = null;
          }
          if (result.kind !== "skipped" || result.reason !== "read-failed") {
            return;
          }
          // 读盘失败：草稿一字未动，但用户必须知道「外面改了，我看不到」——否则编辑器会
          // 静默停在旧内容上。原生只回一句错误字符串（NotFound 已在原生侧重试过），
          // 前端无法区分瞬时与永久，因此不做盲目重试：重试机会交给下一次真实事件，
          // 这里只如实提示一次，且绝不把读失败包装成一份差异。
          const latest = runtime.document.getSnapshot();
          if (latest.filePath !== changedPath || latest.documentGeneration !== documentGeneration) {
            // 读盘期间换了文档：这次失败属于上一篇，提示会误导当前用户。
            return;
          }
          const noticeKey = `${changedPath}\u0000${documentGeneration}`;
          if (unreadableNoticeKey.current === noticeKey) {
            return;
          }
          unreadableNoticeKey.current = noticeKey;
          showToast(unreadableNotice);
        })
        .catch((error: unknown) => {
          console.warn("外部变更裁决失败", error);
        });
    });
  }, [getRendererPorts, showToast, unreadableNotice]);
}
