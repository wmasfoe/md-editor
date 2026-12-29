"use client";

import { useI18n } from "../lib/i18n/context";
import { isLocale } from "../lib/i18n/detect";
import { LOCALE_LABELS, SUPPORTED_LOCALES } from "../lib/i18n/types";
import { SitePreferenceSelect } from "./site-preference-select";

export function LanguageSwitcher({ label }: { label: string }) {
  const { locale, setLocale } = useI18n();

  return (
    <SitePreferenceSelect
      label={label}
      value={locale}
      onChange={(event) => {
        if (isLocale(event.target.value)) setLocale(event.target.value);
      }}
    >
      {SUPPORTED_LOCALES.map((code) => (
        <option key={code} value={code}>
          {LOCALE_LABELS[code]}
        </option>
      ))}
    </SitePreferenceSelect>
  );
}
