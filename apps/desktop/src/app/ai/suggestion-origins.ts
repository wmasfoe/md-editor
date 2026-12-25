/**
 * @file suggestion-origins.ts
 * @description
 * Per-editor host registry correlating opaque suggestion item ids with the
 * originating host source. Style learning only records accepted items that
 * were explicitly registered as AI suggestions.
 */
import type { CodeMirrorEditorPorts, SuggestionInput } from "@md-editor/editor";

export type SuggestionOrigin = "ai";

const originsByPorts = new WeakMap<CodeMirrorEditorPorts, Map<string, SuggestionOrigin>>();
let suggestionIdSequence = 0;

/** Opaque host-side item id; unique across queues and editor instances in this process. */
export function nextSuggestionId(prefix = "suggestion"): string {
  suggestionIdSequence += 1;
  return `${prefix}-${suggestionIdSequence}`;
}

function pruneOrigins(ports: CodeMirrorEditorPorts, origins: Map<string, SuggestionOrigin>): void {
  const current = ports.getSuggestion();
  const activeItems = current ? current.items.slice(current.activeIndex ?? 0) : [];
  const activeIds = new Set(activeItems.map((item) => item.id));
  for (const id of origins.keys()) {
    if (!activeIds.has(id)) origins.delete(id);
  }
  if (origins.size === 0) originsByPorts.delete(ports);
}

/** Build and show a one-item suggestion queue with a fresh opaque id. */
export function showHostContinuationSuggestion(
  ports: CodeMirrorEditorPorts,
  input: { readonly from: number; readonly to: number; readonly text: string },
  options: { readonly idPrefix?: string; readonly cursorAnchor?: number } = {},
): void {
  showHostSuggestion(
    ports,
    {
      items: [
        {
          id: nextSuggestionId(options.idPrefix ?? "continuation"),
          from: input.from,
          to: input.to,
          text: input.text,
        },
      ],
      activeIndex: 0,
      ...(options.cursorAnchor === undefined ? {} : { cursorAnchor: options.cursorAnchor }),
    },
    "ai",
  );
}

/** Show a host suggestion and replace the previous queue's source associations. */
export function showHostSuggestion(
  ports: CodeMirrorEditorPorts,
  input: SuggestionInput,
  origin: SuggestionOrigin = "ai",
): void {
  // Showing a new queue overwrites old suggestions; drop all old associations first.
  originsByPorts.set(ports, new Map(input.items.map((item) => [item.id, origin])));
  ports.showSuggestion(input);
}

/** Remove associations no longer present in the active suggestion queue (after dismiss/clear). */
export function pruneSuggestionOrigins(ports: CodeMirrorEditorPorts | null | undefined): void {
  if (!ports) return;
  const origins = originsByPorts.get(ports);
  if (origins) pruneOrigins(ports, origins);
}

/** Consume one accepted item's origin; unknown/manual/stale ids are ignored. */
export function takeAcceptedSuggestionOrigin(
  ports: CodeMirrorEditorPorts,
  id: string,
): SuggestionOrigin | undefined {
  const origins = originsByPorts.get(ports);
  if (!origins) return undefined;
  const origin = origins.get(id);
  origins.delete(id);
  pruneOrigins(ports, origins);
  return origin;
}

/** Convenience gate for style learning: only registered AI acceptances count. */
export function consumeAcceptedAiSuggestion(ports: CodeMirrorEditorPorts, id: string): boolean {
  return takeAcceptedSuggestionOrigin(ports, id) === "ai";
}

/** Clear all associations for an editor instance (unmount / port teardown). */
export function clearSuggestionOrigins(ports: CodeMirrorEditorPorts | null | undefined): void {
  if (ports) originsByPorts.delete(ports);
}
