import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, devices, expect } from "@playwright/test";

const url = process.env.SITE_BROWSER_URL ?? "http://127.0.0.1:3000/";
const macUserAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

test("header menus keep keyboard focus, theme preference, and changelog locale", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      locale: "en-US",
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    const header = page.locator(".site-header");
    const html = page.locator("html");
    const menu = page.getByRole("menu");
    const appearance = header.getByRole("button", { name: "Appearance" });
    const language = header.getByRole("button", { name: "Language" });

    await page.goto(url);
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(appearance.locator(".site-appearance-sun")).toBeVisible();
    await appearance.press("ArrowDown");
    await expect(menu.getByRole("menuitemradio", { name: "System" })).toBeFocused();
    await expect(menu.getByRole("menuitemradio", { name: "System" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("End");
    await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(appearance).toBeFocused();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(appearance.locator(".site-appearance-moon")).toBeVisible();
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");
    await appearance.press("Enter");
    await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(language).toBeFocused();
    await expect(menu).toHaveCount(0);

    await appearance.click();
    await appearance.click();
    await expect(menu).toHaveCount(0);
    await appearance.click();
    await language.click();
    await expect(appearance).toHaveAttribute("aria-expanded", "false");
    await expect(menu.getByRole("menuitemradio")).toHaveCount(4);
    await page.keyboard.press("Escape");
    await expect(language).toBeFocused();

    const featuresLink = header.getByRole("link", { name: "Features" });
    await appearance.click();
    const featuresBox = await featuresLink.boundingBox();
    assert.ok(featuresBox);
    await page.mouse.move(
      featuresBox.x + featuresBox.width / 2,
      featuresBox.y + featuresBox.height / 2,
    );
    await page.mouse.down();
    await expect(menu).toHaveCount(0);
    await expect(featuresLink).toBeFocused();
    await page.mouse.up();
    await expect(page).toHaveURL(/#features$/u);
    await expect(appearance).not.toBeFocused();

    await language.click();
    await expect(menu.getByRole("menuitemradio", { name: "English" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitemradio", { name: "简体中文" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(html).toHaveAttribute("lang", "zh-CN");
    await header.getByRole("link", { name: "更新日志" }).click();
    await expect(page.getByRole("heading", { name: "更新记录", exact: true })).toBeVisible();

    const release = page.locator("article[data-version]").first();
    const version = await release.getAttribute("data-version");
    assert.ok(version);
    const download = release.getByRole("button", { name: `下载 v${version}` });
    await download.press("ArrowDown");
    const downloads = menu.getByRole("menuitem");
    await expect(downloads).toHaveCount(4);
    await expect(downloads.first()).toBeFocused();
    for (const [index, suffix] of ["aarch64.dmg", "x64-setup.exe", "amd64.AppImage"].entries()) {
      const link = downloads.nth(index);
      const file = `Inkpoint_${version}_${suffix}`;
      const href = await link.getAttribute("href");
      assert.ok(href);
      assert.equal(
        new URL(href).pathname,
        `/inkpoint/desktop/${version}/${encodeURIComponent(file)}`,
      );
      await expect(link).toHaveAttribute("download", file);
    }
    await page.keyboard.press("ArrowUp");
    await expect(downloads.last()).toBeFocused();
    const archive = await downloads.last().getAttribute("href");
    assert.ok(archive);
    assert.equal(new URL(archive).pathname, "/desktop/");
    assert.equal(new URL(archive).hash, `#v${version}`);
    await expect(downloads.last()).toHaveAttribute("target", "_blank");
    await page.keyboard.press("Escape");
    await expect(download).toBeFocused();

    const zhAppearance = header.getByRole("button", { name: "外观" });
    await download.click();
    await zhAppearance.click();
    await expect(download).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Home");
    await expect(menu.getByRole("menuitemradio", { name: "跟随系统" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(html).toHaveAttribute("data-theme", "light");
    expect(await page.evaluate(() => localStorage.getItem("inkpoint_theme"))).toBe("system");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html).toHaveAttribute("data-theme", "light");

    await page.setViewportSize({ width: 320, height: 800 });
    const zhLanguage = header.getByRole("button", { name: "语言" });
    await zhLanguage.click();
    const menuBox = await menu.boundingBox();
    assert.ok(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 320);
    await menu.getByRole("menuitemradio", { name: "English" }).click();
    await expect(page.getByRole("heading", { name: "Changelog", exact: true })).toBeVisible();
    await expect(html).toHaveAttribute("lang", "en");

    await page.getByRole("button", { name: `Download v${version}` }).click();
    await page.getByRole("heading", { name: "Changelog", exact: true }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("button", { name: `Download v${version}` })).toBeFocused();
  } finally {
    await browser.close();
  }
});

test("theme preview is a single editable sheet and stays local until the site theme changes", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      ...devices["iPhone 13 Mini"],
      locale: "en-US",
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    await page.goto(new URL("#themes", url).href);
    const preview = page.locator("#themes");
    const sheet = preview.locator("[data-draw=frame]");
    const prose = sheet.locator(".cm-content");
    const scrollport = sheet.locator(".cm-scroller");
    const html = page.locator("html");
    await expect(sheet).toHaveCount(1);
    await expect(sheet).toHaveAttribute("data-preview-theme", "paper");
    await expect(prose).toContainText("Morning on the Desk");
    await expect(prose).not.toContainText("# Morning");
    await expect(prose.locator(".cm-md-inline-code")).toHaveText("morning-notes.md");
    await expect(sheet.locator(".cm-md-fold-toggle")).not.toBeVisible();
    await expect(scrollport).toHaveCSS("overflow-y", "visible");
    assert.ok(await scrollport.evaluate((node) => node.scrollHeight <= node.clientHeight + 1));

    const paper = preview.getByRole("radio", { name: "Paper" });
    const charcoal = preview.getByRole("radio", { name: "Charcoal" });
    await paper.press("ArrowRight");
    await expect(charcoal).toBeChecked();
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(sheet).toHaveAttribute("data-preview-theme", "charcoal");
    await expect(prose).toContainText("pick it up tomorrow");

    await prose.click();
    await page.keyboard.insertText("New note. ");
    await expect(prose).toContainText("New note.");
    await paper.click();
    await expect(prose).toBeFocused();
    await expect(prose).toContainText("New note.");
    await page.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(sheet).toHaveAttribute("data-preview-theme", "charcoal");
    await expect(prose).toContainText("New note.");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  } finally {
    await browser.close();
  }
});

test("desktop downloads show direct links without preselecting an unknown architecture", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      locale: "en-US",
      permissions: ["clipboard-read", "clipboard-write"],
      userAgent: macUserAgent,
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", { value: undefined });
    });
    const version = "0.32.3";
    await page.route("**/api/inkpoint/version.json", (route) =>
      route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        json: {
          app: "inkpoint",
          desktop: {
            version,
            assets: {
              windows_x64: { version, fileName: `Inkpoint_${version}_x64-setup.exe` },
              windows_arm64: { version, fileName: `Inkpoint_${version}_arm64-setup.exe` },
            },
          },
        },
      }),
    );
    await page.goto(new URL("#download", url).href);
    const section = page.locator("#download");
    const mac = section.getByRole("tab", { name: "macOS" });
    const linux = section.getByRole("tab", { name: "Linux" });
    const windows = section.getByRole("tab", { name: "Windows" });
    await expect(section.getByRole("tab")).toHaveCount(3);
    await expect(mac).toHaveAttribute("aria-selected", "true");
    await expect(section.getByRole("link", { name: "Download for macOS" })).toHaveAttribute(
      "href",
      /_aarch64\.dmg$/u,
    );
    await expect(section.getByText(/An Intel Mac build/)).toBeVisible();
    await expect(section.getByText("For this device")).toHaveCount(0);

    await mac.press("ArrowRight");
    await expect(linux).toBeFocused();
    const amd = section.getByRole("link", { name: /Intel \/ AMD computers/ });
    const arm = section.getByRole("link", { name: /ARM computers/ });
    await expect(amd).toHaveAttribute("download", /_amd64\.AppImage$/u);
    await expect(arm).toHaveAttribute("download", /_aarch64\.AppImage$/u);
    await expect(section.getByText("uname -m")).toBeVisible();
    assert.ok((await amd.boundingBox()).y < (await arm.boundingBox()).y);

    await windows.click();
    await expect(arm).toHaveAttribute(
      "href",
      new RegExp(`/Inkpoint_${version}_arm64-setup\\.exe$`),
    );
    await expect(amd).toContainText(`x64 · Setup.exe · v${version}`);
    await expect(section.getByText(/Check System type/)).toBeVisible();
    await expect(section.getByText("For this device")).toHaveCount(0);
    await expect(section.getByRole("link", { name: "Release history" })).toHaveAttribute(
      "href",
      /\/desktop\/?$/u,
    );
    await expect(section.getByRole("link", { name: "All releases" })).toHaveAttribute(
      "href",
      /\/inkpoint\/?$/u,
    );

    const copy = section.getByRole("button", { name: /Copy command/ });
    const command = section.locator("code").first();
    await expect(command).toHaveCSS("white-space", "nowrap");
    await copy.focus();
    await page.keyboard.press("Enter");
    await expect(section.getByText("Command copied to clipboard")).toHaveCount(1);
    assert.match(
      await page.evaluate(() => navigator.clipboard.readText()),
      /\/desktop\/install\.ps1/u,
    );

    const armDesktop = await browser.newPage({ locale: "en-US", colorScheme: "dark" });
    await armDesktop.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", {
        value: {
          platform: "Linux",
          getHighEntropyValues: async () => ({ architecture: "arm", bitness: "64" }),
        },
      });
    });
    await armDesktop.route("**/api/inkpoint/version.json", (route) => route.abort());
    await armDesktop.goto(new URL("#download", url).href);
    const armSection = armDesktop.locator("#download");
    await expect(armSection.getByRole("link", { name: /ARM computers/ })).toContainText(
      "For this device",
    );
    await expect(
      armSection.getByRole("link", { name: /Intel \/ AMD computers/ }),
    ).not.toContainText("For this device");
    const [armBox, intelBox] = await Promise.all([
      armSection.getByRole("link", { name: /ARM computers/ }).boundingBox(),
      armSection.getByRole("link", { name: /Intel \/ AMD computers/ }).boundingBox(),
    ]);
    assert.ok(armBox && intelBox && armBox.y === intelBox.y && armBox.x > intelBox.x);
    await armSection.getByRole("tab", { name: "Windows" }).click();
    await expect(armSection.getByRole("link", { name: /Intel \/ AMD computers/ })).toHaveAttribute(
      "href",
      /\/desktop\/windows\/latest$/u,
    );
    await expect(armSection.getByRole("link", { name: /ARM computers/ })).toHaveCount(0);
    await expect(armSection.getByText("For this device")).toHaveCount(0);

    const phone = await browser.newPage({
      ...devices["Pixel 7"],
      locale: "en-US",
      reducedMotion: "reduce",
    });
    await phone.goto(new URL("#download", url).href);
    const phoneSection = phone.locator("#download");
    await expect(phoneSection.getByRole("tab")).toHaveCount(3);
    await expect(phoneSection.getByRole("tab", { selected: true })).toHaveCount(0);
    await expect(phoneSection.getByText("Choose a platform.", { exact: true })).toBeVisible();
  } finally {
    await browser.close();
  }
});
