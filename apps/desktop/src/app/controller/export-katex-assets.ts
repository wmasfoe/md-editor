export const KATEX_EXPORT_STYLE_ID = "inkpoint-export-katex";

const KATEX_MARKUP = /<span class="katex">\s*<span class="katex-(?:html|mathml)"/;
const CSS_URL = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/g;
const WOFF2_PATH = /\/KaTeX_[\w-]+\.woff2$/;
const FONT_SOURCE = /(@font-face\s*\{[^{}]*?\bsrc\s*:\s*)([^;}]+)/g;

/** Read the same Vite-resolved WOFF2 assets used by the editor. */
async function inlineExportFonts(
  css: string,
  origin: string,
  signal: AbortSignal,
): Promise<string> {
  const assetUrls = new Map<string, URL>();
  const appUrl = new URL(origin);
  // Each upstream font-face starts with WOFF2, then lists the legacy formats.
  // Keep the original declarations and layout CSS, replacing only each src list.
  const sourceRules = [...css.matchAll(FONT_SOURCE)];
  if (!sourceRules.length) throw new Error("Missing KaTeX export font rules");

  for (const [, , sources] of sourceRules) {
    const primary = [...sources.matchAll(CSS_URL)][0];
    const url = primary?.[1] ?? primary?.[2] ?? primary?.[3];
    if (!url) throw new Error("Missing KaTeX WOFF2 source");

    const asset = new URL(url, appUrl);
    if (
      asset.protocol !== appUrl.protocol ||
      asset.host !== appUrl.host ||
      !WOFF2_PATH.test(asset.pathname)
    ) {
      throw new Error("Invalid local KaTeX WOFF2 source");
    }
    assetUrls.set(sources, asset);
  }

  const dataUrls = new Map(
    await Promise.all(
      [...assetUrls].map(async ([sources, asset]) => {
        const dataUrl = await readWoff2AsDataUrl(asset, signal);
        return [sources, dataUrl] as const;
      }),
    ),
  );
  return css.replace(
    FONT_SOURCE,
    (_rule, prefix: string, sources: string) =>
      `${prefix}url("${dataUrls.get(sources)}") format("woff2")`,
  );
}

async function readWoff2AsDataUrl(asset: URL, signal: AbortSignal): Promise<string> {
  const result = await fetch(asset, { redirect: "error", signal });
  if (!result.ok) throw new Error(`Could not read KaTeX font ${asset.pathname}: ${result.status}`);
  const bytes = new Uint8Array(await result.arrayBuffer());
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== "wOF2") {
    throw new Error(`Invalid KaTeX WOFF2 data for ${asset.pathname}`);
  }
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return `data:font/woff2;base64,${btoa(binary)}`;
}

export async function embedKaTeXExportAssets(html: string): Promise<string> {
  if (!KATEX_MARKUP.test(html)) return html;

  const [{ default: css }, { default: license }] = await Promise.all([
    import("katex/dist/katex.min.css?inline"),
    import("katex/LICENSE?raw"),
  ]);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const embeddedCss = await inlineExportFonts(css, window.location.href, controller.signal);
    // The official stylesheet and notice come from the installed dependency,
    // with no font URL derived from the document being exported.
    return html.replace(
      "</head>",
      () =>
        `<style id="${KATEX_EXPORT_STYLE_ID}">/* ${license.trim()} */\n${embeddedCss}</style>\n</head>`,
    );
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
