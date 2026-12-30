/**
 * @file site-log.tsx
 * @module site/components/site-log
 * @description
 * 日志页专属模块的服务端入口，对外只接收 `{ locale: string }`。
 *
 * 模块自己读取桌面端/Web 的 CHANGELOG 与远端模型日志，再交给客户端视图渲染；
 * 这样站点 shell 只需挂载 `<SiteLog locale={locale} />`，无需关心数据来源与旧下载逻辑。
 */

import { getDesktopChangelogEntries, getWebChangelogEntries } from "../../lib/changelog";
import { getModelChangelog } from "../../lib/model-changelog-source";
import { isChineseLocale } from "./site-log-copy";
import {
  normalizeChangelogEntries,
  normalizeModelChangelog,
  type SiteLogSourcesData,
} from "./site-log-model";
import { SiteLogView } from "./site-log-view";

export interface SiteLogProps {
  locale: string;
}

interface RawSourceResult {
  status: "ok" | "error";
  entries: ReturnType<typeof getDesktopChangelogEntries>;
}

function readEntries(
  locale: "zh" | "en",
  loader: (locale: "zh" | "en") => ReturnType<typeof getDesktopChangelogEntries>,
): RawSourceResult {
  try {
    let entries = loader(locale);
    if (locale === "en" && entries.length === 0) {
      entries = loader("zh");
    }
    return { status: "ok", entries };
  } catch (error) {
    console.error("Failed to read site changelog", error);
    return { status: "error", entries: [] };
  }
}

/** 读取并规范化三个来源的数据；供服务端组件与测试复用。 */
export async function loadSiteLogSources(locale: string): Promise<SiteLogSourcesData> {
  const changelogLocale = isChineseLocale(locale) ? "zh" : "en";
  const desktopRaw = readEntries(changelogLocale, (lang) => getDesktopChangelogEntries(lang));
  const webRaw = readEntries(changelogLocale, (lang) => getWebChangelogEntries(lang));

  let modelPayload: unknown = null;
  try {
    modelPayload = await getModelChangelog();
  } catch (error) {
    console.error("Failed to read model changelog", error);
    modelPayload = null;
  }
  const modelIsRecord =
    modelPayload !== null && typeof modelPayload === "object" && !Array.isArray(modelPayload);

  return {
    desktop: {
      status: desktopRaw.status,
      entries:
        desktopRaw.status === "ok" ? normalizeChangelogEntries(desktopRaw.entries, "desktop") : [],
    },
    web: {
      status: webRaw.status,
      entries: webRaw.status === "ok" ? normalizeChangelogEntries(webRaw.entries, "web") : [],
    },
    model: {
      status: modelIsRecord ? "ok" : "error",
      entries: modelIsRecord ? normalizeModelChangelog(modelPayload) : [],
    },
  };
}

export async function SiteLog({ locale }: SiteLogProps) {
  const sources = await loadSiteLogSources(locale);
  return <SiteLogView locale={locale} sources={sources} />;
}
