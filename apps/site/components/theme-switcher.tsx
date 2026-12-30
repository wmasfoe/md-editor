"use client";

import { MoonIcon, SunIcon } from "@heroicons/react/24/outline";
import { useEffect, useState } from "react";
import {
  applySiteTheme,
  parseSiteThemePreference,
  SITE_THEME_QUERY,
  SITE_THEME_STORAGE_KEY,
  type SiteThemePreference,
} from "../lib/site-theme";
import { SiteDropdown } from "./site-dropdown";

const preferences = ["system", "light", "dark"] as const;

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

  function chooseTheme(next: SiteThemePreference) {
    applySiteTheme(next, window.matchMedia(SITE_THEME_QUERY).matches);
    setPreference(next);
    try {
      localStorage.setItem(SITE_THEME_STORAGE_KEY, next);
    } catch {
      // The selected appearance remains active for this page.
    }
  }

  return (
    <SiteDropdown
      label={label}
      triggerClassName="site-quiet-control site-preference-button"
      trigger={
        <>
          <SunIcon className="site-appearance-sun" aria-hidden />
          <MoonIcon className="site-appearance-moon" aria-hidden />
        </>
      }
      items={preferences.map((value) => ({
        label: options[value],
        checked: value === (preference ?? "system"),
        onSelect: () => chooseTheme(value),
      }))}
    />
  );
}
