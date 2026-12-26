import { expect, test, type Page } from "@playwright/test";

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

test("Tab skips inaccessible and unfocusable SVG descendants in both directions", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/media-viewer-host.html");
  const opener = page.locator("#interactive");
  await opener.click();
  const viewer = page.locator(".cm-md-media-viewer");
  const rect = viewer.locator(".visible");
  const close = viewer.getByRole("button", { name: "Close" });
  const edit = viewer.getByRole("button", { name: "Edit source" });
  await expect(viewer).toBeFocused();
  for (const target of [rect, close, edit, rect]) {
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
  }
  for (const target of [edit, close, rect, edit]) {
    await page.keyboard.press("Shift+Tab");
    await expect(target).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(opener).toHaveAttribute("data-edited", "true");
  await expect(viewer).toHaveCount(0);

  await opener.click();
  await rect.evaluate((node) => node.remove());
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(viewer).toHaveCount(0);
});

test("Tab returns to the viewer root when every focus request fails", async ({ page }) => {
  await page.goto("/e2e/fixtures/media-viewer-host.html");
  await page.locator("#interactive").click();
  const viewer = page.locator(".cm-md-media-viewer");
  await viewer.locator(".visible").evaluate((node: SVGElement) => {
    node.focus();
    node.tabIndex = -1;
  });
  await viewer.locator("button").evaluateAll((buttons) => {
    for (const button of buttons) button.setAttribute("disabled", "");
  });
  const rejecting = viewer.locator(".unfocusable");
  await rejecting.evaluate((node) => {
    node.focus = () => {
      node.dataset.attempts = String(Number(node.dataset.attempts ?? 0) + 1);
      throw new Error("Focus refused");
    };
  });
  await page.keyboard.press("Shift+Tab");
  await expect(rejecting).toHaveAttribute("data-attempts", "1");
  await expect(viewer).toBeFocused();
});

for (const scenario of ["single", "mixed", "remove-lower", "remove-opener", "close-dialog"]) {
  test(`nested viewer restores interactive focus after Escape (${scenario})`, async ({ page }) => {
    await page.goto("/e2e/fixtures/media-viewer-host.html");
    const first = page.locator("#open-default");
    const viewers = page.locator(".cm-md-media-viewer");
    const native = page.locator("#native");
    const nested = page.locator("#nested");
    if (scenario !== "single") {
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(viewers).toBeFocused();
    }
    await native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await nested.focus();
    await page.keyboard.press("Enter");
    await expect(viewers.last()).toBeFocused();
    await expect(native).toHaveAttribute("inert", "");
    if (scenario === "remove-lower") await first.dispatchEvent("destroy-viewer", { bubbles: true });
    if (scenario === "remove-opener") await nested.evaluate((button) => button.remove());
    if (scenario === "close-dialog")
      await native.evaluate((dialog: HTMLDialogElement) => dialog.close());
    await page.keyboard.press("Escape");
    const remaining = scenario === "single" || scenario === "remove-lower" ? 0 : 1;
    await expect(viewers).toHaveCount(remaining);
    await expect(native).not.toHaveAttribute("inert");
    if (scenario === "close-dialog") {
      await expect(viewers).toBeFocused();
    } else {
      await expect(page.locator("#native:modal")).toHaveCount(1);
      if (scenario === "remove-opener") {
        await expect(native).toBeFocused();
      } else {
        await expect(nested).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(viewers).toHaveCount(remaining + 1);
        await page.keyboard.press("Escape");
        await expect(nested).toBeFocused();
      }
      await page.keyboard.press("Escape");
      await expect(native).not.toHaveAttribute("open");
    }
    await expect(viewers).toHaveCount(remaining);
    if (remaining) {
      await expect(viewers).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(first).toBeFocused();
    }
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
  });
}

// Keep the original event so defaultPrevented is read after dispatch, even if
// the viewer stops propagation before the simulated host sees the event.
async function observeHostKeys(page: Page) {
  const state = await page.evaluateHandle(() => {
    let last: KeyboardEvent;
    const escapes: boolean[] = [];
    window.addEventListener(
      "keydown",
      (event) => {
        last = event;
      },
      true,
    );
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      escapes.push(event.defaultPrevented);
      if (!event.defaultPrevented) event.preventDefault();
    });
    return () => ({
      key: last.key,
      trusted: last.isTrusted,
      prevented: last.defaultPrevented,
      escapes,
    });
  });
  return () => state.evaluate((read) => read());
}

