import type { Metadata } from "next";
import { SiteLog, getSiteLogCopy } from "../../components/site-log";
import { getSiteRequestLocale } from "../../lib/i18n/request";

// Keep the existing revalidation window for release data on this localized route.
export const revalidate = 300;

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getSiteRequestLocale();
  const copy = getSiteLogCopy(locale);
  const socialTitle = `${copy.title} · Inkpoint`;

  return {
    title: copy.title,
    description: copy.description,
    alternates: { canonical: "/changelog" },
    openGraph: {
      title: socialTitle,
      description: copy.description,
      url: "/changelog",
      siteName: "Inkpoint",
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: socialTitle,
      description: copy.description,
    },
  };
}

export default async function ChangelogPage() {
  const locale = await getSiteRequestLocale();
  return <SiteLog locale={locale} />;
}
