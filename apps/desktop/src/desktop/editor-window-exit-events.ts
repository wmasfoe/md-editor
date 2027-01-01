import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export interface EditorExitRequest {
  readonly id: string;
  readonly phase: "freeze" | "prepare" | "thaw";
}

let handleRequest: ((request: EditorExitRequest) => void) | undefined;
let pending: EditorExitRequest | undefined;

/** Install before the window becomes visible. React can take over after readiness. */
export function listenToEditorExitRequests(): Promise<() => void> {
  return getCurrentWebviewWindow().listen<EditorExitRequest>(
    "md-editor:app-exit",
    ({ payload }) => {
      if (handleRequest) {
        handleRequest(payload);
      } else if (payload.phase === "freeze") {
        pending = payload;
      } else if (payload.phase === "thaw" && pending?.id === payload.id) {
        pending = undefined;
      }
    },
  );
}

export function bindEditorExitHandler(handle: (request: EditorExitRequest) => void): () => void {
  handleRequest = handle;
  if (pending) {
    // A StrictMode effect replay may replace the receiver in this turn.
    queueMicrotask(() => {
      if (handleRequest !== handle) return;
      const waiting = pending;
      pending = undefined;
      if (waiting) handle(waiting);
    });
  }
  return () => {
    if (handleRequest === handle) handleRequest = undefined;
  };
}
