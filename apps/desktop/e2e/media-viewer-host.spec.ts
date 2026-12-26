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

for (const [name, trigger] of [
  ["image", ".cm-md-image-widget__viewer"],
  ["mermaid", ".cm-md-mermaid-toolbar__viewer"],
  ["facet", "#facet"],
  ["standalone", "#standalone"],
] as const) {
  test(`${name} keeps real keyboard input and focus inside the viewer`, async ({ page }) => {
    await page.goto("/e2e/fixtures/media-viewer-editors.html");
    const content = page.locator("#editor .cm-content");
    await page.locator(".cm-md-mermaid-container svg").waitFor();
    await content.locator(".cm-line").first().click();
    await expect(content).toBeFocused();
    const snapshot = () =>
      page.evaluate(() =>
        (window as Window & typeof globalThis & { snapshotEditors(): unknown }).snapshotEditors(),
      );
    const before = await snapshot();
    if (name === "image") await page.locator(".cm-md-image-widget").hover();
    if (name === "mermaid") await page.locator(".cm-md-mermaid-block").hover();
    await page.locator(trigger).click();
    const viewer = page.getByRole("dialog");
    await expect(viewer).toBeFocused();
    // WebKit can still send beforeinput to the old editing selection even when
    // the trusted keydown has already reached the viewer.
    await page.evaluate(() => {
      window.addEventListener("keydown", (event) => {
        if (event.key === "q" && !event.defaultPrevented) document.body.dataset.typed = "true";
      });
    });
    await page.keyboard.press("q");
    await expect(page.locator("body")).toHaveAttribute("data-typed", "true");
    await page.keyboard.press("Delete");
    expect(await snapshot()).toEqual(before);
    await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
    await page.locator("#other .cm-content").evaluate((node: HTMLElement) => node.focus());
    await expect(viewer).toBeFocused();
    for (const key of ["Shift+Tab", "Shift+Tab", "Tab", "Tab", "Tab"]) {
      await page.keyboard.press(key);
      await expect(viewer.locator(".cm-md-media-viewer__close")).toBeFocused();
      await page.keyboard.press("x");
    }
    expect(await snapshot()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(content).toBeFocused();
    expect(await snapshot()).toEqual(before);
  });
}

test("nested and replaced viewers keep their opener and consume Escape once", async ({ page }) => {
  await page.goto("/e2e/fixtures/media-viewer-host.html");
  const opener = page.locator("#open-default");
  await opener.focus();
  await page.keyboard.press("Enter");
  const viewers = page.locator(".cm-md-media-viewer");
  await expect(viewers).toHaveCount(1);
  // Programmatic host requests can replace a viewer or stack a second one
  // while ordinary user clicks into this same background are blocked.
  await opener.evaluate((button: HTMLButtonElement) => button.click());
  await expect(viewers).toHaveCount(1);
  await page.keyboard.press("Tab");
  const previous = viewers.first().getByRole("button", { name: "Close" });
  await expect(previous).toBeFocused();
  await page.evaluate(() => {
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape") document.body.dataset.leaked = "true";
    });
    document.getElementById("open-custom")!.click();
  });
  await expect(viewers).toHaveCount(2);
  await expect(viewers.last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(viewers).toHaveCount(1);
  await expect(previous).toBeFocused();
  await expect(page.locator("#root")).toHaveAttribute("inert", "");
  await page.keyboard.press("Escape");
  await expect(viewers).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.locator("#root")).not.toHaveAttribute("inert", "");
  await expect(page.locator("body")).not.toHaveAttribute("data-leaked", "true");
});

test("an explicit background overrides the mount and native focus stays modal", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/media-viewer-editors.html");
  const content = page.locator("#editor .cm-content");
  const background = page.locator("#other");
  const viewer = page.getByRole("dialog");
  for (const initial of [null, "inert"]) {
    await background.evaluate((element, value) => {
      if (value !== null) element.setAttribute("inert", value);
    }, initial);
    await content.focus();
    await page.locator("#explicit").click();
    await expect(viewer).toBeVisible();
    await expect(background).toHaveAttribute("inert", initial ?? "");
    await expect(page.locator("#owner")).not.toHaveAttribute("inert");
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
    expect(await viewer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await content.evaluate((element: HTMLElement) => element.focus());
    await expect(content).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(content).toBeFocused();
    expect(await background.getAttribute("inert")).toBe(initial);
  }
});
