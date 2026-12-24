/**
 * @file wysiwyg/view/suggestion-model.ts
 * @description
 * Generic inline suggestion data model: queue items, display labels, normalization
 * and the accepted-transaction payload. Keeps only `@codemirror/state` dependencies
 * so state fields, decorations and host ports share one contract.
 */
import { Annotation, Facet } from "@codemirror/state";

export interface SuggestionItem {
  /** Host-owned opaque correlation identifier. */
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly originalText?: string;
  readonly explanation?: string;
  /** Optional host-localized display badge (for example a category label). */
  readonly badge?: string;
}

export interface SuggestionLabels {
  readonly accept?: string;
  readonly dismiss?: string;
  readonly tabKey?: string;
  readonly escKey?: string;
  readonly viewportAbove?: string;
  readonly viewportBelow?: string;
  readonly viewportLocate?: string;
}

/** @internal */
export const DEFAULT_SUGGESTION_LABELS: Required<SuggestionLabels> = Object.freeze({
  accept: "Accept",
  dismiss: "Dismiss",
  tabKey: "Tab",
  escKey: "Esc",
  viewportAbove: "Suggestion above",
  viewportBelow: "Suggestion below",
  viewportLocate: "Locate",
});

const SUGGESTION_LABEL_KEYS = [
  "accept",
  "dismiss",
  "tabKey",
  "escKey",
  "viewportAbove",
  "viewportBelow",
  "viewportLocate",
] as const satisfies readonly (keyof SuggestionLabels)[];

/** Merge label overrides while ignoring explicit undefined fields. @internal */
export function resolveSuggestionLabels(
  ...layers: readonly (SuggestionLabels | undefined)[]
): Required<SuggestionLabels> {
  const merged: Record<keyof SuggestionLabels, string> = { ...DEFAULT_SUGGESTION_LABELS };
  for (const layer of layers) {
    if (!layer) continue;
    for (const key of SUGGESTION_LABEL_KEYS) {
      const value = layer[key];
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

/** @internal */
export const suggestionLabelsFacet = Facet.define<
  SuggestionLabels | undefined,
  Required<SuggestionLabels>
>({
  combine: (values) => resolveSuggestionLabels(...values),
});

/** Single queue input shape accepted by `showSuggestion` and returned by `getSuggestion`. */
export interface SuggestionInput {
  readonly items: readonly SuggestionItem[];
  readonly activeIndex?: number;
  readonly labels?: SuggestionLabels;
  /** Caret anchor at trigger time (for suggestions located away from the caret). */
  readonly cursorAnchor?: number;
}

/** Internal normalized queue state; viewport scroll progress is intentionally not public. */
export interface SuggestionState {
  readonly items: readonly SuggestionItem[];
  readonly activeIndex: number;
  readonly labels?: SuggestionLabels;
  readonly cursorAnchor?: number;
  readonly hasScrolledIntoView: boolean;
}

/** Validate and normalize a single queue input. @internal */
export function normalizeSuggestionState(
  input: SuggestionInput | null | undefined,
): SuggestionState | null {
  if (!input || !Array.isArray(input.items) || input.items.length === 0) return null;

  const seenIds = new Set<string>();
  const validItems: SuggestionItem[] = [];
  for (const item of input.items) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id !== "string" || item.id.length === 0 || seenIds.has(item.id)) continue;
    if (
      typeof item.from !== "number" ||
      typeof item.to !== "number" ||
      item.from > item.to ||
      typeof item.text !== "string" ||
      item.text.length === 0
    ) {
      continue;
    }
    if (item.originalText !== undefined && item.originalText === item.text) continue;
    seenIds.add(item.id);
    validItems.push(item);
  }

  if (validItems.length === 0) return null;

  const rawActiveIndex =
    typeof input.activeIndex === "number" && Number.isFinite(input.activeIndex)
      ? Math.trunc(input.activeIndex)
      : 0;
  const activeIndex = Math.min(Math.max(0, rawActiveIndex), validItems.length - 1);

  return {
    items: validItems,
    activeIndex,
    labels: input.labels,
    cursorAnchor:
      typeof input.cursorAnchor === "number" && Number.isFinite(input.cursorAnchor)
        ? input.cursorAnchor
        : undefined,
    hasScrolledIntoView: false,
  };
}

/** Public projection without internal scroll progress. @internal */
export function toSuggestionInput(state: SuggestionState): SuggestionInput {
  return {
    items: state.items,
    activeIndex: state.activeIndex,
    ...(state.labels === undefined ? {} : { labels: state.labels }),
    ...(state.cursorAnchor === undefined ? {} : { cursorAnchor: state.cursorAnchor }),
  };
}

/** User accepted one suggestion and the document actually changed. */
export interface SuggestionAcceptedEvent {
  readonly id: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  /** Replaced source text; empty string for pure insertion. */
  readonly originalText: string;
}

/**
 * Marks a transaction as an accepted suggestion whose text changed.
 * @internal
 */
export const suggestionAcceptedAnnotation = Annotation.define<SuggestionAcceptedEvent>();