for (const order of ["image-below", "image-above"]) {
  for (const next of ["Escape", "Tab", "Shift+Tab"]) {
    test(`viewer teardown recovers ${next} with ${order}`, async ({ page }) => {
      await page.goto("/e2e/fixtures/media-viewer-editors.html");
      const readKeys = await observeHostKeys(page);
      const viewers = page.locator(".cm-md-media-viewer");
      const image = page.locator(".cm-md-image-widget__viewer");
      const plugin = page.locator("#plugin");
      const imageBelow = order === "image-below";
      await page.locator("#editor .cm-content").focus();
      if (imageBelow) await page.locator(".cm-md-image-widget").hover();
      await (imageBelow ? image : plugin).click();
      await page.keyboard.press("Tab");
      await expect(viewers.locator(".cm-md-media-viewer__close")).toBeFocused();
      await (imageBelow ? plugin : image).evaluate((button: HTMLButtonElement) => button.click());
      await expect(viewers).toHaveCount(2);
      await expect(viewers.last()).toBeFocused();
      const owner = imageBelow ? plugin : page.locator("#editor");
      await owner.dispatchEvent("destroy-viewer");
      const body = page.locator("body");
      await expect(body).not.toHaveAttribute("data-plugin-restored");
      await owner.evaluate((element) => element.remove());
      await expect(viewers).toHaveCount(1);
      await expect(body).toBeFocused();

      if (next !== "Escape") {
        const content = page.locator(".cm-content");
        const before = await content.allTextContents();
        await page.keyboard.press("q");
        expect(await readKeys()).toEqual({
          key: "q",
          trusted: true,
          prevented: false,
          escapes: [],
        });
        await expect(body).toBeFocused();
        expect(await content.allTextContents()).toEqual(before);
        const close = viewers.locator(".cm-md-media-viewer__close");
        const edit = viewers.locator(".cm-md-media-viewer__edit");
        const other = imageBelow ? close : edit;
        const targets =
          next === "Tab" ? [close, other, close, other] : [other, close, other, close];
        const reverse = next === "Tab" ? "Shift+Tab" : "Tab";
        for (const [index, target] of targets.entries()) {
          await page.keyboard.press(index < 2 ? next : reverse);
          expect(await readKeys()).toEqual({
            key: "Tab",
            trusted: true,
            prevented: true,
            escapes: [],
          });
          await expect(target).toBeFocused();
        }
      }
      await page.keyboard.press("Escape");
      expect(await readKeys()).toEqual({
        key: "Escape",
        trusted: true,
        prevented: true,
        escapes: [],
      });
      await expect(viewers).toHaveCount(0);
      await expect(page.locator("#owner")).not.toHaveAttribute("inert");
      expect(await body.getAttribute("data-plugin-restored")).toBe(imageBelow ? null : "true");
      await expect(imageBelow ? page.locator("#editor .cm-content") : plugin).toBeFocused();
    });
  }
}

for (const position of ["between", "above"]) {
  test(`viewer teardown leaves a native dialog ${position} in charge`, async ({ page }) => {
    await page.goto("/e2e/fixtures/media-viewer-host.html");
    const readKeys = await observeHostKeys(page);
    const viewers = page.locator(".cm-md-media-viewer");
    const native = page.locator("#native");
    const upper = page.locator(position === "between" ? "#nested" : "#open-custom");
    await page.locator("#open-default").click();
    const showHost = () => native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    if (position === "between") await showHost();
    await upper.evaluate((button: HTMLButtonElement) => button.click());
    await expect(viewers).toHaveCount(2);
    if (position === "above") await showHost();
    await upper.dispatchEvent("destroy-viewer");
    await expect(viewers).toHaveCount(1);
    if (position === "above") await expect(page.locator("#nested")).toBeFocused();
    else await expect(page.locator("body")).toBeFocused();
    await page.keyboard.press("Escape");
    expect((await readKeys()).escapes).toEqual([false]);
    await expect(page.locator("#native:modal")).toHaveCount(1);
    await page.keyboard.press("Tab");
    expect((await readKeys()).prevented).toBe(false);
    await expect(viewers).toHaveCount(1);
    await expect(viewers).not.toBeFocused();
  });
}

test("viewer teardown only recovers the surviving top layer and releases the last listener", async ({
  page,
}) => {
  await page.goto("/e2e/fixtures/media-viewer-host.html");
  const readKeys = await observeHostKeys(page);
  const viewers = page.locator(".cm-md-media-viewer");
  const first = page.locator("#open-default");
  await first.click();
  await page.locator("#interactive").evaluate((button: HTMLButtonElement) => button.click());
  const upper = page.locator("#open-custom");
  await upper.evaluate((button: HTMLButtonElement) => button.click());
  await expect(viewers).toHaveCount(3);
  await upper.dispatchEvent("destroy-viewer");
  await expect(viewers).toHaveCount(2);
  await page.keyboard.press("Escape");
  expect((await readKeys()).escapes).toEqual([]);
  await expect(viewers).toHaveCount(1);
  await expect(viewers).toBeFocused();
  await first.dispatchEvent("destroy-viewer");
  await expect(viewers).toHaveCount(0);
  await expect(page.locator("#root")).not.toHaveAttribute("inert");
  await page.keyboard.press("Escape");
  expect((await readKeys()).escapes).toEqual([false]);
});
