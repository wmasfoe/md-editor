import { expect, test, type Page } from "@playwright/test";

export async function openSyntheticApp(page: Page) {
  page.on("pageerror", (error) => console.error("Synthetic fixture page error:", error));
  await page.goto("/");
  expect(new URL(page.url()).origin).toBe(new URL("/", test.info().project.use.baseURL).origin);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}
