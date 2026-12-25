/**
 * @file ai-suggestion-request.ts
 * @description
 * Shared host-side guard for asynchronous AI suggestion requests.
 * A request captures its identity plus the renderer instance, document
 * generation and content revision at trigger time. Only the latest request
 * whose captured target is still current may inject a suggestion or show
 * request feedback after an await.
 */
import type { CodeMirrorEditorPorts, EditorSelectionSnapshot } from "@md-editor/editor";

/** Authoritative document version used to reject responses from an older document state. */
export interface AiSuggestionRequestDocument {
  readonly documentGeneration?: number;
  readonly contentRevision?: number;
}

/** Immutable trigger-time evidence for one asynchronous AI suggestion request. */
export interface AiSuggestionRequest {
  readonly id: number;
  readonly signal: AbortSignal;
  readonly ports: CodeMirrorEditorPorts;
  readonly selection: EditorSelectionSnapshot;
  readonly documentGeneration: number | undefined;
  readonly contentRevision: number | undefined;
}

export interface AiSuggestionRequestController {
  /** Start a new latest request, aborting any previous request immediately. */
  begin(
    ports: CodeMirrorEditorPorts,
    document?: AiSuggestionRequestDocument | null,
  ): AiSuggestionRequest;
  /** Whether this response still belongs to the active request and current editor/document. */
  isCurrent(
    request: AiSuggestionRequest,
    currentPorts: CodeMirrorEditorPorts | null | undefined,
    currentDocument?: AiSuggestionRequestDocument | null,
  ): boolean;
  /** Abort and invalidate the active request (supersede or host unmount). */
  cancelActive(): void;
}

function matchesDefined<T>(captured: T | undefined, current: T | undefined): boolean {
  return captured === undefined || current === captured;
}

/**
 * Create a per-host request guard. Each host owns one controller for its
 * suggestion-producing workflow; React hosts cancel it on unmount.
 */
export function createAiSuggestionRequestController(): AiSuggestionRequestController {
  let sequence = 0;
  let active: { readonly id: number; readonly controller: AbortController } | null = null;

  return {
    begin(ports, document) {
      active?.controller.abort();
      const controller = new AbortController();
      const id = (sequence += 1);
      active = { id, controller };
      const selection = Object.freeze({ ...ports.getSelectionSnapshot() });
      return Object.freeze({
        id,
        signal: controller.signal,
        ports,
        selection,
        documentGeneration: document?.documentGeneration ?? selection.documentGeneration,
        contentRevision: document?.contentRevision ?? selection.contentRevision,
      });
    },
    isCurrent(request, currentPorts, currentDocument) {
      if (active?.id !== request.id || request.signal.aborted) return false;
      if (!currentPorts || currentPorts !== request.ports) return false;

      const currentSelection = currentPorts.getSelectionSnapshot();
      if (!matchesDefined(request.selection.clientId, currentSelection.clientId)) return false;
      if (
        !matchesDefined(
          request.selection.documentGeneration,
          currentSelection.documentGeneration,
        ) ||
        !matchesDefined(request.selection.contentRevision, currentSelection.contentRevision)
      ) {
        return false;
      }

      if (
        request.documentGeneration !== undefined &&
        currentDocument?.documentGeneration !== undefined &&
        currentDocument.documentGeneration !== request.documentGeneration
      ) {
        return false;
      }
      if (
        request.contentRevision !== undefined &&
        currentDocument?.contentRevision !== undefined &&
        currentDocument.contentRevision !== request.contentRevision
      ) {
        return false;
      }
      return true;
    },
    cancelActive() {
      active?.controller.abort();
      active = null;
    },
  };
}
