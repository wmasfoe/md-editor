import { builtInThemeCss, type BuiltInThemeId } from "@md-editor/app-ui";

export const SITE_THEME_PRESETS = {
  light: "paper-light",
  dark: "charcoal-dark",
} as const;

export const PREVIEW_THEMES = [
  SITE_THEME_PRESETS.light,
  SITE_THEME_PRESETS.dark,
  "kami-light",
  "night-dark",
] as const satisfies readonly BuiltInThemeId[];

export type PreviewThemeId = (typeof PREVIEW_THEMES)[number];

// Scope the shared product palettes to the sample sheet and individual swatches.
// The shell selector gives the sheet the right palette before the radios hydrate.
export const PREVIEW_THEME_CSS = PREVIEW_THEMES.map((theme) => {
  const scope = ".sf-theme-preview";
  const selector = `${scope} [data-preview-theme="${theme}"]`;
  const scheme = Object.entries(SITE_THEME_PRESETS).find(([, preset]) => preset === theme)?.[0];
  const fallbackRoot =
    scheme && (scheme === "dark" ? 'html[data-theme="dark"]' : 'html:not([data-theme="dark"])');
  const fallback =
    fallbackRoot && `${fallbackRoot} ${scope} .sf-theme-sheet:not([data-preview-theme])`;

  return builtInThemeCss(theme).replaceAll(
    ":root",
    fallback ? `${selector}, ${fallback}` : selector,
  );
}).join("\n");
