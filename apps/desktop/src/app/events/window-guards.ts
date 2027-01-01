import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { safeUnlisten } from "../../desktop/safe-unlisten";
import { isDiscardProtectionRequired } from "@md-editor/core";
import { runtime } from "../runtime/editor-runtime";

export function bindBrowserDirtyDocumentGuard(settleInput: () => boolean) {
  // Tauri close is handled by an awaited native close request. beforeunload cannot await IPC.
  if (isTauri()) return undefined;
  const handler = (event: BeforeUnloadEvent) => {
    if (settleInput() && !isDiscardProtectionRequired(runtime.document.getSnapshot())) return;
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", handler);
  return () => window.removeEventListener("beforeunload", handler);
}

export function bindTauriCloseGuard(
  closeDocument: (destroy: () => Promise<void>) => Promise<void>,
) {
  if (!isTauri()) return undefined;
  let unlisten: (() => void | Promise<void>) | undefined;
  let disposed = false;
  let pending = false;
  const window = getCurrentWindow();
  void window
    .onCloseRequested((event) => {
      // A clean core snapshot may still have DOM composition or an uncommitted table cell.
      event.preventDefault();
      if (pending || disposed) return;
      pending = true;
      void (async () => {
        try {
          await closeDocument(async () => {
            if (!disposed) await invoke("destroy_editor_window");
          });
        } catch (error) {
          console.error("Could not close the document window", error);
        } finally {
          pending = false;
        }
      })();
    })
    .then((dispose) => {
      if (disposed) safeUnlisten(dispose);
      else unlisten = dispose;
    })
    .catch((error: unknown) => console.warn("Could not bind document close protection", error));
  return () => {
    disposed = true;
    safeUnlisten(unlisten);
  };
}
