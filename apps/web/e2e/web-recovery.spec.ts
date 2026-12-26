import { expect, test } from "@playwright/test";
import { installRaceDisk } from "./save-race-disk";

const luminance = (rgb: string) =>
  rgb
    .match(/\d+/g)!
    .slice(0, 3)
    .reduce((sum, n, i) => {
      const x = Number(n) / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
      );
    }, 0);

test.use({ browserName: "chromium", locale: "en-US", acceptDownloads: false });

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [760, 1280]) {
    test(`failed save copy remains accessible in ${colorScheme} at ${width}px`, async ({
      page,
    }, info) => {
      const folderOpen = width === 1280;
      await page.setViewportSize({ width, height: folderOpen ? 720 : 520 });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.addInitScript(installRaceDisk);
      await page.addInitScript(() => {
        // Capture the browser-created blob and never start an actual download.
        HTMLAnchorElement.prototype.click = function () {
          void fetch(this.href)
            .then((r) => r.text())
            .then((text) => {
              document.body.dataset.exported = JSON.stringify([this.download, text]);
            });
        };
      });
      await page.goto(process.env.WEB_SAVE_URL ?? "http://127.0.0.1:52763/playground/");
      const editor = page.locator("main .cm-content");
      await expect(editor).toHaveText("Preserved draft", { timeout: 30000 });
      if (folderOpen) await page.getByRole("button", { name: "Open Local Folder" }).click();
      else await page.keyboard.press("ControlOrMeta+o");
      await expect(editor).toHaveText("Original A");
      await editor.focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("Failed 一");
      await page.evaluate(() => {
        window.raceDisk.fault = "reject";
      });
      await page.keyboard.press("ControlOrMeta+s");
      await page.waitForFunction(() =>
        window.raceDisk.inspect().events.some((e) => e.startsWith("rejected:")),
      );
      if (folderOpen) {
        const item = page.locator("aside").getByText("a.md", { exact: true });
        await page.locator("aside").getByText("b.md", { exact: true }).click();
        await expect(editor).toHaveText("Original B");
        const before = await page.evaluate(() => window.raceDisk.inspect());
        await item.click({ button: "right" });
        await page.getByText("Rename", { exact: true }).click();
        await expect(page.getByRole("status").filter({ hasText: "file manager" })).toBeVisible();
        await expect(page.locator("aside input")).toHaveCount(0);
        const after = await page.evaluate(() => window.raceDisk.inspect());
        expect(after.files).toEqual(before.files);
        expect(after.events).toEqual(before.events);
        expect(after.writes).toEqual(before.writes);
        expect(after.commits).toEqual(before.commits);
        await expect(editor).toHaveText("Original B");
        await item.click();
        await expect(editor).toHaveText("Failed 一");
      } else {
        await page.evaluate(() => {
          window.raceDisk.inspect().files["a.md"].text = "External";
        });
        await page.keyboard.press("ControlOrMeta+o");
        await expect(editor).toHaveText("External");
        await editor.focus();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText("Later edit");
      }
      const summary = page.getByRole("button", { name: /Unsaved copies/ });
      await expect(summary).toBeVisible({ timeout: 2500 });
      await page.keyboard.press("Escape");
      for (let index = 0; index < 60; index++) {
        if (await summary.evaluate((node) => node === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
      await expect(summary).toBeFocused();
      await page.keyboard.press("Enter");
      const region = page.getByRole("region", { name: "Unsaved copies" });
      await expect(region.getByText(/disappear when you reload or close/i)).toBeVisible();
      const group = region.getByRole("group", {
        name: folderOpen ? "Root/a.md #1" : "a.md #1",
        exact: true,
      });
      const button = group.getByRole("button", { name: /Export.*a\.md.*#1/ });
      if (folderOpen) await expect(button).toContainText("Root/a.md");
      await expect(button).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      const metrics = await button.evaluate((node) => {
        const panel = node.closest("details")!;
        const rect = panel.getBoundingClientRect();
        return {
          scheme: document.documentElement.dataset.themeScheme,
          overflow:
            panel.scrollWidth > panel.clientWidth ||
            rect.left < 0 ||
            rect.right > innerWidth ||
            rect.bottom > innerHeight,
          text: getComputedStyle(node).color,
          surface: getComputedStyle(panel).backgroundColor,
        };
      });
      expect(metrics).toMatchObject({ scheme: colorScheme, overflow: false });
      const [dark, light] = [luminance(metrics.text), luminance(metrics.surface)].toSorted(
        (a, b) => a - b,
      );
      const contrast = (light + 0.05) / (dark + 0.05);
      console.log({ metrics, contrast });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: info.outputPath("recovery.png") });
      const before = await page.evaluate(() => window.raceDisk.inspect().writes);
      expect(await page.locator("body").getAttribute("data-exported")).toBeNull();
      await button.press("Enter");
      await expect(page.locator("body")).toHaveAttribute(
        "data-exported",
        JSON.stringify(["a.md-recovery-1.md", "Failed 一"]),
      );
      await expect(editor).toHaveText(folderOpen ? "Failed 一" : "Later edit");
      await expect(page.getByRole("banner")).toContainText(".md*");
      expect(await page.evaluate(() => window.raceDisk.inspect().writes)).toEqual(before);
      await button.press("Escape");
      await expect(summary).toBeFocused();
      await summary.press("Enter");
      await expect(button).toBeVisible();
    });
  }
}
