import { describe, expect, it } from "vitest";
import { isDictationLocale, resolveDictationLocale } from "../../src/dictation/locale";

describe("dictation locale resolution", () => {
  it("follows Chinese interfaces to zh-CN and other interfaces to en-US", () => {
    expect(resolveDictationLocale(null, "zh")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "zh-Hant")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "zh-TW")).toBe("zh-CN");
    expect(resolveDictationLocale(null, "en")).toBe("en-US");
    expect(resolveDictationLocale(null, "ja")).toBe("en-US");
  });

  it("keeps an explicit choice regardless of the interface language", () => {
    expect(resolveDictationLocale("en-US", "zh")).toBe("en-US");
    expect(resolveDictationLocale("zh-CN", "en")).toBe("zh-CN");
    expect(resolveDictationLocale("zh-CN", "ja")).toBe("zh-CN");
  });

  it("only accepts the two supported recognition tracks", () => {
    expect(isDictationLocale("zh-CN")).toBe(true);
    expect(isDictationLocale("en-US")).toBe(true);
    expect(isDictationLocale("fr-FR")).toBe(false);
    expect(isDictationLocale("zh")).toBe(false);
    expect(isDictationLocale(null)).toBe(false);
    expect(isDictationLocale(undefined)).toBe(false);
  });
});
