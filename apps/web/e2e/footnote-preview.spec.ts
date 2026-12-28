import { expect, test } from "@playwright/test";

test.use({ locale: "en-US", serviceWorkers: "block" });

test("the shared Web editor previews and navigates without changing its local draft", async ({
  page,
}, info) => {
  const baseURL = process.env.WEB_SAVE_URL ?? "http://127.0.0.1:5174/playground/";
  const source = "First [^id]\n\nSecond [^id]\n\n[^id]: **Literal**";
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === new URL(baseURL).origin
      ? route.continue()
      : route.abort(),
  );
  await page.addInitScript(
    (markdown) => localStorage.setItem("md-editor:web:draft", markdown),
    source,
  );
  await page.goto(baseURL);
  const notes = page.locator('.cm-md-default-atom[data-syntax-kind="footnote"]');
  const refs = notes.filter({ hasText: /^id$/u });
  await refs.nth(1).click();
  const preview = page.getByRole("dialog", { name: "Footnote preview" });
  await expect(preview).toContainText("**Literal**");
  await expect(preview.getByRole("button", { name: "Go to definition" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Back to reference" })).toBeVisible();
  await expect(notes.filter({ hasText: "Literal" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(refs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(refs.first()).toHaveAttribute("aria-selected", "false");
  await expect(preview).toBeVisible();
  const gap = await preview.evaluate((card) => {
    const anchor = document.querySelector(
      '.cm-md-default-atom--selected[data-syntax-kind="footnote"]',
    )!;
    const rect = anchor.getBoundingClientRect();
    const outline = getComputedStyle(anchor);
    const outset = parseFloat(outline.outlineWidth) + parseFloat(outline.outlineOffset);
    const bounds = card.getBoundingClientRect();
    return card.getAttribute("data-side") === "above"
      ? rect.top - outset - bounds.bottom
      : bounds.top - rect.bottom - outset;
  });
  expect(gap).toBeGreaterThanOrEqual(3.9);
  expect(await page.evaluate(() => localStorage.getItem("md-editor:web:draft"))).toBe(source);
  await page.screenshot({ path: info.outputPath("web-returned.png") });
});
