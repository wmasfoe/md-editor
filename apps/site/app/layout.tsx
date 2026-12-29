import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import { headers } from "next/headers";
import { InkWashFilter } from "../components/ink-wash-filter";
import { SiteFooter } from "../components/site-footer";
import { SiteHeader } from "../components/site-header";
import { detectLocaleFromHeader } from "../lib/i18n";
import type { Locale } from "../lib/i18n/types";
import { I18nProvider } from "../lib/i18n/context";
import { DistributionProvider } from "../lib/distribution/context";
import { OFFICIAL_SITE_URL, resolveDistributionDomain } from "../lib/site-links";
import { SITE_THEME_BOOTSTRAP } from "../lib/site-theme";
import "./globals.css";

const HTML_LANG_MAP: Record<Locale, string> = {
  zh: "zh-CN",
  "zh-Hant": "zh-TW",
  ja: "ja",
  en: "en",
};

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
  adjustFontFallback: false,
  fallback: [],
});

const fraunces = Fraunces({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-fraunces",
  axes: ["SOFT", "WONK", "opsz"],
  adjustFontFallback: false,
  fallback: [],
});

export const metadata: Metadata = {
  metadataBase: new URL(OFFICIAL_SITE_URL),
  title: {
    default: "Inkpoint",
    template: "%s · Inkpoint",
  },
  description: "Inkpoint（墨点）是简洁的本地 Markdown 和 MDX 桌面编辑器。",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const headerList = await headers();
  const acceptLanguage = headerList.get("accept-language") ?? "";
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "";
  const initialDomain = resolveDistributionDomain(host);
  const initialLocale = detectLocaleFromHeader(acceptLanguage);
  return (
    // The head script resolves data-theme before React starts hydrating.
    <html
      lang={HTML_LANG_MAP[initialLocale] ?? "en"}
      className={`${inter.variable} ${fraunces.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: SITE_THEME_BOOTSTRAP }} />
      </head>
      <body className="flex min-h-dvh flex-col font-sans">
        <I18nProvider initialLocale={initialLocale}>
          <DistributionProvider initialDomain={initialDomain}>
            <InkWashFilter />
            <SiteHeader />
            <div className="flex-1">{children}</div>
            <SiteFooter />
          </DistributionProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
