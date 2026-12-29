import { HomeContent } from "../components/home-content";
import { getSiteRequestLocale } from "../lib/i18n/request";
import SiteDownload from "./site-download";

export default async function HomePage() {
  const locale = await getSiteRequestLocale();
  return <HomeContent download={<SiteDownload locale={locale} />} />;
}
