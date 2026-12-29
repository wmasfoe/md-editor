"use client";

import { ArrowRightIcon } from "@heroicons/react/24/outline";
import { useI18n } from "../lib/i18n/context";

export function HeroCta() {
  const { locale, t } = useI18n();
  return (
    <div className="site-hero-actions">
      <a href="#download" className="site-primary-action site-quiet-control">
        {t.header.download}
      </a>
      <a href="#features" className="site-quiet-control">
        {locale.startsWith("zh") ? "查看功能" : "Explore features"}
        <ArrowRightIcon aria-hidden className="size-4" />
      </a>
    </div>
  );
}
