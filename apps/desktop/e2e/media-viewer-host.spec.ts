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

for (const scenario of [
  "single",
  "mixed",
  "mixed-button",
  "remove-lower",
  "remove-opener",
  "remove-opener-late-dialog",
  "close-dialog",
]) {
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
    const onButton = scenario === "mixed-button" || scenario === "remove-opener-late-dialog";
    if (onButton) await page.keyboard.press("Tab");
    if (scenario === "remove-opener-late-dialog") {
      // The host's position in the DOM need not match its top-layer position.
      await native.evaluate((dialog) => document.body.append(dialog));
    }
    await native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await nested.focus();
    await page.keyboard.press("Enter");
    await expect(viewers.last()).toBeFocused();
    await expect(native).toHaveAttribute("inert", "");
    if (scenario === "remove-lower") await first.dispatchEvent("destroy-viewer", { bubbles: true });
    const removeOpener = scenario.startsWith("remove-opener");
    if (removeOpener) await nested.evaluate((button) => button.remove());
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
      if (removeOpener) {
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
      await expect(onButton ? viewers.locator("button") : viewers).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(first).toBeFocused();
    }
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
  });
}

// Keep the original event so defaultPrevented is read after dispatch, even if
// the viewer stops propagation before the simulated host sees the event.
async function observeHostKeys(page: Page, consumeEscape = true) {
  const state = await page.evaluateHandle((consume) => {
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
      if (consume && !event.defaultPrevented) event.preventDefault();
    });
    return () => ({
      key: last.key,
      trusted: last.isTrusted,
      prevented: last.defaultPrevented,
      escapes,
    });
  }, consumeEscape);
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

// WebKit can briefly focus a covered viewer if its close button was previously
// focused. Check the attempt itself, not just where focus eventually settles.
for (const [start, trigger] of [
  ["root", "click"],
  ["button", "click"],
  ["button", "Enter"],
  ["button", "reopen"],
]) {
  for (const key of ["Escape", "Tab", "Shift+Tab"]) {
    test(`native modal priority after teardown: ${start}, ${trigger}, ${key}`, async ({ page }) => {
      await page.goto("/e2e/fixtures/media-viewer-host.html");
      const readKeys = await observeHostKeys(page);
      const viewer = page.locator(".cm-md-media-viewer");
      const native = page.locator("#native");
      const nested = page.locator("#nested");
      const first = page.locator("#open-default");
      if (trigger === "reopen") {
        // Reuse a host dialog that was below the viewer when it opened.
        await native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
        await first.evaluate((button: HTMLButtonElement) => button.click());
        await native.evaluate((dialog: HTMLDialogElement) => dialog.close());
      } else await first.click();
      if (start === "button") await page.keyboard.press("Tab");
      await expect(start === "button" ? viewer.locator("button") : viewer).toBeFocused();
      await native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
      if (trigger === "click") await nested.click();
      else await nested.press("Enter");
      await expect(viewer).toHaveCount(2);
      await nested.dispatchEvent("destroy-viewer");
      await expect(viewer).toHaveCount(1);
      await expect(page.locator("body")).toBeFocused();
      await viewer.evaluate((element) => {
        const focus = element.focus.bind(element);
        element.focus = (options) => {
          element.dataset.focusAttempt = "true";
          focus(options);
        };
      });
      await page.keyboard.press(key);
      const result = await readKeys();
      expect(result.trusted).toBe(true);
      if (key === "Escape") expect(result.escapes).toEqual([false]);
      else expect(result.prevented).toBe(false);
      await expect(viewer).toHaveCount(1);
      expect(await viewer.getAttribute("data-focus-attempt")).toBeNull();
      await expect(page.locator("#native:modal")).toHaveCount(1);
    });
  }
}

