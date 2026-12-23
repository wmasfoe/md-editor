import { expect, test, type Page } from "@playwright/test";
import { exportDocumentHtml } from "@md-editor/compiler";
import { readFile } from "node:fs/promises";
import { loadDoc, openFullApp } from "./editor-e2e-helpers";

/**
 * Mermaid 导出可读性的真实浏览器回归（Chromium）：
 * - 导出页 SVG 保持 Mermaid 自然尺寸；窄容器按 viewBox 等比收缩；
 * - 无 inline max-width 的第三方 SVG 保持自身固有尺寸而不是被拉满容器；
 * - foreignObject 中的中文与 <code>/<pre> 标签不被导出页正文/打印样式撑宽而裁切；
 * - 深色连线标签实际渲染颜色对比度 ≥ 4.5:1；
 * - 打印样式仅对深色导出强制绘制主题纸色，浅色保留浏览器“背景图形”开关行为。
 */

const MERMAID_DOC = [
  "# Mermaid 导出验收",
  "",
  "```mermaid",
  "flowchart LR",
  '  A["审核 <code>code</code> 节点"] -->|"提交申请"| B["中文节点：需求"]',
  "```",
  "",
  "```mermaid",
  "sequenceDiagram",
  "  participant 用户",
  "  participant 服务端",
  "  用户->>服务端: 点击导出",
  "```",
  "",
].join("\n");

type Rgb = readonly [number, number, number];

function parseRgb(value: string): Rgb {
  const match = value.match(/rgba?\(([^)]+)\)/u);
  if (!match) throw new Error(`Unexpected color: ${value}`);
  const [r, g, b] = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return [r, g, b];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const channels = [r, g, b]
    .map((value) => value / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const lighter = Math.max(relativeLuminance(fg), relativeLuminance(bg));
  const darker = Math.min(relativeLuminance(fg), relativeLuminance(bg));
  return (lighter + 0.05) / (darker + 0.05);
}

async function exportHtmlFromMenu(page: Page): Promise<string> {
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  const item = page.getByRole("menuitem", { name: "导出为 HTML", exact: true });
  await expect(item).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), item.click()]);
  const path = await download.path();
  if (!path) throw new Error("HTML export produced no download path");
  return readFile(path, "utf8");
}

