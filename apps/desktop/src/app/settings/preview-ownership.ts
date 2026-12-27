/** Ordering is assigned before publication, so IPC delivery order cannot grant ownership. */
export interface PreviewOwnership {
  readonly windowGeneration: number;
  readonly editingSequence: number;
}

declare global {
  interface Window {
    readonly __INKPOINT_SETTINGS_WINDOW_GENERATION__?: number;
  }
}

const sequenceStorageKey = "inkpoint:settings-preview-editing-sequence";
let inProcessEditingSequence = 0;

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function nextPreviewOwnership(): PreviewOwnership | undefined {
  const generation = window.__INKPOINT_SETTINGS_WINDOW_GENERATION__;
  if (!isPositiveInteger(generation)) {
    // In-process hosts have no native generation, but can still order controller remounts.
    return { windowGeneration: 0, editingSequence: ++inProcessEditingSequence };
  }

  try {
    // sessionStorage follows this WebView through document reloads. Stamp ownership only
    // after saving the sequence so a reload cannot reuse an already published value.
    const previous = Number(window.sessionStorage.getItem(sequenceStorageKey));
    const next = (isPositiveInteger(previous) ? previous : 0) + 1;
    if (!isPositiveInteger(next)) return undefined;
    window.sessionStorage.setItem(sequenceStorageKey, String(next));
    return { windowGeneration: generation, editingSequence: next };
  } catch (error) {
    console.warn("无法记录设置预览会话序号", error);
    return undefined;
  }
}

export function normalizePreviewOwnership(value: unknown): PreviewOwnership | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { windowGeneration, editingSequence } = value as Partial<PreviewOwnership>;
  if (
    (windowGeneration === 0 || isPositiveInteger(windowGeneration)) &&
    isPositiveInteger(editingSequence)
  ) {
    return { windowGeneration, editingSequence };
  }
  return undefined;
}

interface PreviewEventIdentity {
  readonly sessionId: string;
  readonly sequence: number;
  readonly ownership?: PreviewOwnership;
}

export function createPreviewEventGate() {
  const lastSequenceBySession = new Map<string, number>();
  const closedSessions = new Set<string>();
  let activeSessionId: string | null = null;
  let latest: (PreviewEventIdentity & { ownership: PreviewOwnership; ended: boolean }) | undefined;

  return (event: PreviewEventIdentity, ended: boolean): "preview" | "end" | "ignore" => {
    const { ownership, sequence, sessionId } = event;
    if (ownership) {
      if (latest) {
        const order =
          ownership.windowGeneration - latest.ownership.windowGeneration ||
          ownership.editingSequence - latest.ownership.editingSequence;
        if (
          order < 0 ||
          (order === 0 &&
            (sessionId !== latest.sessionId || latest.ended || sequence <= latest.sequence))
        )
          return "ignore";
      }
      latest = { sessionId, sequence, ownership, ended };
      return ended ? "end" : "preview";
    }

    // Unordered embedded/legacy events have no authority over an ordered sender.
    if (
      latest ||
      sequence <= (lastSequenceBySession.get(sessionId) ?? 0) ||
      closedSessions.has(sessionId)
    )
      return "ignore";
    lastSequenceBySession.set(sessionId, sequence);
    if (!ended) {
      activeSessionId = sessionId;
      return "preview";
    }
    closedSessions.add(sessionId);
    if (activeSessionId !== null && activeSessionId !== sessionId) return "ignore";
    activeSessionId = null;
    return "end";
  };
}
