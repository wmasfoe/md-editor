import { expect, test } from "@playwright/test";

test("the default and custom pan margins keep different amounts of a drawing visible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto("/e2e/fixtures/media-viewer-host.html");
  const dialog = page.getByRole("dialog", { name: "Example drawing" });
  const drawing = dialog.locator("svg");
  const overlaps: number[] = [];

  for (const name of ["Default margin", "Custom margin"]) {
    await page.getByRole("button", { name }).click();
    await expect(drawing).toBeVisible();
    const size = (await drawing.boundingBox())!;
    const root = (await dialog.boundingBox())!;
    const y = size.y + size.height / 2;
    await page.mouse.move(12, y);
    await page.mouse.down();
    await page.mouse.move(root.width - 12, y, { steps: 12 });
    await page.mouse.up();
    const panned = (await drawing.boundingBox())!;
    overlaps.push((root.x + root.width - panned.x) / Math.min(root.width, panned.width));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  expect(overlaps[0]).toBeCloseTo(0.1, 2);
  expect(overlaps[1]).toBeCloseTo(0.35, 2);
});
