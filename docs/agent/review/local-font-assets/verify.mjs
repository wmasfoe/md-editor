import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";

const repo = new URL("../../../../", import.meta.url);
const requireDesktop = createRequire(new URL("apps/desktop/package.json", repo));
const { chromium } = requireDesktop("@playwright/test");
const [buildDirectory, version] = process.argv.slice(2);
assert(buildDirectory && ["baseline", "optimized"].includes(version));
const markdown = await readFile(new URL("demo-00.md", import.meta.url), "utf8");
const noMath = await readFile(new URL("demo-no-math.md", import.meta.url), "utf8");
const origin = "http://127.0.0.1:49190";
const existingThemeStyles = new Set([
  "https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.1.0/style.css",
  "https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.1.0/style.css",
]);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE });
const report = {};

async function assets(root) {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((f) =>
    f.isFile(),
  );
  const counts = {};
  for (const file of files) {
    const content = await readFile(join(file.parentPath, file.name));
    const group = file.name.startsWith("KaTeX_")
      ? extname(file.name)
      : extname(file.name) || "(none)";
    const size = (counts[group] ??= { files: 0, raw: 0, gzip: 0 });
    size.files += 1;
    size.raw += content.length;
    size.gzip += gzipSync(content).length;
  }
  return counts;
}

