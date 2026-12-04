import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { safeUnlisten } from "./safe-unlisten";

/**
 * 当前文档的磁盘内容发生变化（Rust 侧去抖后发出，payload 为文档绝对路径）。
 *
 * 只监听「当前打开的那一篇文档」：工作区里的文件由 `folder-watcher-events` 负责刷新目录树，
 * 但它无法表达「哪个文件变了」，也不覆盖独立打开的文档。两者的职责在 `document_watcher.rs`
 * 与 `folder_watcher.rs` 的模块注释里固定。
 */
export const DOCUMENT_CHANGED_EVENT = "md-editor-document-changed";

/**
 * 订阅当前文档的磁盘变更事件。
 *
 * 非 Tauri 环境返回 `undefined`；注册失败只记 debug，不冒泡成未捕获 rejection。
 */
export function listenToDocumentChanged(
  handler: (filePath: string) => void,
): (() => void) | undefined {
  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;

  if (!isTauri()) {
    return undefined;
  }

  void listen<string>(DOCUMENT_CHANGED_EVENT, (event) => {
    if (typeof event.payload !== "string" || event.payload.length === 0) {
      return;
    }
    handler(event.payload);
  })
    .then((dispose) => {
      if (disposed) {
        safeUnlisten(dispose);
        return;
      }
      unlisten = dispose;
    })
    .catch((err: unknown) => {
      console.debug(`[tauri] listen to ${DOCUMENT_CHANGED_EVENT} failed:`, err);
    });

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
  };
}