for (const order of ["before", "closed", "removed", "dismissed"]) {
  test(`native modal priority releases the viewer when the dialog is ${order}`, async ({
    page,
  }) => {
    await page.goto("/e2e/fixtures/media-viewer-host.html");
    const viewer = page.locator(".cm-md-media-viewer");
    const native = page.locator("#native");
    const nested = page.locator("#nested");
    const showNative = () => native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    const between = order === "closed" || order === "removed";
    if (order === "before") await showNative();
    await (order === "before" ? nested : page.locator("#open-default")).click();
    await page.keyboard.press("Tab");
    await expect(viewer.locator("button")).toBeFocused();
    if (between) await showNative();
    const upper = between ? nested : page.locator("#open-custom");
    await upper.evaluate((button: HTMLButtonElement) => button.click());
    await expect(viewer).toHaveCount(2);
    if (order === "dismissed") await showNative();
    if (order === "closed") await native.evaluate((dialog: HTMLDialogElement) => dialog.close());
    await upper.dispatchEvent("destroy-viewer");
    if (order === "removed") {
      await native.evaluate((dialog) => dialog.remove());
      await expect(page.locator("#native")).toHaveCount(0);
    }
    await expect(viewer).toHaveCount(1);
    if (order === "dismissed") {
      await page.keyboard.press("Escape");
      await expect(native).not.toHaveAttribute("open");
      await expect(viewer).toHaveCount(1);
    }
    const readKeys = await observeHostKeys(page);
    await page.keyboard.press("Shift+Tab");
    expect((await readKeys()).prevented).toBe(true);
    await expect(viewer.locator("button")).toBeFocused();
    await page.keyboard.press("Escape");
    expect((await readKeys()).escapes).toEqual([]);
    await expect(viewer).toHaveCount(0);
    if (order === "before") await expect(page.locator("#native:modal")).toHaveCount(1);
  });
}

// The upper viewer opens independently. Its opener cannot tell us whether
// the host dialog that used to be below both viewers has since moved above.
for (const [change, key] of [
  ["tab-to-body", "Escape"],
  ["remove-button", "Escape"],
  ["remove-button", "Tab"],
  ["remove-button", "Shift+Tab"],
  ["replace-dialog", "Escape"],
  ["reattach-dialog", "Escape"],
  ["same-turn", "Escape"],
]) {
  test(`host dialog lifetime after viewer teardown: ${change}, ${key}`, async ({ page }) => {
    await page.goto("/e2e/fixtures/media-viewer-host.html");
    const natural = change === "tab-to-body";
    const readKeys = await observeHostKeys(page, !natural);
    const viewer = page.locator(".cm-md-media-viewer");
    const native = page.locator("#native");
    const nested = page.locator("#nested");
    const upper = page.locator("#open-custom");
    await native.evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator("#open-default").evaluate((button: HTMLButtonElement) => button.click());
    if (change !== "same-turn" && change !== "reattach-dialog")
      await native.evaluate((dialog: HTMLDialogElement) => dialog.close());
    await page.keyboard.press("Tab");
    await expect(viewer.locator("button")).toBeFocused();
    await upper.evaluate((button: HTMLButtonElement) => button.click());
    await expect(viewer).toHaveCount(2);
    if (change === "same-turn") {
      await upper.dispatchEvent("destroy-viewer");
      // Dispatch before mutation callbacks run, with a stale target inside A.
      const passed = await native.evaluate((dialog: HTMLDialogElement) => {
        dialog.close();
        dialog.showModal();
        return document
          .querySelector(".cm-md-media-viewer")!
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
          );
      });
      expect(passed).toBe(true);
    } else {
      await native.evaluate((dialog: HTMLDialogElement, mode) => {
        if (mode === "replace-dialog") {
          const replacement = dialog.cloneNode(true) as HTMLDialogElement;
          dialog.replaceWith(replacement);
          dialog = replacement;
        }
        if (mode === "reattach-dialog") {
          dialog.remove();
          dialog.removeAttribute("open");
          document.body.append(dialog);
        }
        dialog.showModal();
      }, change);
      await upper.dispatchEvent("destroy-viewer");
    }
    await expect(viewer).toHaveCount(1);
    await expect(nested).toBeFocused();
    const focuses = await viewer.evaluateHandle((element) => {
      let count = 0;
      element.addEventListener("focusin", () => count++);
      return () => count;
    });
    await page.keyboard.press(natural ? "Tab" : "q");
    expect((await readKeys()).prevented).toBe(false);
    if (!natural) await nested.evaluate((button) => button.remove());
    // Tab can leave the page while activeElement already falls back to BODY.
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press(key);
    const result = await readKeys();
    expect(result.trusted).toBe(true);
    if (key === "Escape") expect(result.escapes).toEqual([false]);
    else expect(result.prevented).toBe(false);
    await expect(viewer).toHaveCount(1);
    if (natural) await expect(native).not.toHaveAttribute("open");
    else {
      await expect(page.locator("#native:modal")).toHaveCount(1);
      await native.evaluate((dialog) => dialog.remove());
    }
    expect(await focuses.evaluate((read) => read())).toBe(0);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    expect((await readKeys()).escapes).toEqual(result.escapes);
  });
}

