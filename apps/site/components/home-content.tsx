"use client";

import type { ReactNode } from "react";
import SiteFeatures from "../app/site-features";
import SiteHero from "../app/site-hero";
import { useI18n } from "../lib/i18n/context";

interface HomeContentProps {
  download: ReactNode;
}

export function HomeContent({ download }: HomeContentProps) {
  const { locale } = useI18n();

  return (
    <main>
      <SiteHero locale={locale} />
      <SiteFeatures locale={locale} />

      {download}
    </main>
  );
}
