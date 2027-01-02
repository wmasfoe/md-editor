import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  getEditorWindowGeneration,
  registerEditorWindowGeneration,
} from "./editor-window-generation";
import { safeUnlisten } from "./safe-unlisten";
import { listenToEditorExitRequests } from "./editor-window-exit-events";
import type { ReferenceLocation } from "../app/references/reference-index";
import type { WorkspaceTextMatch } from "../app/search/workspace-search-types";

const OPEN_EVENT = "md-editor:editor-window-open";

export type EditorOpenKind = "document" | "workspace";
export type EditorOpenOutcome = "opened" | "positioned" | "unpositioned" | "cancelled" | "failed";
export type EditorOpenNavigation =
  | { readonly kind: "fragment"; readonly fragment: string }
  | ({ readonly kind: "reference" } & Pick<ReferenceLocation, "line" | "occurrence">)
  | {
      readonly kind: "search";
      readonly version: string;
      readonly match: Pick<WorkspaceTextMatch, "line" | "from" | "to"> & {
        readonly context?: WorkspaceTextMatch["context"];
      };
    };

interface OpenRequest {
  readonly requestId: string;
  readonly generation: number;
  readonly kind: EditorOpenKind;
  readonly path: string;
  readonly navigation?: unknown;
  readonly navigationOnly?: boolean;
}

interface EditorPaths {
  readonly documentPath: string | null;
  readonly workspacePath: string | null;
  readonly occupied?: boolean;
}

interface RouteTarget {
  readonly label: string;
  readonly outcome: "focused" | "opened" | "positioned" | "unpositioned" | "cancelled";
}

interface OpenConsumer {
  readonly readPaths: () => EditorPaths;
  readonly open: (request: OpenRequest) => Promise<EditorOpenOutcome>;
  readonly onError: (error: unknown) => void;
}

let consumer: OpenConsumer | undefined;
let revision = 0;
const emptyPaths: EditorPaths = { documentPath: null, workspacePath: null, occupied: false };
let lastPaths: EditorPaths | null = emptyPaths;
let draining = false;
let requested = false;
let published: Promise<void> = Promise.resolve();

function snapshot(paths: EditorPaths) {
  return { ...paths, revision: ++revision };
}

/** Subscribe before ready. Requests can be queued until the controller binds. */
export function initializeEditorWindowRouting(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  return registerEditorWindowGeneration(async () => {
    await invoke("wait_for_editor_start");
    const webview = getCurrentWebviewWindow();
    const unlisten = await webview.listen(OPEN_EVENT, () => void drain());
    let unlistenExit: (() => void) | undefined;
    try {
      unlistenExit = await listenToEditorExitRequests();
      const ready = await invoke<{ label: string; generation: number }>("editor_window_ready", {
        snapshot: snapshot(emptyPaths),
      });
      if (
        ready.label !== webview.label ||
        !Number.isSafeInteger(ready.generation) ||
        ready.generation <= 0
      ) {
        throw new Error("Invalid editor window registration.");
      }
      return ready.generation;
    } catch (error) {
      safeUnlisten(unlistenExit);
      safeUnlisten(unlisten);
      throw error;
    }
  }).then(() => undefined);
}

export function publishEditorWindowPaths(): Promise<void> {
  if (!consumer || draining) return published;
  const { readPaths } = consumer;
  const paths = readPaths();
  if (
    paths.documentPath === lastPaths?.documentPath &&
    paths.workspacePath === lastPaths?.workspacePath &&
    paths.occupied === lastPaths?.occupied
  ) {
    return published;
  }
  lastPaths = paths;
  const update = snapshot(paths);
  const pending = published
    .catch(() => undefined)
    .then(async () => {
      const generation = await getEditorWindowGeneration();
      await invoke("editor_window_update", { generation, snapshot: update });
    });
  published = pending;
  void pending.catch(() => {
    if (published === pending) {
      // Re-sample the paths on the next explicit route or state change.
      lastPaths = null;
      published = Promise.resolve();
    }
  });
  return pending;
}

async function drain(): Promise<void> {
  requested = true;
  if (!consumer || draining) return;
  const initialConsumer = consumer;
  draining = true;
  requested = false;
  try {
    const generation = await getEditorWindowGeneration();
    await published.catch(() => undefined);
    for (;;) {
      const owner = consumer;
      if (!owner) return;
      const request = await invoke<OpenRequest | null>("editor_window_take_open", { generation });
      if (request === null) {
        if (!requested) break;
        requested = false;
        continue;
      }
      let outcome: EditorOpenOutcome = "failed";
      let openError: unknown;
      try {
        if (request.generation !== generation) throw new Error("Stale editor window request.");
        outcome = consumer ? await consumer.open(request) : "cancelled";
      } catch (error) {
        openError = error;
      }
      let paths = lastPaths ?? emptyPaths;
      try {
        paths = (consumer ?? owner).readPaths();
      } catch (error) {
        outcome = "failed";
        openError = error;
      }
      await invoke("editor_window_complete_open", {
        generation,
        requestId: request.requestId,
        outcome,
        snapshot: snapshot(paths),
      });
      lastPaths = paths;
      if (openError !== undefined) owner.onError(openError);
    }
  } catch (error) {
    (consumer ?? initialConsumer).onError(error);
  } finally {
    draining = false;
    if (requested && consumer) {
      // An open may be queued while a rejected receipt is in flight.
      // Consume that wake once, without retrying the failed receipt.
      queueMicrotask(() => {
        if (requested && !draining) void drain();
      });
    } else {
      void publishEditorWindowPaths().catch((error: unknown) => initialConsumer.onError(error));
    }
  }
}

export function bindEditorWindowOpenConsumer(next: OpenConsumer): (() => void) | undefined {
  if (!isTauri()) return undefined;
  consumer = next;
  // Also drains cold-start requests and notifications received before React mounted.
  void drain();
  return () => {
    if (consumer === next) consumer = undefined;
  };
}

export async function openInEditorWindow(
  kind: EditorOpenKind,
  path: string,
  navigation?: EditorOpenNavigation,
): Promise<RouteTarget> {
  const generation = await getEditorWindowGeneration();
  await publishEditorWindowPaths();
  return invoke<RouteTarget>("editor_window_open", { generation, kind, path, navigation });
}

export function pickEditorOpenPath(kind: EditorOpenKind): Promise<string | null> {
  return invoke<string | null>("pick_editor_open_path", { kind });
}

export function reserveInitialWorkspaceDocument(
  request: Pick<OpenRequest, "generation" | "requestId">,
  path: string,
): Promise<boolean> {
  return invoke<boolean>("editor_window_reserve_document", { ...request, path });
}

export function beginRoutedEditorOpen(
  request: Pick<OpenRequest, "generation" | "requestId">,
): Promise<void> {
  return invoke("editor_window_begin_apply", request);
}

export function verifyNavigationTarget(
  request: Pick<OpenRequest, "generation" | "requestId">,
  path: string,
): Promise<boolean> {
  return invoke<boolean>("editor_window_verify_navigation_target", { ...request, path });
}

export async function newEditorWindow(): Promise<string> {
  return invoke<string>("editor_window_new", { generation: await getEditorWindowGeneration() });
}
