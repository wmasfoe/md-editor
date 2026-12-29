import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  parseSiteThemePreference,
  SITE_THEME_BOOTSTRAP,
  SITE_THEME_COLORS,
  SITE_THEME_QUERY,
  SITE_THEME_STORAGE_KEY,
} from "../lib/site-theme";

describe("site theme before hydration", () => {
  it.each([
    { stored: "light", systemDark: true, expected: "light" },
    { stored: "dark", systemDark: false, expected: "dark" },
    { stored: "system", systemDark: true, expected: "dark" },
    { stored: null, systemDark: false, expected: "light" },
    { stored: "invalid", systemDark: false, expected: "light" },
    { stored: undefined, systemDark: true, expected: "dark" },
  ] as const)(
    "resolves $expected with $stored stored and system dark $systemDark",
    ({ stored, systemDark, expected }) => {
      const meta = { name: "", content: "" };
      const documentElement = { dataset: { theme: "" } };
      const document = {
        createElement: vi.fn(() => meta),
        documentElement,
        head: { append: vi.fn() },
      };
      const getItem = vi.fn(() => {
        if (stored === undefined) throw new Error("Storage unavailable");
        return stored;
      });
      const matchMedia = vi.fn(() => ({ matches: systemDark }));

      runInNewContext(SITE_THEME_BOOTSTRAP, { document, matchMedia, localStorage: { getItem } });

      expect(getItem).toHaveBeenCalledWith(SITE_THEME_STORAGE_KEY);
      expect(documentElement.dataset.theme).toBe(expected);
      expect(document.createElement).toHaveBeenCalledWith("meta");
      expect(document.head.append).toHaveBeenCalledTimes(1);
      expect(document.head.append).toHaveBeenCalledWith({
        name: "theme-color",
        content: SITE_THEME_COLORS[expected],
      });
      const storedOverride = stored === "light" || stored === "dark";
      expect(parseSiteThemePreference(stored ?? null)).toBe(storedOverride ? expected : "system");
      expect(matchMedia.mock.calls).toEqual(storedOverride ? [] : [[SITE_THEME_QUERY]]);
    },
  );
});
