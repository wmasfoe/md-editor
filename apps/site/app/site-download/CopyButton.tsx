"use client";

import { useEffect, useRef, useState } from "react";
import type { SiteDownloadCopy } from "./copy";
import styles from "./site-download.module.css";

type CopyState = "idle" | "copied" | "failed";

async function writeClipboard(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 权限受限或非安全上下文时回退到 execCommand。
  }

  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

interface CopyButtonProps {
  readonly value: string;
  readonly label: string;
  readonly copy: SiteDownloadCopy;
}

export function CopyButton({ value, label, copy }: CopyButtonProps) {
  const [state, setState] = useState<CopyState>("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setState("idle");
  }, [value]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  async function handleCopy() {
    const ok = await writeClipboard(value);
    setState(ok ? "copied" : "failed");
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setState("idle");
      timerRef.current = null;
    }, 1800);
  }

  const visible =
    state === "copied" ? copy.copied : state === "failed" ? copy.copyFailed : copy.copy;
  const announcement =
    state === "copied" ? copy.copiedAnnounce : state === "failed" ? copy.copyFailedAnnounce : "";

  return (
    <>
      <button
        type="button"
        className={styles.copyButton}
        onClick={() => void handleCopy()}
        aria-label={copy.copyCommandAria.replace("{title}", label)}
      >
        {visible}
      </button>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
