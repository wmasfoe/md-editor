import { chromium, expect, test, type Page } from "@playwright/test";

const SETTINGS_KEY = "md-editor-settings";
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const SAVE = "file.save";
const SOURCE = "view.toggleSource";
const PLUGIN = "fixture.pins.inspect";

const run = (page: Page, id: string) => page.locator(`[data-command-id="${id}"]`);
const pin = (page: Page, id: string) => page.locator(`[data-command-palette-pin="${id}"]`);
// 钉身路径显式携带 fill：未置顶 none，已置顶 currentColor（针尖路径只描边、不带 fill）。
const pinBody = (page: Page, id: string) => pin(page, id).locator("svg path[fill]");
const group = (page: Page) => page.locator('[data-command-group="pinned"]');
const search = (page: Page) => page.getByRole("dialog").getByRole("textbox");
const pinnedIds = (page: Page) =>
  group(page)
    .locator("[data-command-id]")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-command-id")));

async function loadFixture(page: Page) {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-content")).toBeVisible();
}

async function openPalette(page: Page) {
  await page.keyboard.press(`${MOD}+k`);
  await expect(search(page)).toBeFocused();
}

async function clickPin(page: Page, id: string) {
  await run(page, id).hover();
  await pin(page, id).click();
  await expect(search(page)).toBeFocused();
}

async function disk(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}"), SETTINGS_KEY);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: keyboard and mouse pin, query, direction keys, IME and reopen`, async ({
    page,
    browserName,
  }, info) => {
    // macOS WebKit uses Option+Tab to move through all controls with default settings.
    const nextControl =
      browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await page.setViewportSize(
      colorScheme === "light" ? { width: 1280, height: 720 } : { width: 760, height: 520 },
    );
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await loadFixture(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme-scheme", colorScheme);
    await openPalette(page);
    await expect(group(page)).toHaveCount(0);
    await expect(pin(page, SAVE)).toHaveCSS("opacity", "0");

    await search(page).fill(SOURCE);
    await page.keyboard.press(nextControl);
    await expect(run(page, SOURCE)).toBeFocused();
    await page.keyboard.press(nextControl);
    const sourcePin = pin(page, SOURCE);
    await expect(sourcePin).toBeFocused();
    await expect(sourcePin).toHaveAccessibleName(/固定|Pin/);
    await expect(sourcePin).toHaveAttribute("aria-pressed", "false");
    await expect(sourcePin).toHaveCSS("opacity", "1");
    await expect(pinBody(page, SOURCE)).toHaveAttribute("fill", "none");
    await page.screenshot({ path: info.outputPath(`${colorScheme}-keyboard-focus.png`) });
    await page.keyboard.press("Space");
    await expect(search(page)).toBeFocused();
    await expect(search(page)).toHaveValue(SOURCE);
    await expect(sourcePin).toHaveAttribute("aria-pressed", "true");
    await expect(pinBody(page, SOURCE)).toHaveAttribute("fill", "currentColor");
    await expect(group(page)).toHaveCount(0);
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "wysiwyg");

    await search(page).fill("");
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE]);
    await clickPin(page, SAVE);
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE, SAVE]);
    await expect(group(page)).toHaveJSProperty("previousElementSibling", null);
    await expect(run(page, SAVE)).toHaveCount(1);
    await expect(run(page, SAVE)).toHaveAttribute("data-command-active", "true");
    await page.mouse.move(1, 1);
    await expect(sourcePin).toHaveCSS("opacity", "1");
    await expect(run(page, SOURCE).locator("button")).toHaveCount(0);
    const overflow = await group(page).evaluate((section) => {
      const list = section.parentElement!;
      return list.scrollWidth - list.clientWidth;
    });
    expect(overflow).toBe(0);
    await group(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`${colorScheme}-pinned.png`) });

    await search(page).dispatchEvent("keydown", { key: "ArrowUp", isComposing: true });
    await search(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await expect(run(page, SAVE)).toHaveAttribute("data-command-active", "true");
    await page.keyboard.press("ArrowUp");
    await expect(run(page, SOURCE)).toHaveAttribute("data-command-active", "true");
    await page.keyboard.press("Enter");
    await expect(search(page)).toHaveCount(0);
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");

    await openPalette(page);
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE, SAVE]);
    await search(page).fill(SAVE);
    await clickPin(page, SAVE);
    await expect(pin(page, SAVE)).toHaveAttribute("aria-pressed", "false");
    await expect(pinBody(page, SAVE)).toHaveAttribute("fill", "none");
    await expect(search(page)).toHaveValue(SAVE);
    await search(page).fill("");
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE]);
    await page.keyboard.press(nextControl);
    await page.keyboard.press(nextControl);
    await expect(pin(page, SOURCE)).toBeFocused();
    await page.keyboard.down("Enter");
    try {
      await expect(search(page)).toBeFocused();
      await expect(group(page)).toHaveCount(0);
      await page.keyboard.down("Enter");
      await expect(search(page)).toBeFocused();
      await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");
    } finally {
      await page.keyboard.up("Enter");
    }
  });
}

