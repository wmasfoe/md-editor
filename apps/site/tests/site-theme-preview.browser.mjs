import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium, expect, webkit } from "@playwright/test";

const url = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const evidence = process.env.SITE_THEME_EVIDENCE;
const engine = process.env.SITE_THEME_BROWSER === "webkit" ? webkit : chromium;
const ids = ["paper-light", "charcoal-dark", "kami-light", "night-dark"];
const layouts = [
  { width: 1280, height: 720, columns: 4 },
  { width: 760, height: 520, columns: 4 },
  { width: 390, height: 844, columns: 2, touch: true },
  { width: 320, height: 740, columns: 2, touch: true },
];
const locales = {
  "en-US": {
    names: ["Paper", "Charcoal", "Kami (Paper)", "Night"],
    title: "Morning on the Desk",
    filename: "morning-notes.md",
    appearance: "Appearance",
    light: "Light",
    dark: "Dark",
  },
  "zh-CN": {
    names: ["宣纸", "炭焙", "Kami (纸)", "Night"],
    title: "桌上的清晨",
    filename: "清晨笔记.md",
    appearance: "外观",
    light: "浅色",
    dark: "深色",
  },
};

let browser;
before(async () => {
  browser = await engine.launch();
});
after(async () => {
  await browser?.close();
});

