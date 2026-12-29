import { getChangelogEntries } from "../../lib/changelog";
import { SiteDownloadPanel } from "./SiteDownloadPanel";

/**
 * 官网下载专区入口。
 * 真实版本来自现有桌面端 CHANGELOG；平台与架构识别交给客户端面板完成。
 */
export default function SiteDownload({ locale }: { locale: string }) {
  const [latest] = getChangelogEntries();
  return <SiteDownloadPanel locale={locale} latestVersion={latest?.version} />;
}
