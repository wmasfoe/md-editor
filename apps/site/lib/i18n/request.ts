import { cookies, headers } from "next/headers";
import { cache } from "react";
import { resolveRequestLocale, STORAGE_KEY_LOCALE } from "./detect";

/** The shell, page data, and metadata use the same language for each request. */
export const getSiteRequestLocale = cache(async () => {
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);
  return resolveRequestLocale(
    cookieStore.get(STORAGE_KEY_LOCALE)?.value,
    headerList.get("accept-language"),
  );
});
