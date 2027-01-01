import { invoke, isTauri } from "@tauri-apps/api/core";
import { getEditorWindowGeneration } from "./editor-window-generation";
import { createWatchCommandQueue, listenToWindowWatchEvent } from "./watcher-events";

/** 工作区内文件发生变化（Rust 侧去抖后发出）。 */
export const FOLDER_CHANGED_EVENT = "md-editor-folder-changed";
/** 监听根目录本身消失或被替换。见 `folder_watcher.rs`。 */
export const FOLDER_MISSING_EVENT = "md-editor-folder-missing";

export interface FolderWatchOwner {
  readonly rootPath: string;
  readonly workspaceSession: number;
  readonly watchId: string;
}

interface FolderWatchEvent extends FolderWatchOwner {
  readonly generation: number;
}

const enqueue = createWatchCommandQueue();
let requested: FolderWatchOwner | undefined;
let installed: FolderWatchEvent | undefined;

function matches(expected: FolderWatchOwner, actual: FolderWatchOwner): boolean {
  return (
    expected.watchId === actual.watchId &&
    expected.rootPath === actual.rootPath &&
    expected.workspaceSession === actual.workspaceSession
  );
}

export async function watchFolder(owner: FolderWatchOwner): Promise<void> {
  if (!isTauri()) return;
  requested = owner;
  await enqueue(async (generation) => {
    await invoke("watch_folder", { owner, generation });
    installed = { ...owner, generation };
  });
}

export async function unwatchFolder(owner: FolderWatchOwner): Promise<void> {
  if (!isTauri()) return;
  if (requested && matches(requested, owner)) requested = undefined;
  await enqueue(async (generation) => {
    await invoke("unwatch_folder", { owner, generation });
    if (installed && matches(installed, owner)) installed = undefined;
  });
}

export async function setWorkspaceStyleScope(
  rootPath: string | null,
  workspaceSession: number,
): Promise<void> {
  if (isTauri()) {
    const generation = await getEditorWindowGeneration();
    await invoke("set_workspace_style_scope", { rootPath, workspaceSession, generation });
  }
}

function listenToFolderEvent(
  eventName: string,
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  return listenToWindowWatchEvent<FolderWatchEvent>(eventName, (event) => {
    if (
      installed &&
      requested &&
      event?.generation === installed.generation &&
      matches(installed, event) &&
      matches(requested, event)
    ) {
      handler(requested);
    }
  });
}

export function listenToFolderChanged(
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  return listenToFolderEvent(FOLDER_CHANGED_EVENT, handler);
}

export function listenToFolderMissing(
  handler: (owner: FolderWatchOwner) => void,
): (() => void) | undefined {
  return listenToFolderEvent(FOLDER_MISSING_EVENT, handler);
}