test("a Web Lock delays the write, and the same browser profile restores pins after restart", async ({
  baseURL,
}, info) => {
  // The browser must finish writing the profile and exit before the next launch.
  test.setTimeout(90_000);
  const profile = info.outputPath("restart-profile");
  const launch = () => chromium.launchPersistentContext(profile, { baseURL, locale: "zh-CN" });
  const first = await launch();
  try {
    const page = first.pages()[0] ?? (await first.newPage());
    await loadFixture(page);
    await page.evaluate((key) => {
      void navigator.locks.request(
        key,
        () =>
          new Promise<void>((resolve) => {
            window.addEventListener("test-release-settings-lock", () => resolve(), { once: true });
          }),
      );
    }, SETTINGS_KEY);
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.locks.query()).held?.map(({ name }) => name)),
      )
      .toContain(SETTINGS_KEY);

    await openPalette(page);
    await search(page).fill(SOURCE);
    await clickPin(page, SOURCE);
    await expect(pin(page, SOURCE)).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.locks.query()).pending?.map(({ name }) => name)),
      )
      .toContain(SETTINGS_KEY);
    expect((await disk(page)).commandPalette).toBeUndefined();
    await page.evaluate(() => window.dispatchEvent(new Event("test-release-settings-lock")));
    await search(page).fill(SAVE);
    await clickPin(page, SAVE);
    await expect
      .poll(async () => (await disk(page)).commandPalette?.pinnedCommandIds)
      .toEqual([SOURCE, SAVE]);
    await page.close();
  } finally {
    await first.close();
  }

  const restarted = await launch();
  try {
    const page = restarted.pages()[0] ?? (await restarted.newPage());
    await loadFixture(page);
    await openPalette(page);
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE, SAVE]);
    await page.close();
  } finally {
    await restarted.close();
  }
});

for (const order of ["pins-first", "settings-first"] as const) {
  test(`${order}: an open settings window keeps its language draft and merges both writes`, async ({
    page,
    context,
  }) => {
    await loadFixture(page);
    const settings = await context.newPage();
    await settings.goto("/?window=settings");
    await settings.getByRole("tab", { name: /通用|General/ }).click();
    const language = settings
      .locator("#language-settings-title")
      .locator("..")
      .getByRole("combobox");
    await language.selectOption("en");
    const saveSettings = () => settings.getByRole("button", { name: /^(保存|Save)$/ }).click();

    await openPalette(page);
    const updatePins = async () => {
      await search(page).fill(SOURCE);
      await clickPin(page, SOURCE);
      await search(page).fill(SAVE);
      await clickPin(page, SAVE);
      await clickPin(page, SAVE);
      await expect
        .poll(async () => (await disk(page)).commandPalette?.pinnedCommandIds)
        .toEqual([SOURCE]);
    };
    if (order === "pins-first") await updatePins();
    await expect(language).toHaveValue("en");
    await saveSettings();
    await expect.poll(async () => (await disk(page)).language).toBe("en");
    if (order === "settings-first") await updatePins();
    // A delayed settings notification cannot put a stale pin list back on screen.
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("md-editor-app-settings-changed", {
          detail: { language: "en", commandPalette: { pinnedCommandIds: [] } },
        }),
      ),
    );
    await search(page).fill("");
    await expect(group(page)).toContainText("Pinned");
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE]);

    await loadFixture(page);
    await openPalette(page);
    await expect(group(page)).toContainText("Pinned");
    await expect.poll(() => pinnedIds(page)).toEqual([SOURCE]);
  });
}

