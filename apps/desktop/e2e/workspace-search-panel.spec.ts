import { expect, test } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import type { Page } from "@playwright/test";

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

for (const theme of ["light", "dark"] as const) {
  test(`synthetic search at 760×520 in ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(
      (mode) => localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } })),
      theme,
    );
    await openSyntheticApp(page);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/needle.md": "中😀 needle\r\nneedle",
        "/fixtures/needle.png": "image",
        "/fixtures/other.md": "needle",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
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
    await expect(page.getByText(/正文.*2 个文件.*3 处/)).toBeVisible();
    await expect(page.getByText(/文件名 2/)).toBeVisible();
    const sidebar = page.locator("[data-sidebar-surface]");
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-1280-${theme}.png`) });
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(sidebar).toHaveAttribute("aria-hidden", "true");
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    expect(await sidebar.evaluate((element) => element.getBoundingClientRect().width)).toBe(220);
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-${theme}.png`) });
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