// beforetoggle runs before the viewer enters the top layer. Keep both opens
// in one task so the observer must distinguish their order within a batch.
for (const order of ["beforetoggle", "after"]) {
  for (const setup of ["first", "reuse-and-teardown"]) {
    for (const key of ["Escape", "Tab", "Shift+Tab"]) {
      test(`viewer opening order: ${order}, ${setup}, ${key}`, async ({ page }) => {
        // Reload the fixture for each host policy. Native dismissal can hide
        // Escape leaking to a host that leaves the event unconsumed.
        for (const consume of key === "Escape" ? [true, false] : [true]) {
          await page.goto("/e2e/fixtures/media-viewer-host.html");
          const readKeys = await observeHostKeys(page, consume);
          const viewer = page.locator(".cm-md-media-viewer");
          const hostAbove = order === "after";
          const reuse = setup === "reuse-and-teardown";
          await page.evaluate(
            (scenario) => {
              const dialog = document.querySelector<HTMLDialogElement>("#native")!;
              const openHost = () => {
                if (dialog.open) dialog.close();
                dialog.showModal();
              };
              if (scenario.reuse) openHost();
              if (!scenario.hostAbove || scenario.reuse) {
                document.addEventListener("beforetoggle", openHost, { capture: true, once: true });
              }
              document.querySelector<HTMLButtonElement>("#open-default")!.click();
              if (scenario.hostAbove) openHost();
            },
            { hostAbove, reuse },
          );
          await expect(hostAbove ? page.locator("#nested") : viewer).toBeFocused();
          if (reuse) {
            const upper = page.locator("#open-custom");
            await upper.evaluate((button: HTMLButtonElement) => button.click());
            await expect(viewer).toHaveCount(2);
            await upper.dispatchEvent("destroy-viewer");
            await expect(page.locator("body")).toBeFocused();
          }
          await expect(viewer).toHaveCount(1);
          await expect(page.locator("#native:modal")).toHaveCount(1);
          await page.keyboard.press(key);
          const result = await readKeys();
          expect(result.trusted).toBe(true);
          if (key === "Escape") {
            expect(result.escapes).toEqual(hostAbove ? [false] : []);
            expect(result.prevented).toBe(!hostAbove || consume);
            await expect(viewer).toHaveCount(hostAbove ? 1 : 0);
            await expect(page.locator("#native:modal")).toHaveCount(hostAbove && !consume ? 0 : 1);
            if (reuse && !hostAbove) await expect(page.locator("#nested")).toBeFocused();
          } else {
            expect(result.prevented).toBe(!hostAbove);
            if (!hostAbove) await expect(viewer.locator("button")).toBeFocused();
            await expect(page.locator("dialog:modal")).toHaveCount(2);
          }
        }
      });
    }
  }
}
