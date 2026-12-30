"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { SiteFeaturesCopy } from "./copy";

const SiteFeaturesCopyContext = createContext<SiteFeaturesCopy | null>(null);

/** Shares the current locale copy with module-level lazy loading fallbacks. */
export function SiteFeaturesCopyProvider({
  copy,
  children,
}: {
  readonly copy: SiteFeaturesCopy;
  readonly children: ReactNode;
}) {
  return (
    <SiteFeaturesCopyContext.Provider value={copy}>{children}</SiteFeaturesCopyContext.Provider>
  );
}

export function useSiteFeaturesCopy(): SiteFeaturesCopy {
  const copy = useContext(SiteFeaturesCopyContext);
  if (!copy) throw new Error("useSiteFeaturesCopy must be used inside SiteFeaturesCopyProvider");
  return copy;
}
