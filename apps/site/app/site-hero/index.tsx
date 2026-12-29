import { ArrowDownIcon, ArrowPathIcon, ArrowUpRightIcon } from "@heroicons/react/24/outline";
import { RELEASES_PORTAL_URL } from "../../lib/site-links";
import { InkpointWordmark } from "../../components/inkpoint-wordmark";
import { heroCopy } from "./copy";
import { DesktopVersion } from "./DesktopVersion";
import { EditorPreview } from "./EditorPreview";
import previewHtml from "./preview-html.json";
import styles from "./site-hero.module.css";

export default function SiteHero({ locale }: { locale: string }) {
  const language = locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  const copy = heroCopy[language];

  return (
    <section
      id="hero"
      className={styles.hero}
      lang={language}
      aria-labelledby="site-hero-title"
      data-draw-scene="hero"
    >
      <div className={styles.intro}>
        <div
          className={styles.signature}
          data-hero-draw="wordmark"
          data-draw-wordmark=""
          data-hero-content=""
        >
          <InkpointWordmark className={styles.wordmark} />
          <span className={styles.seal} aria-hidden="true">
            墨點
          </span>
        </div>
        <h1
          className={styles.title}
          id="site-hero-title"
          data-hero-draw="headline"
          data-hero-content=""
        >
          <span>{copy.lead}</span>
          {language === "en" ? " " : null}
          <span>{copy.finish}</span>
        </h1>
        <p className={styles.description} data-hero-content="">
          {copy.description}
        </p>
        <div className={styles.actions}>
          <a className={styles.download} href="#download" data-hero-draw="button">
            {copy.download}
            <ArrowDownIcon aria-hidden="true" />
          </a>
          <a className={styles.platforms} href={RELEASES_PORTAL_URL}>
            {copy.platforms}
            <ArrowUpRightIcon aria-hidden="true" />
          </a>
        </div>
        <div className={styles.meta}>
          <DesktopVersion label={copy.desktop} />
          <button type="button" className={styles.replay} data-draw-replay="" hidden>
            <ArrowPathIcon aria-hidden="true" />
            {copy.replay}
          </button>
        </div>
      </div>
      <EditorPreview copy={copy} html={previewHtml[language]} />
    </section>
  );
}
