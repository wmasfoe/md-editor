import { describe, expect, it } from "vitest";
import {
  DEFAULT_DICTATION_PREFERENCES,
  DICTATION_PREFERENCES_KEY,
  loadDictationPreferences,
  normalizeDictationPreferences,
  resolveDictationLocale,
  saveDictationPreferences,
} from "../../src/dictation/preferences";

function memoryStorage(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    entries,
  };
}

describe("dictation preferences", () => {
  it("follows Chinese interfaces to zh-CN and other interfaces to en-US", () => {
    expect(resolveDictationLocale(null, "zh")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "zh-Hant")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "en")).toBe("en-US");
    expect(resolveDictationLocale(null, "ja")).toBe("en-US");
    expect(resolveDictationLocale("en-US", "zh")).toBe("en-US");
    expect(resolveDictationLocale("zh-CN", "en")).toBe("zh-CN");
  });

  it("normalizes invalid stored fields to defaults", () => {
    expect(normalizeDictationPreferences(null)).toEqual(DEFAULT_DICTATION_PREFERENCES);
    expect(normalizeDictationPreferences({ locale: "fr-FR" })).toEqual(
      DEFAULT_DICTATION_PREFERENCES,
    );
    expect(
      normalizeDictationPreferences({
        locale: "en-US",
        bodyLongPressEnabled: true,
        hintDismissed: true,
      }),
    ).toEqual({ locale: "en-US", bodyLongPressEnabled: true, hintDismissed: true });
  });

  it("persists and reloads preferences locally", () => {
    const storage = memoryStorage();
    saveDictationPreferences(
      { locale: "zh-CN", bodyLongPressEnabled: true, hintDismissed: false },
      storage,
    );
    expect(JSON.parse(storage.entries.get(DICTATION_PREFERENCES_KEY) ?? "{}")).toEqual({
      locale: "zh-CN",
      bodyLongPressEnabled: true,
      hintDismissed: false,
    });
    expect(loadDictationPreferences(storage)).toEqual({
      locale: "zh-CN",
      bodyLongPressEnabled: true,
      hintDismissed: false,
    });
  });

  it("falls back safely on corrupt JSON, missing storage, or storage exceptions", () => {
    expect(loadDictationPreferences(memoryStorage({ [DICTATION_PREFERENCES_KEY]: "{" }))).toEqual(
      DEFAULT_DICTATION_PREFERENCES,
    );
    expect(loadDictationPreferences(null)).toEqual(DEFAULT_DICTATION_PREFERENCES);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(loadDictationPreferences(throwing)).toEqual(DEFAULT_DICTATION_PREFERENCES);
    expect(() =>
      saveDictationPreferences({ ...DEFAULT_DICTATION_PREFERENCES }, throwing),
    ).not.toThrow();
  });
});
