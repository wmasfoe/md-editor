import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { safeUnlisten } from "./safe-unlisten";

/** 工作区内文件发生变化（Rust 侧去抖后发出）。 */
export const FOLDER_CHANGED_EVENT = "md-editor-folder-changed";
/** 监听根目录本身消失（被删除、改名或移走）。见 `folder_watcher.rs`。 */
export const FOLDER_MISSING_EVENT = "md-editor-folder-missing";

export interface FolderWatchOwner {
  readonly rootPath: string;
  readonly workspaceSession: number;
  readonly watchId: string;
}

export async function watchFolder(owner: FolderWatchOwner): Promise<void> {
  if (isTauri()) await invoke("watch_folder", { owner });
}

export async function unwatchFolder(owner: FolderWatchOwner): Promise<void> {
  if (isTauri()) await invoke("unwatch_folder", { owner });
}

export async function setWorkspaceStyleScope(
  rootPath: string | null,
  workspaceSession: number,
): Promise<void> {
  if (isTauri()) await invoke("set_workspace_style_scope", { rootPath, workspaceSession });
}

/**
 * 订阅一个 Rust 侧文件夹事件。
 *
 * 非 Tauri 环境返回 `undefined`；注册失败只记 debug，不冒泡成未捕获 rejection。
 */
function listenToFolderEvent(
  eventName: string,
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;

  if (!isTauri()) {
    return undefined;
  }

  void listen<FolderWatchOwner>(eventName, ({ payload }) => {
    if (!disposed) handler(payload);
  })
    .then((dispose) => {
      if (disposed) {
        safeUnlisten(dispose);
        return;
      }
      unlisten = dispose;
    })
    .catch((err: unknown) => {
      console.debug(`[tauri] listen to ${eventName} failed:`, err);
    });

  return () => {
    disposed = true;
    const fn = unlisten;
    unlisten = undefined;
    safeUnlisten(fn);
  };
}

/** 订阅工作区文件变化事件。 */
export function listenToFolderChanged(
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  return listenToFolderEvent(FOLDER_CHANGED_EVENT, handler);
}

/** 订阅「监听根目录已消失」事件。 */
export function listenToFolderMissing(
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  return listenToFolderEvent(FOLDER_MISSING_EVENT, handler);
}
