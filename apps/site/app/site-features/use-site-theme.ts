"use client";

import { useEffect, useState } from "react";

export type SiteTheme = "light" | "dark";

/** 读取站点壳层写在 html[data-theme] 上的当前主题。 */
export function readSiteTheme(): SiteTheme {
  if (typeof document === "undefined") return "light";
  const attribute = document.documentElement.dataset.theme;
  if (attribute === "dark") return "dark";
  if (attribute === "light") return "light";
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

/**
 * The preview can change its own theme. Every shell theme application, even
 * one that resolves to the same color scheme, replaces that temporary choice.
 */
export function useSiteThemePreview() {
  const [theme, setTheme] = useState<SiteTheme>(() => readSiteTheme());

  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setTheme(readSiteTheme());
    sync();

    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onMediaChange = () => {
      if (!root.dataset.theme) sync();
    };
    media.addEventListener("change", onMediaChange);

    return () => {
      observer.disconnect();
      media.removeEventListener("change", onMediaChange);
    };
  }, []);

  return [theme, setTheme] as const;
}
