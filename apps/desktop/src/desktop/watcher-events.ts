import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getEditorWindowGeneration } from "./editor-window-generation";
import { safeUnlisten } from "./safe-unlisten";

/** Preserve IPC order even when a command is suspended waiting for editor_window_ready. */
export function createWatchCommandQueue(): (
  command: (generation: number) => Promise<void>,
) => Promise<void> {
  let tail: Promise<void> = Promise.resolve();
  return (command) => {
    const next = tail.then(async () => command(await getEditorWindowGeneration()));
    tail = next.catch(() => undefined);
    return next;
  };
}

export function listenToWindowWatchEvent<T>(
  eventName: string,
  handler: (payload: T) => void,
): (() => void) | undefined {
  if (!isTauri()) return undefined;

  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;
  void getCurrentWebviewWindow()
    .listen<T>(eventName, ({ payload }) => {
      if (!disposed) handler(payload);
    })
    .then((dispose) => {
      if (disposed) safeUnlisten(dispose);
      else unlisten = dispose;
    })
    .catch((error: unknown) => {
      console.debug(`[tauri] listen to ${eventName} failed:`, error);
    });

  return () => {
    disposed = true;
    const dispose = unlisten;
    unlisten = undefined;
    safeUnlisten(dispose);
  };
}