async function openApp(
  app,
  root,
  input,
  { sourceMode = false, colorScheme = "light", skipWoff2 = false } = {},
) {
  // Each context starts with an empty cache and has the network disabled.
  // Only files from the specified local production dist can be fulfilled.
  const context = await browser.newContext({
    locale: "zh-CN",
    colorScheme,
    viewport: { width: 1440, height: 1000 },
    offline: true,
    serviceWorkers: "block",
  });
  const observed = {
    missing: [],
    failed: [],
    localFonts: new Set(),
    external: new Set(),
    forcedFallbacks: [],
  };
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      observed.external.add(url.hostname);
      await route.abort();
      return;
    }
    const path = url.pathname.replace(app === "web" ? /^\/playground\// : /^\//, "");
    if (skipWoff2 && /\/KaTeX_[\w-]+\.woff2$/.test(path)) {
      observed.forcedFallbacks.push(path);
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    const file = join(root, path || "index.html");
    try {
      await route.fulfill({
        path: file,
        contentType: mime[extname(file)] ?? "application/octet-stream",
      });
      if (mime[extname(file)]?.startsWith("font/")) observed.localFonts.add(path);
    } catch {
      observed.missing.push(path);
      await route.fulfill({ status: 404, body: "" });
    }
  });
  const page = await context.newPage();
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && !observed.forcedFallbacks.includes(url.pathname.slice(1))) {
      observed.failed.push(url.href);
    }
  });
  await page.addInitScript(
    ({ app: hostName, input: markdownText }) => {
      if (hostName === "web") {
        localStorage.setItem("md-editor:web:draft", markdownText);
        localStorage.setItem("md-editor:web:settings", JSON.stringify({ language: "zh" }));
      }
      if (hostName === "desktop" && window === window.top) {
        // The production bundle requires a Tauri host. Keep that bundle intact
        // and stub only the native boundary in the browser smoke test.
        let callback = 0;
        window.isTauri = true;
        window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          transformCallback: () => ++callback,
          unregisterCallback() {},
          async invoke(command, args) {
            switch (command) {
              case "attach_save_runtime":
                return { status: "attached", epoch: 1, id: 1, sequenceSeed: 0 };
              case "plugin:event|listen":
                return ++callback;
              case "editor_window_ready":
                return { label: "main", generation: 1 };
              case "load_external_plugins":
              case "load_recent_files":
              case "list_draft_files":
                return [];
              case "plugin:dialog|save":
                return `/qa/${args.options.defaultPath}`;
              case "write_exported_files":
                [window.qaExportHtml] = Object.values(args.files);
                return null;
              case "export_html_to_pdf":
                window.qaNativePrint = args.html;
                throw new Error("Exercise the non-macOS browser print fallback");
              default:
                return null;
            }
          },
        };
      }
      if (hostName === "utools") {
        window.inkpointNodeBridge = {
          closeDocument() {},
          subscribeLifecycle(enter) {
            window.seedUTools = () => enter({ code: "edit", text: markdownText });
            return () => {};
          },
        };
        window.utools = {};
      }
      window.print = function () {
        const html = `<!doctype html>\n${document.documentElement.outerHTML}`;
        const fonts = [...document.fonts].map(({ family, status }) => ({ family, status }));
        window.parent.qaPrint = { html, fonts };
      };
    },
    { app, input },
  );
  try {
    await page.goto(app === "web" ? `${origin}/playground/` : origin);
    if (app === "desktop") {
      await page.getByRole("button", { name: /新建文档|New document/i }).click({ timeout: 12_000 });
      if (sourceMode) {
        await page
          .getByRole("button", { name: /^(切换到源码|Switch to Source)$/i })
          .click({ timeout: 8_000 });
        await page
          .getByRole("button", { name: /切换到所见即所得|Switch to WYSIWYG/i })
          .waitFor({ timeout: 8_000 });
      }
      await page.locator(".cm-content").focus();
      await page.keyboard.insertText(input);
    }
    if (app === "utools") {
      await page.waitForFunction(() => !!window.seedUTools, undefined, { timeout: 12_000 });
      await page.evaluate(() => window.seedUTools());
    }
    return { context, page, observed };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function fontMetrics(page, content) {
  const client = await page.context().newCDPSession(page);
  try {
    await Promise.all([client.send("DOM.enable"), client.send("CSS.enable")]);
    const { root } = await client.send("DOM.getDocument");
    const result = {};
    for (const [name, selector] of [
      ["ams", `${content} .katex :is(.mathbb,.amsrm)`],
      ["fraktur", `${content} .katex .mathfrak`],
      ["radical", `${content} .katex .sqrt`],
      ["chinese", `${content} :is(h1,.cm-line)`],
    ]) {
      const { nodeId } = await client.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      if (!nodeId) continue;
      const { fonts } = await client.send("CSS.getPlatformFontsForNode", { nodeId });
      result[name] = fonts.map(({ familyName, isCustomFont, glyphCount }) => ({
        familyName,
        isCustomFont,
        glyphCount,
      }));
    }
    return result;
  } finally {
    await client.detach();
  }
}

function requestMetrics(observed) {
  return {
    missing: observed.missing,
    failed: observed.failed,
    localFonts: [...observed.localFonts].toSorted(),
    blockedExternal: [...observed.external].toSorted(),
    forcedFallbacks: observed.forcedFallbacks,
  };
}

async function checkEditor(app, root, options) {
  const { context, page, observed } = await openApp(app, root, markdown, options);
  try {
    await page.locator(".cm-content .katex .mathfrak").first().waitFor({ timeout: 30_000 });
    await page
      .locator(".cm-content .cm-md-mermaid-container svg")
      .nth(1)
      .waitFor({ timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready.then(() => null));
    const fonts = await fontMetrics(page, ".cm-content");
    assert(fonts.fraktur.some((font) => font.familyName.startsWith("KaTeX") && font.isCustomFont));
    assert.equal(await page.locator(".cm-content .katex-error").count(), 0);
    assert.equal(await page.locator(".cm-content .cm-md-mermaid-error").count(), 0);
    assert.equal(observed.missing.length, 0);
    assert.equal(observed.failed.length, 0);
    const theme = await page.evaluate(() => ({
      paper: getComputedStyle(document.documentElement).getPropertyValue("--theme-bg"),
      bodyOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }));
    assert(!theme.bodyOverflow);
    if (options?.skipWoff2) {
      assert(observed.forcedFallbacks.length > 0);
      assert([...observed.localFonts].every((file) => file.endsWith(".woff")));
    }
    return { fonts, theme, requests: requestMetrics(observed) };
  } finally {
    await context.close();
  }
}

async function inspectExport(html, { print = false, path } = {}) {
  const isolated = await browser.newContext({ offline: true, serviceWorkers: "block" });
  const dir = await mkdtemp(join(tmpdir(), "inkpoint-katex-export-"));
  const file = join(dir, "standalone.html");
  const fileUrl = pathToFileURL(file).href;
  const unexpected = [];
  try {
    await writeFile(file, html);
    await isolated.route("**/*", async (route) => {
      if (route.request().url() === fileUrl) {
        await route.continue();
        return;
      }
      unexpected.push(route.request().url());
      await route.abort();
    });
    const page = await isolated.newPage();
    await page.goto(fileUrl);
    await page.evaluate(() => document.fonts.ready.then(() => null));
    const fonts = await fontMetrics(page, "#content");
    const metrics = await page.evaluate(() => ({
      formula: [...document.querySelectorAll(".katex-display")].slice(0, 2).map((element) => ({
        width: element.querySelector(".katex-html")?.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
      })),
      loaded: [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => face.family),
      charts: document.querySelectorAll(".cm-md-mermaid-container svg").length,
      errors: document.querySelectorAll(".katex-error").length,
      chinese: document.body.textContent.includes("中文离线验收"),
    }));
    assert.deepEqual(
      unexpected.filter((url) => !existingThemeStyles.has(url)),
      [],
    );
    const pdf = print ? await page.pdf({ path, preferCSSPageSize: true }) : undefined;
    return {
      bytes: Buffer.byteLength(html),
      gzip: gzipSync(html).length,
      pdfBytes: pdf?.length,
      embeddedWoff2: [...html.matchAll(/data:font\/woff2;base64,/g)].length,
      fonts,
      ...metrics,
      blockedExistingThemeStyles: unexpected,
    };
  } finally {
    await isolated.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function exportKind(root, input, format) {
  const { context, page, observed } = await openApp("desktop", root, input, { sourceMode: true });
  try {
    assert.equal(await page.locator(".cm-content .katex, .cm-content svg").count(), 0);
    assert.equal(observed.localFonts.size, 0);
    await page.getByRole("button", { name: /^(更多操作|More actions)$/i }).click();
    const item = page.getByRole("menuitem", {
      name: new RegExp(`导出为 ${format}|Export as ${format}`, "i"),
    });
    let html;
    let printFonts;
    await item.click();
    if (format === "HTML") {
      await page.waitForFunction(() => !!window.qaExportHtml, undefined, { timeout: 25_000 });
      html = await page.evaluate(() => window.qaExportHtml);
    } else {
      await page.waitForFunction(() => !!window.qaPrint, undefined, { timeout: 25_000 });
      ({ html, fonts: printFonts } = await page.evaluate(() => window.qaPrint));
      const nativeHtml = await page.evaluate(() => window.qaNativePrint);
      assert.equal(
        (nativeHtml.match(/data:font\/woff2;base64,/g) ?? []).length,
        (html.match(/data:font\/woff2;base64,/g) ?? []).length,
      );
    }
    assert.equal(observed.missing.length, 0);
    assert.equal(observed.failed.length, 0);
    return { html, printFonts, requests: requestMetrics(observed) };
  } finally {
    await context.close();
  }
}

try {
  for (const app of ["desktop", "web", "utools"]) {
    console.error(`Checking ${version} ${app} editor`);
    const root = resolve(buildDirectory, app);
    const distribution = await assets(root);
    const editor = await checkEditor(app, root);
    assert.equal(distribution[".ttf"]?.files ?? 0, version === "baseline" ? 20 : 0);
    assert.equal(distribution[".woff2"]?.files, version === "baseline" ? 19 : 20);
    assert.equal(distribution[".woff"]?.files, 20);
    report[app] = { distribution, editor };
  }
  const desktop = resolve(buildDirectory, "desktop");
  if (version === "optimized") {
    report.desktopDarkWoffFallback = await checkEditor("desktop", desktop, {
      colorScheme: "dark",
      skipWoff2: true,
    });
  }
  console.error(`Checking ${version} standalone HTML and PDF`);
  const { html, requests } = await exportKind(desktop, markdown, "HTML");
  const math = await inspectExport(html);
  if (process.env.CAPTURE_HTML) await writeFile(process.env.CAPTURE_HTML, html);
  const plain = await exportKind(desktop, noMath, "HTML");
  const pdf = await exportKind(desktop, markdown, "PDF");
  const pdfReport = await inspectExport(pdf.html, { print: true, path: process.env.CAPTURE_PDF });
  const plainPdf = await exportKind(desktop, noMath, "PDF");
  const plainPdfReport = await inspectExport(plainPdf.html, { print: true });
  assert.equal(plainPdfReport.embeddedWoff2, 0);
  assert.equal(plainPdf.requests.localFonts.length, 0);
  assert.equal(math.embeddedWoff2, version === "baseline" ? 0 : 20);
  assert.equal(math.charts, 2);
  assert(math.chinese);
  assert.equal(math.errors, 0);
  assert.equal(plain.requests.localFonts.length, 0);
  assert(!plain.html.includes("inkpoint-export-katex"));
  if (version === "optimized") {
    assert(
      math.fonts.fraktur.some((font) => font.isCustomFont && font.familyName.startsWith("KaTeX")),
    );
    assert.equal(pdf.printFonts.filter((face) => face.status === "loaded").length, 20);
    assert.equal(pdfReport.embeddedWoff2, 20);
  }
  report.exports = {
    html: { ...math, requests },
    plain: {
      bytes: Buffer.byteLength(plain.html),
      gzip: gzipSync(plain.html).length,
      pdfBytes: plainPdfReport.pdfBytes,
    },
    pdf: { ...pdfReport, printFonts: pdf.printFonts, requests: pdf.requests },
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
