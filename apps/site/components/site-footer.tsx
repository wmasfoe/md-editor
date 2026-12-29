"use client";

import Link from "next/link";
import { useDistribution } from "../lib/distribution/context";
import { useI18n } from "../lib/i18n/context";
import { APP_DISPLAY_NAME, GITHUB_REPO_URL, PLAYGROUND_PATH } from "../lib/site-links";

export function SiteFooter() {
  const { t } = useI18n();
  const { releasesPortalUrl } = useDistribution();

  return (
    <footer className="site-footer">
      <div className="site-wrap site-footer-layout">
        <p>
          © {new Date().getFullYear()} {APP_DISPLAY_NAME}
        </p>
        <div className="site-footer-links">
          <Link href="/changelog" className="site-quiet-control">
            {t.footer.changelog}
          </Link>
          <a href={PLAYGROUND_PATH} target="_blank" rel="noreferrer" className="site-quiet-control">
            {t.footer.playground}
          </a>
          <a
            href={releasesPortalUrl}
            target="_blank"
            rel="noreferrer"
            className="site-quiet-control"
          >
            {t.footer.releases}
          </a>
          <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" className="site-quiet-control">
            {t.footer.github}
          </a>
        </div>
      </div>
    </footer>
  );
}
