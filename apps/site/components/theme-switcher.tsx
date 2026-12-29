"use client";

import { useEffect, useState } from "react";
import {
  applySiteTheme,
  parseSiteThemePreference,
  SITE_THEME_QUERY,
  SITE_THEME_STORAGE_KEY,
  type SiteThemePreference,
} from "../lib/site-theme";
import { SitePreferenceSelect } from "./site-preference-select";

interface ThemeSwitcherProps {
  label: string;
  options: Record<SiteThemePreference, string>;
}

export function ThemeSwitcher({ label, options }: ThemeSwitcherProps) {
  const [preference, setPreference] = useState<SiteThemePreference | null>(null);

  useEffect(() => {
    try {
      setPreference(parseSiteThemePreference(localStorage.getItem(SITE_THEME_STORAGE_KEY)));
    } catch {
      // The system appearance still works when browser storage is unavailable.
      setPreference("system");
    }

    function syncStorage(event: StorageEvent) {
      if (
        event.storageArea === localStorage &&
        (event.key === SITE_THEME_STORAGE_KEY || event.key === null)
      ) {
        setPreference(parseSiteThemePreference(event.newValue));
      }
    }

    window.addEventListener("storage", syncStorage);
    return () => window.removeEventListener("storage", syncStorage);
  }, []);

  useEffect(() => {
    // Preserve the bootstrap result until the saved preference has been read.
    if (preference === null) return;
    const system = window.matchMedia(SITE_THEME_QUERY);
    const syncSystem = () => applySiteTheme(preference, system.matches);
    syncSystem();
    if (preference !== "system") return;
    system.addEventListener("change", syncSystem);
    return () => system.removeEventListener("change", syncSystem);
  }, [preference]);

  function chooseTheme(value: string) {
    const next = parseSiteThemePreference(value);
    applySiteTheme(next, window.matchMedia(SITE_THEME_QUERY).matches);
    setPreference(next);
    try {
      localStorage.setItem(SITE_THEME_STORAGE_KEY, next);
    } catch {
      // The selected appearance remains active for this page.
    }
  }

  return (
    <SitePreferenceSelect
      label={label}
      value={preference ?? "system"}
      onChange={(event) => chooseTheme(event.target.value)}
    >
      <option value="system">{options.system}</option>
      <option value="light">{options.light}</option>
      <option value="dark">{options.dark}</option>
    </SitePreferenceSelect>
  );
}
