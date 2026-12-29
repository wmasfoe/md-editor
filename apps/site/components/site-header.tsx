"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "../lib/i18n/context";
import type { Locale } from "../lib/i18n/types";
import { PLAYGROUND_PATH } from "../lib/site-links";
import { InkpointWordmark } from "./inkpoint-wordmark";
import { LanguageSwitcher } from "./language-switcher";
import { ThemeSwitcher } from "./theme-switcher";

const labels = {
  en: {
    features: "Features",
    log: "Changelog",
    online: "Try online",
    appearance: "Appearance",
    language: "Language",
    system: "System",
    light: "Light",
    dark: "Dark",
  },
  zh: {
    features: "功能",
    log: "更新日志",
    online: "在线体验",
    appearance: "外观",
    language: "语言",
    system: "跟随系统",
    light: "浅色",
    dark: "深色",
  },
  "zh-Hant": {
    features: "功能",
    log: "更新日誌",
    online: "線上體驗",
    appearance: "外觀",
    language: "語言",
    system: "跟隨系統",
    light: "淺色",
    dark: "深色",
  },
  ja: {
    features: "機能",
    log: "更新履歴",
    online: "オンライン体験",
    appearance: "外観",
    language: "言語",
    system: "システム",
    light: "ライト",
    dark: "ダーク",
  },
} satisfies Record<Locale, Record<string, string>>;

export function SiteHeader() {
  const { locale, t } = useI18n();
  const copy = labels[locale];
  const pathname = usePathname();
  const homeAnchor = pathname === "/" ? "#" : "/#";

  return (
    <header className="site-header">
      <div className="site-wrap site-header-layout">
        <Link href="/" className="site-brand-link site-quiet-control" aria-label="Inkpoint">
          <InkpointWordmark />
        </Link>

        <nav className="site-header-links" aria-label={t.header.navAria}>
          <a className="site-quiet-control" href={`${homeAnchor}features`}>
            {copy.features}
          </a>
          <Link
            className="site-quiet-control"
            href="/changelog"
            aria-current={pathname === "/changelog" ? "page" : undefined}
          >
            {copy.log}
          </Link>
          <a className="site-quiet-control" href={PLAYGROUND_PATH} target="_blank" rel="noreferrer">
            {copy.online}
          </a>
          <a className="site-quiet-control" href={`${homeAnchor}download`}>
            {t.header.download}
          </a>
        </nav>

        <div className="site-header-options">
          <ThemeSwitcher label={copy.appearance} options={copy} />
          <LanguageSwitcher label={copy.language} />
        </div>
      </div>
    </header>
  );
}
