import { invoke, isTauri } from "@tauri-apps/api/core";
import { createWatchCommandQueue, listenToWindowWatchEvent } from "./watcher-events";

/** A disk change to the current document. Read its contents via the disk snapshot API. */
export const DOCUMENT_CHANGED_EVENT = "md-editor-document-changed";

interface DocumentWatchOwner {
  readonly path: string;
  readonly watchId: string;
}

interface DocumentWatchEvent extends DocumentWatchOwner {
  readonly generation: number;
}

const enqueue = createWatchCommandQueue();
let requested: DocumentWatchOwner | undefined;
let installed: { owner: DocumentWatchOwner; generation: number } | undefined;

export async function watchDocument(path: string): Promise<void> {
  if (!isTauri()) return;
  const owner: DocumentWatchOwner = {
    path,
    watchId: crypto.getRandomValues(new Uint32Array(4)).join("-"),
  };
  requested = owner;
  try {
    await enqueue(async (generation) => {
      await invoke("watch_markdown_document", { owner, generation });
      installed = { owner, generation };
    });
  } catch (error) {
    console.debug("Failed to watch document:", path, error);
  }
}

export async function unwatchDocument(): Promise<void> {
  if (!isTauri()) return;
  requested = undefined;
  try {
    await enqueue(async () => {
      if (!installed) return;
      await invoke("unwatch_markdown_document", installed);
      installed = undefined;
    });
  } catch (error) {
    console.debug("Failed to unwatch document:", error);
  }
}

export function listenToDocumentChanged(
  handler: (filePath: string) => void,
): (() => void) | undefined {
  return listenToWindowWatchEvent<DocumentWatchEvent>(DOCUMENT_CHANGED_EVENT, (event) => {
    if (
      requested &&
      installed?.owner === requested &&
      event?.generation === installed.generation &&
      event.watchId === requested.watchId &&
      event.path === requested.path
    ) {
      handler(event.path);
    }
  });
}
