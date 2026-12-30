"use client";

import { LanguageIcon } from "@heroicons/react/24/outline";
import { useI18n } from "../lib/i18n/context";
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../lib/i18n/types";
import { SiteDropdown } from "./site-dropdown";

export function LanguageSwitcher({ label }: { label: string }) {
  const { locale, setLocale } = useI18n();

  return (
    <SiteDropdown
      label={label}
      triggerClassName="site-quiet-control site-preference-button"
      trigger={<LanguageIcon aria-hidden />}
      items={SUPPORTED_LOCALES.map((code) => ({
        label: LOCALE_LABELS[code],
        checked: code === locale,
        onSelect: () => {
          if (code !== locale) setLocale(code);
        },
      }))}
    />
  );
}
