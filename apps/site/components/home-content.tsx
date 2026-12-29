"use client";

import type { ChangelogEntry } from "@md-editor/changelog";
import SiteHero from "../app/site-hero";
import { useI18n } from "../lib/i18n/context";
import type { SitePlatform } from "../lib/platform";
import { AiFeatureSection } from "./ai-feature-section";
import { DownloadPanel } from "./download-panel";
import { EditorFeatureSection } from "./editor-feature-section";
import { MdxFeatureSection } from "./mdx-feature-section";

interface HomeContentProps {
  latest?: ChangelogEntry;
  initialPlatform: SitePlatform;
}

export function HomeContent({ latest, initialPlatform }: HomeContentProps) {
  const { locale } = useI18n();
  const isChinese = locale.startsWith("zh");

  return (
    <main>
      <SiteHero locale={locale} />

      <EditorFeatureSection />
      <AiFeatureSection />
      <MdxFeatureSection />

      <section id="download" aria-labelledby="download-heading" className="site-download">
        <div className="site-wrap">
          <h2 id="download-heading">{isChinese ? "下载 Inkpoint" : "Download Inkpoint"}</h2>
          <p className="site-download-description">
            {isChinese
              ? "选择你的平台，也可以通过终端安装。"
              : "Choose your platform or install from the terminal."}
          </p>
          <DownloadPanel initialPlatform={initialPlatform} version={latest?.version} />
        </div>
      </section>
    </main>
  );
}
