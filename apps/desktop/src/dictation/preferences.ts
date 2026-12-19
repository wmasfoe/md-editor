/**
 * @fileoverview Local-only dictation preferences: language selection and the
 * body long-press opt-in live in localStorage, never in documents or cloud.
 */
import type { DictationLocale } from "./types.ts";

export const DICTATION_PREFERENCES_KEY = "inkpoint-dictation-preferences";

export interface DictationPreferences {
  /** Explicit pick; null follows the current interface language (zh/en). */
  readonly locale: DictationLocale | null;
  /** Long-press in the editor body is opt-in and defaults to off. */
  readonly bodyLongPressEnabled: boolean;
  /** One-time first-run body hint has been shown or explicitly turned off. */
  readonly hintDismissed: boolean;
}

export type DictationPreferencesStorage = Pick<Storage, "getItem" | "setItem">;

export const DEFAULT_DICTATION_PREFERENCES: DictationPreferences = Object.freeze({
  locale: null,
  bodyLongPressEnabled: false,
  hintDismissed: false,
});

export function isDictationLocale(value: unknown): value is DictationLocale {
  return value === "zh-CN" || value === "en-US";
}

/** Initial dictation language follows Chinese interfaces to zh-CN and others to en-US. */
export function resolveDictationLocale(
  preference: DictationLocale | null,
  uiLocale: string,
): DictationLocale {
  if (preference !== null) return preference;
  return uiLocale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

export function normalizeDictationPreferences(raw: unknown): DictationPreferences {
  if (!raw || typeof raw !== "object") return DEFAULT_DICTATION_PREFERENCES;
  const value = raw as Record<string, unknown>;
  return {
    locale: isDictationLocale(value.locale) ? value.locale : null,
    bodyLongPressEnabled: value.bodyLongPressEnabled === true,
    hintDismissed: value.hintDismissed === true,
  };
}

function defaultStorage(): DictationPreferencesStorage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadDictationPreferences(
  storage: DictationPreferencesStorage | null = defaultStorage(),
): DictationPreferences {
  if (!storage) return DEFAULT_DICTATION_PREFERENCES;
  try {
    const raw = storage.getItem(DICTATION_PREFERENCES_KEY);
    if (!raw) return DEFAULT_DICTATION_PREFERENCES;
    return normalizeDictationPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_DICTATION_PREFERENCES;
  }
}

export function saveDictationPreferences(
  preferences: DictationPreferences,
  storage: DictationPreferencesStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(DICTATION_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Storage can be disabled or full; preferences then only live for this session.
  }
}
