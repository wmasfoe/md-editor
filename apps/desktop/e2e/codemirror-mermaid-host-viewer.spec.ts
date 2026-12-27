import { expect, test, type Page } from "@playwright/test";

type ViewerHost = "default" | "empty" | "other" | "notification";
type NotificationPolicy = "first" | "latest" | "repeat" | "during open";

declare global {
  interface Window {
    mermaidHostViewer: {
      calls: { name: string; kind: string }[];
      replacePorts(kind: "non-enumerable" | "empty"): boolean;
    };
    viewerOwnership: {
      calls: [string, string, boolean?][];
      mount(id: string, host?: ViewerHost, readOnly?: boolean, policy?: NotificationPolicy): void;
      change(id: string, host: ViewerHost): void;
      notify(id: string): void;
      focusCalls(id: string): number;
      remove(id: string): void;
      markdown(id: string): string;
    };
  }
}

test("Mermaid clicks call the current frozen host viewer once and tolerate its removal", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/e2e/fixtures/mermaid-host-viewer.html");
  const diagram = page.locator(".cm-md-mermaid-container");
  const button = page.locator(".cm-md-mermaid-toolbar__viewer");
  const calls = () => page.evaluate(() => window.mermaidHostViewer.calls);

  await expect(diagram.locator("svg")).toBeVisible();
  const initialNode = await diagram.elementHandle();
  await diagram.click();
  expect(await calls()).toEqual([{ name: "prototype", kind: "svg" }]);

  expect(await page.evaluate(() => window.mermaidHostViewer.replacePorts("non-enumerable"))).toBe(
    true,
  );
  expect(await diagram.evaluate((node, initial) => node === initial, initialNode)).toBe(true);
  await diagram.locator("svg").hover();
  await button.click();
  const opened = [
    { name: "prototype", kind: "svg" },
    { name: "non-enumerable", kind: "svg" },
  ];
  expect(await calls()).toEqual(opened);

  expect(await page.evaluate(() => window.mermaidHostViewer.replacePorts("empty"))).toBe(true);
  await diagram.click();
  expect(await calls()).toEqual(opened);
  expect(errors).toEqual([]);
});

const ownershipFixture = "/e2e/fixtures/mermaid-viewer-ownership.html";
const viewers = (page: Page) => page.locator("dialog.cm-md-media-viewer");
const diagram = (page: Page, id: string) => page.locator(`#${id} .cm-md-mermaid-container`);
const content = (page: Page, id: string) => page.locator(`#${id} .cm-content`);

async function openDiagram(page: Page, id: string) {
  const block = diagram(page, id);
  await expect(block.locator("svg")).toBeVisible();
  await block.click();
  await expect(viewers(page).last()).toBeFocused();
}

async function requestViewerWhileModal(page: Page, id: string) {
  // The browser prevents a physical click on this button behind the native modal.
  await page
    .locator(`#${id} .cm-md-mermaid-toolbar__viewer`)
    .evaluate((button: HTMLButtonElement) => button.click());
}

for (const host of ["default", "empty", "other"] as const) {
  test(`unmount releases the default viewer when the current ports are ${host}`, async ({
    page,
  }) => {
    await page.goto(ownershipFixture);
    await page.evaluate(() => window.viewerOwnership.mount("old"));
    await openDiagram(page, "old");
    await expect(page.locator("#editors")).toHaveAttribute("inert", "");

    await page.evaluate((nextHost) => {
      if (nextHost !== "default") window.viewerOwnership.change("old", nextHost);
    }, host);
    await expect(viewers(page)).toHaveCount(1);
    await page.evaluate(() => {
      window.viewerOwnership.remove("old");
      window.viewerOwnership.mount("new");
    });
    await expect(viewers(page)).toHaveCount(0);
    expect(await page.locator("#editors").getAttribute("inert")).toBeNull();
    await expect(page.locator("#prelocked")).toHaveAttribute("inert", "");
    expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual([]);

    // No Escape is needed between unmount and the first interaction with the new editor.
    await content(page, "new").locator(".cm-line").first().click();
    await page.keyboard.type("!");
    await expect
      .poll(() => page.evaluate(() => window.viewerOwnership.markdown("new")))
      .toContain("!");
    await openDiagram(page, "new");
    await page.keyboard.press("Escape");
    await expect(viewers(page)).toHaveCount(0);
    await expect(content(page, "new")).toBeFocused();
  });
}

