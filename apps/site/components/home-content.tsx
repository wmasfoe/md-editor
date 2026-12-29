"use client";

import type { ChangelogEntry } from "@md-editor/changelog";
import { useI18n } from "../lib/i18n/context";
import type { SitePlatform } from "../lib/platform";
import { AiFeatureSection } from "./ai-feature-section";
import { DownloadPanel } from "./download-panel";
import { EditorFeatureSection } from "./editor-feature-section";
import { EditorPreviewStage } from "./editor-preview-stage";
import { HeroCta } from "./hero-cta";
import { InkpointWordmark } from "./inkpoint-wordmark";
import { MdxFeatureSection } from "./mdx-feature-section";

interface HomeContentProps {
  latest?: ChangelogEntry;
  initialPlatform: SitePlatform;
}

export function HomeContent({ latest, initialPlatform }: HomeContentProps) {
  const { locale } = useI18n();
  const isChinese = locale.startsWith("zh");
  const headline = isChinese
    ? "本地 Markdown 与 MDX 编辑器"
    : "A local editor for Markdown and MDX";
  const description = isChinese
    ? "边写边看排版，文档始终保存在自己的设备上。"
    : "See formatting as you write. Your files stay on your device.";

  return (
    <main>
      <section id="hero" className="site-wrap site-home-hero">
        <h1 className="site-hero-heading">
          <InkpointWordmark size="hero" />
          <span>{headline}</span>
        </h1>
        <p className="site-hero-description">{description}</p>
        <HeroCta />

        <EditorPreviewStage />
      </section>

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
