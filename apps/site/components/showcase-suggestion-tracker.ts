/**
 * @file showcase-suggestion-tracker.ts
 * @description
 * Host-side correlation between showcase suggestion item ids and flow steps.
 * It never advances on document changes; only explicit acceptance of a known
 * active-suggestion id can do that. Rejection, overwrite and unmount clear stale
 * associations.
 */
export interface ShowcaseSuggestionOrigin {
  readonly stage: "grammar" | "continuation";
  readonly index: number;
}

export class ShowcaseSuggestionTracker {
  readonly #origins = new Map<string, ShowcaseSuggestionOrigin>();

  /** Register a newly shown queue; overwriting clears all previous associations. */
  replace(
    items: readonly { readonly id: string }[],
    originFor: (index: number) => ShowcaseSuggestionOrigin,
  ): void {
    this.#origins.clear();
    items.forEach((item, index) => {
      this.#origins.set(item.id, originFor(index));
    });
  }

  /** Consume one accepted item. Unknown/manual/stale ids return undefined. */
  take(id: string): ShowcaseSuggestionOrigin | undefined {
    const origin = this.#origins.get(id);
    this.#origins.delete(id);
    return origin;
  }

  /** Keep only ids still active after rejection or internal clearing. */
  retain(activeIds: ReadonlySet<string>): void {
    for (const id of this.#origins.keys()) {
      if (!activeIds.has(id)) this.#origins.delete(id);
    }
  }

  clear(): void {
    this.#origins.clear();
  }

  has(id: string): boolean {
    return this.#origins.has(id);
  }
}

export function activeSuggestionItemIds(
  items: readonly { readonly id: string }[] | undefined,
): Set<string> {
  return new Set(items?.map((item) => item.id) ?? []);
}
