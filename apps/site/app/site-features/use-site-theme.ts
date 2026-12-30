"use client";

import { useEffect, useState } from "react";
import { parseSiteThemePreference, SITE_THEME_QUERY } from "../../lib/site-theme";
import { SITE_THEME_PRESETS, type PreviewThemeId } from "./theme-preview-palettes";

/**
 * The preview can change its own theme. Every shell theme application, even
 * one that resolves to the same color scheme, resets its selection and hover.
 */
export function useSiteThemePreview() {
  const [selected, setSelected] = useState<PreviewThemeId>();
  const [hovered, setHovered] = useState<PreviewThemeId>();

  function select(theme: PreviewThemeId) {
    setSelected(theme);
    setHovered(undefined);
  }

  useEffect(() => {
    const root = document.documentElement;
    const media = window.matchMedia(SITE_THEME_QUERY);
    const sync = () => {
      const scheme = parseSiteThemePreference(root.dataset.theme ?? null);
      const resolved = scheme === "system" ? (media.matches ? "dark" : "light") : scheme;
      setSelected(SITE_THEME_PRESETS[resolved]);
      setHovered(undefined);
    };

    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    sync();

    const onMediaChange = () => {
      if (!root.dataset.theme) sync();
    };
    media.addEventListener("change", onMediaChange);

    return () => {
      observer.disconnect();
      media.removeEventListener("change", onMediaChange);
    };
  }, []);

  return { selected, hovered, select, setHovered };
}
