import { expect, test } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import type { Locator, Page } from "@playwright/test";

test.setTimeout(120_000);

async function openSyntheticApp(page: Page) {
  page.on("pageerror", (error) => console.error("Synthetic fixture page error:", error));
  await page.goto("/");
  expect(new URL(page.url()).port).toBe(process.env.INK_SEARCH_E2E_PORT);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

test("search without a workspace does not open a dialog and Escape restores the search button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  expect(new URL(page.url()).port).toBe(process.env.INK_SEARCH_E2E_PORT);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  const searchButton = page.getByRole("button", { name: "搜索文件", exact: true });
  await searchButton.click();
  await expect(page.getByText("尚未打开文件夹")).toBeVisible();
  await expect(page.getByRole("button", { name: "打开文件夹…", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchButton).toBeFocused();
  await expect(page.getByText("尚未打开文件夹")).toHaveCount(0);
});

async function textContrast(locator: Locator) {
  return locator.evaluate((element) => {
    // Let the browser resolve colors such as color(srgb ...) and composite the sidebar layers.
    const context = document.createElement("canvas").getContext("2d")!;
    const backgrounds: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      backgrounds.push(getComputedStyle(node).backgroundColor);
    }
    const readPixel = () => Array.from(context.getImageData(0, 0, 1, 1).data);
    for (const color of backgrounds.toReversed()) {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    }
    const background = readPixel();
    context.fillStyle = getComputedStyle(element).color;
    context.fillRect(0, 0, 1, 1);
    const foreground = readPixel();
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
    const luminance = (color: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const channel = color[index]! / 255;
        return (
          sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

async function expectSearchContrast(sidebar: Locator, input: Locator, scene: string) {
  const selected = sidebar.locator('button[data-search-path][aria-current="page"]');
  const match = sidebar.locator('button[aria-current="location"] mark').first();
  await expect(selected).toHaveCount(1);
  for (const state of ["resting", "focused"] as const) {
    if (state === "focused") {
      await input.press("ArrowDown");
      await selected.focus();
      await expect(selected).toBeFocused();
      await expect(selected).toHaveCSS("outline-width", "2px");
    }
    const contrast = await textContrast(selected);
    const matchContrast = await textContrast(match);
    console.log(
      `SEARCH_CONTRAST ${scene} ${state} ${contrast.toFixed(2)} / ${matchContrast.toFixed(2)}`,
    );
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    expect(matchContrast).toBeGreaterThanOrEqual(4.5);
  }
  await input.focus();
}

for (const [theme, builtinTheme] of [
  ["light", "paper-light"],
  ["dark", "charcoal-dark"],
  ["light", "github-light"],
  ["light", "gothic-light"],
  ["light", "kami-light"],
  ["dark", "kami-dark"],
  ["dark", "night-dark"],
] as const) {
  test(`synthetic search contrast in ${builtinTheme} at 1280×720 and 760×520`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(
      ({ mode, builtin }) => {
        localStorage.setItem(
          "md-editor-settings",
          JSON.stringify({ theme: { mode, [mode]: { source: "builtin", builtinTheme: builtin } } }),
        );
      },
      { mode: theme, builtin: builtinTheme },
    );
    await openSyntheticApp(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme-builtin", builtinTheme);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/needle.md": "中😀 needle\r\nneedle",
        "/fixtures/needle.png": "image",
        "/fixtures/other.md": "needle",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
      await window.__MD_EDITOR_E2E__!.openFixture("/fixtures/needle.md");
    });
    const resizer = page.getByRole("separator", { name: "调整侧栏宽度" });
    const bounds = await resizer.boundingBox();
    if (!bounds) throw new Error("Sidebar resizer unavailable");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(220, bounds.y + bounds.height / 2);
    await page.mouse.up();
    await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute(
      "data-sidebar-width",
      "220",
    );
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    const input = page.getByRole("searchbox", { name: "搜索工作区" });
    await expect(input).toBeFocused();
    await input.fill("needle");
    await expect(page.getByRole("button", { name: /正文.*2 个文件.*3 处/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /文件名 2/ })).toBeVisible();
    const sidebar = page.locator("[data-sidebar-surface]");
    await expectSearchContrast(sidebar, input, `1280x720 ${builtinTheme}`);
    await page.screenshot({
      path: testInfo.outputPath(`workspace-search-1280-${builtinTheme}.png`),
    });
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(sidebar).toHaveAttribute("aria-hidden", "true");
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    expect(await sidebar.evaluate((element) => element.getBoundingClientRect().width)).toBe(220);
    await expectSearchContrast(sidebar, input, `760x520 ${builtinTheme}`);
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-${builtinTheme}.png`) });
    await page.keyboard.press("ArrowDown");
    await expect(sidebar.locator("button[data-search-row]").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "搜索文件", exact: true })).toBeFocused();
    await expect(sidebar).toHaveAttribute("aria-hidden", "false");
  });
}

test("keyboard search keeps valid selections and preserves an existing query for invalid ones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const text = `${"😀".repeat(64)} x \nend`;
  await page.evaluate(async (markdown) => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({ "/fixtures/selected.md": markdown });
    await window.__MD_EDITOR_E2E__!.openFolder();
    await window.__MD_EDITOR_E2E__!.setMode("source");
  }, text);
  const setSelection = (anchor: number, head: number) =>
    page.evaluate(([from, to]) => window.__MD_EDITOR_E2E__!.setSelection(from, to), [anchor, head]);
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await setSelection(128, 0);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("😀".repeat(64));
  await input.fill("manual");
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(0, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(128, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(128, 132);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(131, 128);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue(" x ");
});

test("superseded delayed reads do not change the active query, counts, focus or scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(async () => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
      "/fixtures/aaa.md": "unrelated",
      "/fixtures/zeta.md": "old new new",
    });
    await window.__MD_EDITOR_E2E__!.openFolder();
  });
  await page.evaluate(async (modulePath) => {
    const adapter = await import(modulePath);
    const probe = window as unknown as { searchTestReads: number };
    probe.searchTestReads = 0;
    adapter.setWorkspaceSearchReaderOverride(
      async (_root: string, path: string, metadataOnly: boolean) => {
        if (metadataOnly) return { kind: "eligible", filePath: path };
        probe.searchTestReads++;
        const readNumber = probe.searchTestReads;
        await new Promise((resolve) => setTimeout(resolve, readNumber === 1 ? 800 : 30));
        return {
          kind: "read",
          document: { filePath: path, markdown: "old new new", version: "synthetic-version" },
        };
      },
    );
  }, "/src/desktop/file-adapter.ts");
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await expect(input).toBeFocused();
  await input.fill("old");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { searchTestReads: number }).searchTestReads),
    )
    .toBeGreaterThan(0);
  await input.fill("new");
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*2 处/ })).toBeVisible();
  const scroller = page.locator(".file-tree-scrollbar");
  const before = await scroller.evaluate((element) => element.scrollTop);
  await page.waitForTimeout(900);
  await expect(input).toHaveValue("new");
  await expect(input).toBeFocused();
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*2 处/ })).toBeVisible();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(before);
});
