"use client";

import { useEffect, useState } from "react";
import { buildVersionApiUrl } from "../../lib/site-links";
import styles from "./site-hero.module.css";

const desktopVersion = /^\d+\.\d+\.\d+(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;

export function DesktopVersion({ label }: { label: string }) {
  const [version, setVersion] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();

    async function loadVersion() {
      try {
        const response = await fetch(buildVersionApiUrl(), { signal: controller.signal });
        if (!response.ok) return;
        const manifest = (await response.json()) as {
          app?: unknown;
          desktop?: { version?: unknown };
        } | null;
        const published = manifest?.desktop?.version;
        if (
          manifest?.app === "inkpoint" &&
          typeof published === "string" &&
          desktopVersion.test(published)
        ) {
          setVersion(published);
        }
      } catch {
        // The official download links remain available if the release manifest cannot load.
      }
    }

    void loadVersion();
    return () => controller.abort();
  }, []);

  return <div className={styles.version}>{version && `${label} ${version}`}</div>;
}
