export const SITE_THEME_STORAGE_KEY = "inkpoint_theme";
export const SITE_THEME_QUERY = "(prefers-color-scheme: dark)";

export const SITE_THEME_COLORS = { light: "#F7F5EF", dark: "#191715" } as const;

export type SiteTheme = keyof typeof SITE_THEME_COLORS;
export type SiteThemePreference = SiteTheme | "system";

export function parseSiteThemePreference(value: string | null): SiteThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export function applySiteTheme(preference: SiteThemePreference, systemDark: boolean) {
  const theme = preference === "system" ? (systemDark ? "dark" : "light") : preference;
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", SITE_THEME_COLORS[theme]);
}

// Insert the theme-color tag before paint and keep it outside React's metadata hydration.
export const SITE_THEME_BOOTSTRAP = `(() => {
  let theme;
  try { theme = localStorage.getItem(${JSON.stringify(SITE_THEME_STORAGE_KEY)}); } catch {}
  if (theme !== "light" && theme !== "dark") {
    theme = matchMedia(${JSON.stringify(SITE_THEME_QUERY)}).matches ? "dark" : "light";
  }
  const colors = ${JSON.stringify(SITE_THEME_COLORS)};
  document.documentElement.dataset.theme = theme;
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = colors[theme];
  document.head.append(meta);
})();`;