test("manual dismissal clears ownership and later swaps release the remounted viewer once", async ({
  page,
}) => {
  await page.goto(ownershipFixture);
  await page.evaluate(() => window.viewerOwnership.mount("old", "other", true));
  await openDiagram(page, "old");
  await page.keyboard.press("Escape");
  await expect(viewers(page)).toHaveCount(0);
  await expect(content(page, "old")).toBeFocused();
  await page.evaluate(() => {
    window.viewerOwnership.change("old", "empty");
    window.viewerOwnership.remove("old");
    window.viewerOwnership.mount("old", "other");
  });
  expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual([
    ["open", "Other viewer"],
  ]);

  await openDiagram(page, "old");
  await page.evaluate(() => {
    for (const host of ["empty", "default", "other", "empty"] as const) {
      window.viewerOwnership.change("old", host);
    }
    window.viewerOwnership.remove("old");
    window.viewerOwnership.mount("old");
  });
  await expect(viewers(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual([
    ["open", "Other viewer"],
    ["open", "Other viewer"],
    ["close", "Other viewer", false],
  ]);
  await openDiagram(page, "old");
  await page.keyboard.press("Escape");
  await expect(viewers(page)).toHaveCount(0);
});

test("a different opener can replace the viewer for the same diagram without closing the new instance", async ({
  page,
}) => {
  await page.goto(ownershipFixture);
  await page.evaluate(() => window.viewerOwnership.mount("one"));
  await openDiagram(page, "one");
  await page.evaluate(() => window.viewerOwnership.change("one", "other"));
  await requestViewerWhileModal(page, "one");
  await expect(viewers(page)).toHaveCount(1);
  await expect(viewers(page)).toHaveAccessibleName("Other viewer");
  await page.keyboard.press("Escape");
  await expect(viewers(page)).toHaveCount(0);
  await expect(content(page, "one")).toBeFocused();
});

const notificationReuse = [
  ["open", "Notification viewer"],
  ["reuse", "Notification viewer"],
];

for (const policy of ["first", "latest", "repeat"] as const) {
  test(`a reused handle accepts ${policy} close notifications and unmount stays silent`, async ({
    page,
  }) => {
    await page.goto(ownershipFixture);
    await page.evaluate(
      (notificationPolicy) =>
        window.viewerOwnership.mount("one", "notification", false, notificationPolicy),
      policy,
    );
    await openDiagram(page, "one");
    await requestViewerWhileModal(page, "one");
    await expect(viewers(page)).toHaveCount(1);
    await expect(viewers(page)).toBeFocused();
    expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual(notificationReuse);
    const focusCalls = () => page.evaluate(() => window.viewerOwnership.focusCalls("one"));
    const initialFocusCalls = await focusCalls();

    await page.keyboard.press("Escape");
    await expect(viewers(page)).toHaveCount(0);
    await expect(content(page, "one")).toBeFocused();
    expect(await focusCalls()).toBe(initialFocusCalls + 1);
    const outside = page.getByRole("textbox", { name: "Outside input" });
    await outside.click();
    await expect(outside).toBeFocused();
    await page.evaluate(() => window.viewerOwnership.notify("one"));
    await expect(outside).toBeFocused();
    expect(await focusCalls()).toBe(initialFocusCalls + 1);

    await page.evaluate(() => {
      window.viewerOwnership.change("one", "empty");
      window.viewerOwnership.remove("one");
    });
    await expect(outside).toBeFocused();
    expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual(notificationReuse);
  });
}

test("a synchronous close during reuse restores focus after the host returns", async ({ page }) => {
  await page.goto(ownershipFixture);
  await page.evaluate(() =>
    window.viewerOwnership.mount("one", "notification", false, "during open"),
  );
  await openDiagram(page, "one");
  const focusCalls = () => page.evaluate(() => window.viewerOwnership.focusCalls("one"));
  const initialFocusCalls = await focusCalls();
  await requestViewerWhileModal(page, "one");
  await expect(viewers(page)).toHaveCount(0);
  await expect(content(page, "one")).toBeFocused();
  expect(await focusCalls()).toBe(initialFocusCalls + 1);
  await page.evaluate(() => window.viewerOwnership.remove("one"));
  expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual(notificationReuse);
});

test("old notifications cannot clear a replacement handle or move its focus", async ({ page }) => {
  await page.goto(ownershipFixture);
  await page.evaluate(() => window.viewerOwnership.mount("one", "notification"));
  await openDiagram(page, "one");
  await requestViewerWhileModal(page, "one");
  await page.evaluate(() => window.viewerOwnership.change("one", "other"));
  await requestViewerWhileModal(page, "one");
  await expect(viewers(page)).toHaveCount(1);
  await expect(viewers(page)).toHaveAccessibleName("Other viewer");
  const focusCalls = () => page.evaluate(() => window.viewerOwnership.focusCalls("one"));
  const initialFocusCalls = await focusCalls();
  await page.evaluate(() => window.viewerOwnership.notify("one"));
  await expect(viewers(page)).toBeFocused();
  expect(await focusCalls()).toBe(initialFocusCalls);

  await page.evaluate(() => window.viewerOwnership.remove("one"));
  await expect(viewers(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual([
    ...notificationReuse,
    ["open", "Other viewer"],
    ["close", "Notification viewer", false],
    ["close", "Other viewer", false],
  ]);
});

test("unmount closes a still-open reused handle exactly once", async ({ page }) => {
  await page.goto(ownershipFixture);
  await page.evaluate(() => window.viewerOwnership.mount("one", "notification"));
  await openDiagram(page, "one");
  await requestViewerWhileModal(page, "one");
  await expect(viewers(page)).toHaveCount(1);
  await expect(viewers(page)).toBeFocused();

  await page.evaluate(() => {
    window.viewerOwnership.change("one", "empty");
    window.viewerOwnership.remove("one");
  });
  await expect(viewers(page)).toHaveCount(0);
  expect(await page.locator("#editors").getAttribute("inert")).toBeNull();
  expect(await page.evaluate(() => window.viewerOwnership.calls)).toEqual([
    ...notificationReuse,
    ["close", "Notification viewer", false],
  ]);
});

for (const upper of ["editor", "host dialog"] as const) {
  test(`unmount preserves a covering ${upper} and its keyboard isolation`, async ({ page }) => {
    await page.goto(ownershipFixture);
    await page.evaluate(() => {
      window.viewerOwnership.mount("lower");
      window.viewerOwnership.mount("upper", "other");
    });
    await expect(diagram(page, "upper").locator("svg")).toBeVisible();
    await openDiagram(page, "lower");
    if (upper === "editor") {
      await requestViewerWhileModal(page, "upper");
      await expect(viewers(page)).toHaveCount(2);
    } else {
      await page.locator("#cover").evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    }
    const covering = upper === "editor" ? viewers(page).last() : page.locator("#cover");
    if (upper === "editor") await page.keyboard.press("Tab");
    const focus = covering.getByRole("button").first();
    await expect(focus).toBeFocused();
    await page.evaluate(() => {
      window.viewerOwnership.change("lower", "empty");
      window.viewerOwnership.remove("lower");
      window.viewerOwnership.mount("new");
    });

    await expect(viewers(page)).toHaveCount(upper === "editor" ? 1 : 0);
    await expect(covering).toBeVisible();
    await expect(focus).toBeFocused();
    expect(await page.locator("#editors").getAttribute("inert")).toBe(
      upper === "editor" ? "" : null,
    );
    await content(page, "new").evaluate((element: HTMLElement) => element.focus());
    await expect(focus).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(covering).toBeHidden();
    expect(await page.locator("#editors").getAttribute("inert")).toBeNull();
    await expect(page.locator("#prelocked")).toHaveAttribute("inert", "");
  });
}