test("Mermaid 导出保留自然尺寸、窄容器等比缩放且 code 标签不溢出", async ({ page, context }) => {
  test.setTimeout(90_000);
  await openFullApp(page);
  await loadDoc(page, MERMAID_DOC);
  await expect(page.locator(".cm-md-mermaid-container svg")).toHaveCount(2, { timeout: 30_000 });
  await page.waitForTimeout(600);

  const html = await exportHtmlFromMenu(page);
  expect(html).toContain('<html lang="en" data-export-color-scheme="light">');
  expect(html).not.toContain("@page { background:");

  const exportPage = await context.newPage();
  await exportPage.setViewportSize({ width: 1280, height: 900 });
  await exportPage.setContent(html, { waitUntil: "domcontentloaded" });
  await expect(exportPage.locator(".cm-md-mermaid-container svg")).toHaveCount(2, {
    timeout: 30_000,
  });
  await exportPage.waitForTimeout(500);

  const screenMetrics = await exportPage.evaluate(() => {
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate 只序列化回调自身源码
    const measureTextOverflow = (fo: SVGGElement | Element): number => {
      const rect = fo.getBoundingClientRect();
      const target = fo.querySelector("div, p, span") ?? fo;
      const range = document.createRange();
      range.selectNodeContents(target);
      const textRect = range.getBoundingClientRect();
      return Math.max(textRect.left - rect.left, textRect.right - rect.right);
    };
    return [...document.querySelectorAll(".cm-md-mermaid-container")].map((container) => {
      const svg = container.querySelector("svg");
      if (!(svg instanceof SVGSVGElement)) throw new Error("Mermaid SVG missing");
      const svgRect = svg.getBoundingClientRect();
      const viewBox = svg.viewBox.baseVal;
      const foElements = [...container.querySelectorAll("foreignObject")];
      const codeFo = foElements.find((fo) => fo.querySelector("code"));
      const code = codeFo?.querySelector("code");
      const codeStyle = code ? getComputedStyle(code) : null;
      return {
        naturalMaxWidth: Number.parseFloat(svg.style.maxWidth),
        svgWidth: svgRect.width,
        svgHeight: svgRect.height,
        viewBoxWidth: viewBox.width,
        viewBoxHeight: viewBox.height,
        maxTextOverflow: Math.max(-Infinity, ...foElements.map((fo) => measureTextOverflow(fo))),
        codeFoWidth: codeFo?.getBoundingClientRect().width ?? 0,
        codeTextOverflow: codeFo ? measureTextOverflow(codeFo) : 0,
        codeStyle: codeStyle
          ? {
              fontFamily: codeStyle.fontFamily,
              fontSize: codeStyle.fontSize,
              padding: codeStyle.padding,
              borderWidths: [
                codeStyle.borderTopWidth,
                codeStyle.borderRightWidth,
                codeStyle.borderBottomWidth,
                codeStyle.borderLeftWidth,
              ],
              backgroundColor: codeStyle.backgroundColor,
            }
          : null,
      };
    });
  });

  expect(screenMetrics).toHaveLength(2);
  for (const metric of screenMetrics) {
    expect(metric.naturalMaxWidth).toBeGreaterThan(300);
    expect(Math.abs(metric.svgWidth - metric.naturalMaxWidth)).toBeLessThan(1.5);
    expect(
      Math.abs(metric.svgHeight / metric.svgWidth - metric.viewBoxHeight / metric.viewBoxWidth),
    ).toBeLessThan(0.01);
    expect(metric.maxTextOverflow).toBeLessThanOrEqual(0.5);
  }
  const codeMetric = screenMetrics.find((metric) => metric.codeStyle !== null);
  expect(codeMetric).toBeDefined();
  expect(codeMetric!.codeFoWidth).toBeGreaterThan(100);
  expect(codeMetric!.codeTextOverflow).toBeLessThanOrEqual(0.5);
  expect(codeMetric!.codeStyle!.fontSize).toBe("16px");
  expect(codeMetric!.codeStyle!.padding).toBe("0px");
  expect(codeMetric!.codeStyle!.borderWidths).toEqual(["0px", "0px", "0px", "0px"]);
  expect(codeMetric!.codeStyle!.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(codeMetric!.codeStyle!.fontFamily.toLowerCase()).toContain("monospace");

  // 窄容器按 viewBox 等比缩小，不溢出、不回退 300px
  await exportPage.setViewportSize({ width: 500, height: 900 });
  await exportPage.waitForTimeout(200);
  const narrowMetrics = await exportPage.evaluate(() =>
    [...document.querySelectorAll(".cm-md-mermaid-container")].map((container) => {
      const svg = container.querySelector("svg")!;
      const rect = svg.getBoundingClientRect();
      const viewBox = svg.viewBox.baseVal;
      return {
        width: rect.width,
        height: rect.height,
        ratio: rect.height / rect.width,
        viewBoxRatio: viewBox.height / viewBox.width,
        containerWidth: container.getBoundingClientRect().width,
      };
    }),
  );
  for (let index = 0; index < narrowMetrics.length; index += 1) {
    const narrow = narrowMetrics[index];
    expect(narrow.width).toBeLessThan(screenMetrics[index].naturalMaxWidth);
    expect(narrow.width).toBeLessThanOrEqual(narrow.containerWidth);
    expect(Math.abs(narrow.ratio - narrow.viewBoxRatio)).toBeLessThan(0.01);
  }

  // 浅色打印保留浏览器“背景图形”开关行为：不强制 print-color-adjust: exact，code 字体不切到 mono 主题栈
  await exportPage.setViewportSize({ width: 1280, height: 900 });
  const screenCodeFont = codeMetric!.codeStyle!.fontFamily;
  await exportPage.emulateMedia({ media: "print" });
  const printMetrics = await exportPage.evaluate(() => {
    const code = document.querySelector("foreignObject code");
    const codeFo = code?.closest("foreignObject");
    const range = document.createRange();
    if (codeFo) range.selectNodeContents(codeFo);
    const foRect = codeFo?.getBoundingClientRect();
    const textRect = codeFo ? range.getBoundingClientRect() : null;
    const bodyStyle = getComputedStyle(document.body);
    return {
      bodyBackground: bodyStyle.backgroundColor,
      printColorAdjust: bodyStyle.printColorAdjust || bodyStyle.webkitPrintColorAdjust,
      codeFont: code ? getComputedStyle(code).fontFamily : null,
      codeFontSize: code ? getComputedStyle(code).fontSize : null,
      codeOverflow: foRect && textRect ? textRect.right - foRect.right : Infinity,
    };
  });
  expect(printMetrics.bodyBackground).toBe("rgb(250, 248, 244)");
  expect(printMetrics.printColorAdjust).not.toBe("exact");
  expect(printMetrics.codeFont).toBe(screenCodeFont);
  expect(printMetrics.codeFontSize).toBe("16px");
  expect(printMetrics.codeOverflow).toBeLessThanOrEqual(0.5);
  await exportPage.close();

  // 公开导出 API 的第三方 SVG 无 inline max-width：保持自身 180px 固有宽度，窄容器等比收缩
  const { standaloneHtml: noMaxWidthHtml } = await exportDocumentHtml(
    "# 无 max-width\n\n```mermaid\ngraph TD\nA-->B\n```",
    {
      renderMermaidSvg: async () => ({
        svg: '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="80" viewBox="0 0 180 80"><rect width="180" height="80" fill="#eef"/></svg>',
      }),
    },
  );
  const customPage = await context.newPage();
  await customPage.setViewportSize({ width: 1000, height: 700 });
  await customPage.setContent(noMaxWidthHtml, { waitUntil: "domcontentloaded" });
  const naturalBox = await customPage
    .locator(".cm-md-mermaid-svg svg")
    .evaluate((svg) => svg.getBoundingClientRect().toJSON());
  expect(naturalBox.width).toBeGreaterThan(179);
  expect(naturalBox.width).toBeLessThan(181);
  expect(naturalBox.height).toBeGreaterThan(79);
  expect(naturalBox.height).toBeLessThan(81);

  await customPage.setViewportSize({ width: 220, height: 700 });
  await customPage.waitForTimeout(100);
  const shrunkBox = await customPage
    .locator(".cm-md-mermaid-svg svg")
    .evaluate((svg) => svg.getBoundingClientRect().toJSON());
  expect(shrunkBox.width).toBeLessThan(naturalBox.width);
  expect(shrunkBox.width).toBeGreaterThan(0);
  expect(shrunkBox.height / shrunkBox.width).toBeCloseTo(80 / 180, 2);
  await customPage.close();
});

test("深色导出连线标签对比度 ≥ 4.5:1 且打印强制主题纸色", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode: "dark" } }));
  });
  await openFullApp(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", "dark");
  await loadDoc(page, MERMAID_DOC);
  await expect(page.locator(".cm-md-mermaid-container svg")).toHaveCount(2, { timeout: 30_000 });
  await page.waitForTimeout(600);

  const html = await exportHtmlFromMenu(page);
  expect(html).toContain('<html lang="en" data-export-color-scheme="dark">');
  expect(html).toContain("@media print { @page { background: var(--theme-bg, #191715); } }");

  const exportPage = await context.newPage();
  await exportPage.setViewportSize({ width: 1280, height: 900 });
  await exportPage.setContent(html, { waitUntil: "domcontentloaded" });
  await expect(exportPage.locator(".cm-md-mermaid-container svg")).toHaveCount(2, {
    timeout: 30_000,
  });
  await exportPage.waitForTimeout(500);

  const darkScreen = await exportPage.evaluate(() => {
    const edge = document.querySelector("g.edgeLabel p");
    const body = getComputedStyle(document.body);
    if (!edge) throw new Error("Dark edge label missing");
    const edgeStyle = getComputedStyle(edge);
    return {
      bodyBackground: body.backgroundColor,
      edgeColor: edgeStyle.color,
      edgeBackground: edgeStyle.backgroundColor,
    };
  });
  expect(darkScreen.bodyBackground).toBe("rgb(25, 23, 21)");
  expect(darkScreen.edgeBackground).toBe("rgb(74, 74, 74)");
  expect(darkScreen.edgeColor).toBe("rgb(204, 204, 204)");
  expect(
    contrastRatio(parseRgb(darkScreen.edgeColor), parseRgb(darkScreen.edgeBackground)),
  ).toBeGreaterThanOrEqual(4.5);

  await exportPage.emulateMedia({ media: "print" });
  const darkPrint = await exportPage.evaluate(() => {
    const edge = document.querySelector("g.edgeLabel p");
    const code = document.querySelector("foreignObject code");
    const bodyStyle = getComputedStyle(document.body);
    const htmlStyle = getComputedStyle(document.documentElement);
    const edgeStyle = edge ? getComputedStyle(edge) : null;
    return {
      htmlBackground: htmlStyle.backgroundColor,
      bodyBackground: bodyStyle.backgroundColor,
      printColorAdjust: bodyStyle.printColorAdjust || bodyStyle.webkitPrintColorAdjust,
      edgeBackground: edgeStyle?.backgroundColor ?? null,
      edgeColor: edgeStyle?.color ?? null,
      codeFontSize: code ? getComputedStyle(code).fontSize : null,
    };
  });
  expect(darkPrint.htmlBackground).toBe("rgb(25, 23, 21)");
  expect(darkPrint.bodyBackground).toBe("rgb(25, 23, 21)");
  expect(darkPrint.printColorAdjust).toBe("exact");
  expect(darkPrint.edgeBackground).toBe("rgb(74, 74, 74)");
  expect(darkPrint.edgeColor).toBe("rgb(204, 204, 204)");
  expect(darkPrint.codeFontSize).toBe("16px");
  await exportPage.close();
});
