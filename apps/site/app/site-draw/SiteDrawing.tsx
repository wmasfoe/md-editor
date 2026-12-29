"use client";

import { builtInThemeCss } from "@md-editor/app-ui";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { mountDrawing } from "./engine";
import styles from "./draw-overlay.module.css";

const palette = [
  builtInThemeCss("paper-light").replaceAll(
    ":root",
    'html:not([data-theme="dark"]) [data-site-draw-layer]',
  ),
  builtInThemeCss("charcoal-dark").replaceAll(
    ":root",
    'html[data-theme="dark"] [data-site-draw-layer]',
  ),
].join("\n");

export function SiteDrawing({ root }: { root: RefObject<HTMLElement | null> }) {
  const layer = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    if (root.current && layer.current) return mountDrawing(root.current, layer.current);
  }, [root]);
  return (
    <>
      <style>{palette}</style>
      <svg
        ref={layer}
        className={styles.layer}
        data-site-draw-layer=""
        aria-hidden="true"
        focusable="false"
      />
    </>
  );
}