async function checkContrast(section) {
  const samples = await section.evaluate((root) => {
    // Canvas resolves computed light-dark()/color-mix() colors and composites
    // transparent ink and paper layers before WCAG luminance is measured.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    const backdrop = root.closest(".site-features");
    const canvasColor = getComputedStyle(backdrop).backgroundColor;
    const luminance = (layers) => {
      context.clearRect(0, 0, 1, 1);
      for (const color of layers) {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const rgb = context.getImageData(0, 0, 1, 1).data;
      return [0.2126, 0.7152, 0.0722].reduce((total, coefficient, index) => {
        const channel = rgb[index] / 255;
        return (
          total +
          coefficient * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    };
    const ratio = (fg, bg) => {
      const a = luminance([...bg, fg]);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const backgrounds = (node) => {
      const colors = [];
      for (let el = node; el !== backdrop; el = el.parentElement) {
        colors.unshift(getComputedStyle(el).backgroundColor);
      }
      return [canvasColor, ...colors];
    };
    const text = [
      ".sf-heading__title",
      ".sf-heading__lead",
      ".sf-theme-option__name",
      ".cm-content",
      ".cm-md-heading",
      ".cm-md-block-line--quote",
      ".cm-md-inline-code",
    ].flatMap((selector) =>
      Array.from(root.querySelectorAll(selector), (node) => [
        selector,
        ratio(getComputedStyle(node).color, backgrounds(node)),
        4.5,
      ]),
    );
    const swatches = Array.from(root.querySelectorAll(".sf-theme-swatch")).flatMap((node) => [
      [
        `${node.dataset.previewTheme} swatch accent`,
        ratio(getComputedStyle(node, "::before").backgroundColor, backgrounds(node)),
        3,
      ],
      [
        `${node.dataset.previewTheme} swatch ink`,
        ratio(getComputedStyle(node, "::after").backgroundColor, backgrounds(node)),
        3,
      ],
    ]);
    const indicators = Array.from(
      root.querySelectorAll(".sf-theme-option:has(:checked) .sf-theme-option__check"),
      (node) => [
        "selected theme indicator",
        ratio(getComputedStyle(node).color, backgrounds(node)),
        3,
      ],
    );
    const focused = root.querySelector(".sf-theme-option:has(:focus-visible)");
    if (focused) {
      indicators.push([
        "theme keyboard focus ring",
        ratio(getComputedStyle(focused).outlineColor, [canvasColor]),
        3,
      ]);
    }
    return [...text, ...swatches, ...indicators];
  });
  for (const [sample, ratio, threshold] of samples) {
    assert.ok(ratio >= threshold, `${sample} contrast ${ratio.toFixed(2)} is below ${threshold}`);
  }
  return Math.min(
    ...samples.filter(([, , threshold]) => threshold === 4.5).map(([, ratio]) => ratio),
  );
}

async function checkOverflow(sheet) {
  assert.ok(
    await sheet.evaluate((node) =>
      [document.documentElement, node, node.querySelector(".cm-scroller")].every(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    ),
    "page, sheet, and editor must fit horizontally",
  );
}

for (const [locale, copy] of Object.entries(locales)) {
  for (const scheme of ["light", "dark"]) {
    for (const { width, height, columns, touch } of layouts) {
      const name = `${engine.name()}-${locale}-${scheme}-${width}`;
      test(name, async () => {
        const viewport = { width, height };
        const record =
          evidence &&
          ((width === 1280 && locale === "en-US" && scheme === "light") ||
            (width === 390 && locale === "zh-CN" && scheme === "dark"));
        const context = await browser.newContext({
          viewport,
          locale,
          hasTouch: Boolean(touch),
          isMobile: Boolean(touch),
          colorScheme: scheme,
          reducedMotion: "reduce",
          recordVideo: record ? { dir: evidence, size: viewport } : undefined,
        });
        const page = await context.newPage();
        try {
          await page.goto(new URL("#themes", url).href, {
            waitUntil: "domcontentloaded",
            timeout: 60_000,
          });
          const section = page.locator("#themes");
          const sheet = section.locator(".sf-theme-sheet");
          const prose = sheet.locator(".cm-content");
          const scroller = sheet.locator(".cm-scroller");
          const html = page.locator("html");
          const radios = section.getByRole("radio");
          const [paper, charcoal, kami, night] = copy.names.map((label) =>
            section.getByRole("radio", { name: label, exact: true }),
          );
          const selected = scheme === "dark" ? charcoal : paper;
          const initial = scheme === "dark" ? ids[1] : ids[0];

          await expect(radios).toHaveCount(4);
          await expect(selected).toBeChecked();
          await expect(sheet).toHaveAttribute("data-preview-theme", initial);
          await expect(prose.locator(".cm-md-heading")).toHaveText(copy.title);
          await expect(prose.locator(".cm-md-inline-code")).toHaveText(copy.filename);
          await expect(sheet.locator(".cm-md-fold-toggle")).not.toBeVisible();
          await expect(scroller).toHaveCSS("overflow-y", "visible");
          await page.evaluate(() => document.fonts.ready);
          await section.locator(".sf-theme-options").scrollIntoViewIfNeeded();
          const placement = await radios.evaluateAll((nodes) =>
            nodes.map((node) => {
              const { x, y, width: inlineSize, height: blockSize } = node.getBoundingClientRect();
              return { x, y, inlineSize, blockSize };
            }),
          );
          assert.equal(new Set(placement.map(({ x }) => x)).size, columns);
          assert.equal(new Set(placement.map(({ y }) => y)).size, 4 / columns);
          for (const bounds of placement) {
            assert.ok(bounds.inlineSize >= 44 && bounds.blockSize >= 44);
            assert.ok(bounds.x >= 0 && bounds.x + bounds.inlineSize <= width);
          }
          await checkOverflow(sheet);
          assert.ok(await scroller.evaluate((node) => node.scrollHeight <= node.clientHeight + 1));
          const ratios = [await checkContrast(section)];
          if (evidence) await section.screenshot({ path: join(evidence, `${name}.png`) });
          if (record) await page.waitForTimeout(1100);

          if (touch) {
            await kami.tap();
          } else {
            await kami.hover();
            await expect(sheet).toHaveAttribute("data-preview-theme", ids[2]);
            await expect(selected).toBeChecked();
            ratios.push(await checkContrast(section));
            if (record) await page.waitForTimeout(900);
            await section.locator(".sf-heading__title").hover();
            await expect(sheet).toHaveAttribute("data-preview-theme", initial);
            if (record) await page.waitForTimeout(750);
            await selected.press(scheme === "dark" ? "ArrowRight" : "ArrowLeft");
            const keyboardChoice = scheme === "dark" ? kami : night;
            await expect(keyboardChoice).toBeFocused();
            await expect(keyboardChoice).toBeChecked();
            await expect(sheet).toHaveAttribute(
              "data-preview-theme",
              scheme === "dark" ? ids[2] : ids[3],
            );
            await expect(section.locator(".sf-theme-option:has(:focus-visible)")).toHaveCSS(
              "outline-width",
              "2px",
            );
            ratios.push(await checkContrast(section));
            await kami.click();
          }

          await expect(kami).toBeChecked();
          await expect(sheet).toHaveAttribute("data-preview-theme", ids[2]);
          ratios.push(await checkContrast(section));
          await expect(html).toHaveAttribute("data-theme", scheme);
          const storedTheme = await page.evaluate(() => localStorage.getItem("inkpoint_theme"));

          await prose.click();
          await page.keyboard.insertText("Draft");
          for (const _letter of "Draft") await page.keyboard.press("Shift+ArrowLeft");
          assert.equal(await page.evaluate(() => document.getSelection()?.toString()), "Draft");
          if (touch) await night.tap();
          else await night.click();
          await expect(night).toBeChecked();
          await expect(sheet).toHaveAttribute("data-preview-theme", ids[3]);
          await expect(prose).toContainText("Draft");
          assert.equal(await page.evaluate(() => document.getSelection()?.toString()), "Draft");
          await checkOverflow(sheet);
          ratios.push(await checkContrast(section));
          assert.equal(
            await page.evaluate(() => localStorage.getItem("inkpoint_theme")),
            storedTheme,
          );
          if (record) await page.waitForTimeout(1050);

          // Applying the same global scheme still clears a confirmed local palette.
          const appearance = page.getByRole("button", { name: copy.appearance });
          await appearance.click();
          await page.getByRole("menuitemradio", { name: copy[scheme], exact: true }).click();
          await expect(selected).toBeChecked();
          await expect(sheet).toHaveAttribute("data-preview-theme", initial);
          await expect(prose).toContainText("Draft");

          const opposite = scheme === "dark" ? "light" : "dark";
          await appearance.click();
          await page.getByRole("menuitemradio", { name: copy[opposite], exact: true }).click();
          await expect(html).toHaveAttribute("data-theme", opposite);
          await expect(sheet).toHaveAttribute(
            "data-preview-theme",
            scheme === "dark" ? ids[0] : ids[1],
          );
          await prose.focus();
          await page.keyboard.insertText("Kept");
          await expect(prose).toContainText("Kept");
          await expect(prose).not.toContainText("Draft");
          ratios.push(await checkContrast(section));
          await checkOverflow(sheet);
          if (record) {
            await section.locator(".sf-theme-options").scrollIntoViewIfNeeded();
            await page.waitForTimeout(1000);
          }
          console.log(`${name} minimum text contrast ${Math.min(...ratios).toFixed(2)}:1`);
        } finally {
          await context.close();
          if (record) await page.video()?.saveAs(join(evidence, `${name}.webm`));
        }
      });
    }
  }
}
