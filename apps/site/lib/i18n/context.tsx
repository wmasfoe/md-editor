"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { detectClientLocale, STORAGE_KEY_LOCALE } from "./detect";
import { translations } from "./index";
import type { Locale, TranslationSchema } from "./types";

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: TranslationSchema;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  initialLocale: Locale;
  children: ReactNode;
}

function getHtmlLang(locale: Locale): string {
  switch (locale) {
    case "zh":
      return "zh-CN";
    case "zh-Hant":
      return "zh-TW";
    case "ja":
      return "ja";
    case "en":
    default:
      return "en";
  }
}

export function I18nProvider({ initialLocale, children }: I18nProviderProps) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  // Migrate a previously stored language so server-rendered routes can use it too.
  useEffect(() => {
    const clientLocale = detectClientLocale(initialLocale);
    setLocaleState(clientLocale);
    document.documentElement.lang = getHtmlLang(clientLocale);
    if (clientLocale !== initialLocale) {
      saveLocaleCookie(clientLocale);
      router.refresh();
    }
  }, [initialLocale, router]);

  const setLocale = useCallback(
    (nextLocale: Locale) => {
      setLocaleState(nextLocale);
      try {
        localStorage.setItem(STORAGE_KEY_LOCALE, nextLocale);
      } catch {
        // The cookie can still carry the preference when localStorage is unavailable.
      }
      saveLocaleCookie(nextLocale);
      document.documentElement.lang = getHtmlLang(nextLocale);
      router.refresh();
    },
    [router],
  );

  const t = translations[locale] ?? translations.en;

  return <I18nContext.Provider value={{ locale, setLocale, t }}>{children}</I18nContext.Provider>;
}

function saveLocaleCookie(locale: Locale) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${STORAGE_KEY_LOCALE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
}

/**
 * 获取当前语言环境、翻译字典以及切换方法
 */
export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error("useI18n must be used within an I18nProvider");
  }
  return context;
}
