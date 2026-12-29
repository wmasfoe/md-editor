"use client";

import { useRef, type ReactNode } from "react";
import { SiteDrawing } from "../app/site-draw/SiteDrawing";
import SiteFeatures from "../app/site-features";
import SiteHero from "../app/site-hero";
import { useI18n } from "../lib/i18n/context";

interface HomeContentProps {
  download: ReactNode;
}

export function HomeContent({ download }: HomeContentProps) {
  const { locale } = useI18n();
  const main = useRef<HTMLElement>(null);

  return (
    <>
      <main ref={main}>
        <SiteHero locale={locale} />
        <SiteFeatures locale={locale} />
        {download}
      </main>
      <SiteDrawing root={main} />
    </>
  );
}