test.describe("coarse pointer", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 760, height: 520 },
  });

  test("touch emulation exposes unpinned actions without hover", async ({ page }, info) => {
    await loadFixture(page);
    await openPalette(page);
    await search(page).fill(SAVE);
    expect(
      await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches),
    ).toBe(true);
    await expect(pin(page, SAVE)).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath("touch-discoverability.png") });
    await pin(page, SAVE).tap();
    await expect(pin(page, SAVE)).toHaveAttribute("aria-pressed", "true");
    await expect(search(page)).toBeFocused();
  });
});

test("a failed pin write restores the saved state and a later click can retry", async ({
  page,
}) => {
  await loadFixture(page);
  await openPalette(page);
  await search(page).fill(SAVE);
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        Storage.prototype.setItem = original;
        throw new DOMException("Synthetic settings write failure", "QuotaExceededError");
      }
      original.call(this, name, value);
    };
  }, SETTINGS_KEY);

  await clickPin(page, SAVE);
  await expect(page.getByText(/固定命令保存失败|Couldn't save pinned commands/)).toBeVisible();
  await expect(pin(page, SAVE)).toHaveAttribute("aria-pressed", "false");
  await expect(search(page)).toHaveValue(SAVE);

  await clickPin(page, SAVE);
  await expect(pin(page, SAVE)).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await disk(page)).commandPalette?.pinnedCommandIds)
    .toEqual([SAVE]);
});

test("a synthetic external plugin restores its pin when its desktop binding is registered again", async ({
  page,
}) => {
  await loadFixture(page);
  await openPalette(page);
  const registerPlugin = () =>
    page.evaluate(async (id) => {
      // Browser mode has no native plugin store. Drive the same desktop command registration and
      // disposal that the real plugin host uses, with a local synthetic contribution.
      const modulePath = "/src/app/plugins/shortcut-bindings.ts";
      const { createDesktopPluginBindings } = await import(modulePath);
      const host = createDesktopPluginBindings(
        () => ({}),
        () => {},
      );
      const binding = host.commands.register(
        { id, title: "Fixture plugin inspect", run: () => {} },
        "fixture.pins",
      );
      document.addEventListener("test-remove-plugin", () => binding.dispose(), { once: true });
    }, PLUGIN);
  await registerPlugin();
  await search(page).fill("fixture plugin inspect");
  await clickPin(page, PLUGIN);
  await search(page).fill("");
  await expect.poll(() => pinnedIds(page)).toEqual([PLUGIN]);

  await page.evaluate(() => document.dispatchEvent(new Event("test-remove-plugin")));
  await expect(run(page, PLUGIN)).toHaveCount(0);
  await expect(group(page)).toHaveCount(0);
  await expect
    .poll(async () => (await disk(page)).commandPalette?.pinnedCommandIds)
    .toEqual([PLUGIN]);

  await registerPlugin();
  await expect.poll(() => pinnedIds(page)).toEqual([PLUGIN]);
  await expect(pin(page, PLUGIN)).toHaveAttribute("aria-pressed", "true");
});
