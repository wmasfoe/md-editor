import { expect, test } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import { openSyntheticApp } from "./workspace-search-e2e-helpers";

test.setTimeout(120_000);

test("search without a workspace does not open a dialog and Escape restores the search button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  expect(new URL(page.url()).origin).toBe(new URL("/", test.info().project.use.baseURL).origin);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  const searchButton = page.getByRole("button", { name: "搜索文件", exact: true });
  await searchButton.click();
  await expect(page.getByText("尚未打开文件夹")).toBeVisible();
  await expect(page.getByRole("button", { name: "打开文件夹…", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchButton).toBeFocused();
  await expect(page.getByText("尚未打开文件夹")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`synthetic search at 760×520 in ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(
      (mode) => localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } })),
      theme,
    );
    await openSyntheticApp(page);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/needle.md": "中😀 needle\r\nneedle",
        "/fixtures/needle.png": "image",
        "/fixtures/other.md": "needle",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
    });
    const resizer = page.getByRole("separator", { name: "调整侧栏宽度" });
    const bounds = await resizer.boundingBox();
    if (!bounds) throw new Error("Sidebar resizer unavailable");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(220, bounds.y + bounds.height / 2);
    await page.mouse.up();
    await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute(
      "data-sidebar-width",
      "220",
    );
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    const input = page.getByRole("searchbox", { name: "搜索工作区" });
    await expect(input).toBeFocused();
    await input.fill("needle");
    await expect(page.getByRole("button", { name: /正文.*2 个文件.*3 处/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /文件名 2/ })).toBeVisible();
    const sidebar = page.locator("[data-sidebar-surface]");
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-1280-${theme}.png`) });
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(sidebar).toHaveAttribute("aria-hidden", "true");
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    expect(await sidebar.evaluate((element) => element.getBoundingClientRect().width)).toBe(220);
    const contrast = await sidebar
      .locator('button[data-search-row][aria-current="page"]')
      .first()
      .evaluate((element) => {
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
        const parse = (value: string) => {
          const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
          return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
        };
        const foreground = parse(getComputedStyle(element).color);
        let background = [0, 0, 0, 0];
        for (let node: Element | null = element; node; node = node.parentElement) {
          const under = parse(getComputedStyle(node).backgroundColor);
          const opacity = background[3]! + under[3]! * (1 - background[3]!);
          if (opacity > 0)
            background = [0, 1, 2]
              .map(
                (i) =>
                  (background[i]! * background[3]! + under[i]! * under[3]! * (1 - background[3]!)) /
                  opacity,
              )
              .concat(opacity);
          if (opacity >= 1) break;
        }
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
        const luminance = (color: number[]) =>
          [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
            const channel = color[index]! / 255;
            return (
              sum +
              weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        const a = luminance(foreground);
        const b = luminance(background);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-${theme}.png`) });
    await page.keyboard.press("ArrowDown");
    await expect(sidebar.locator("button[data-search-row]").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "搜索文件", exact: true })).toBeFocused();
    await expect(sidebar).toHaveAttribute("aria-hidden", "false");
  });
}

test("keyboard search keeps valid selections and preserves an existing query for invalid ones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const text = `${"😀".repeat(64)} x \nend`;
  await page.evaluate(async (markdown) => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({ "/fixtures/selected.md": markdown });
    await window.__MD_EDITOR_E2E__!.openFolder();
    await window.__MD_EDITOR_E2E__!.setMode("source");
  }, text);
  const setSelection = (anchor: number, head: number) =>
    page.evaluate(([from, to]) => window.__MD_EDITOR_E2E__!.setSelection(from, to), [anchor, head]);
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await setSelection(128, 0);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("😀".repeat(64));
  await input.fill("manual");
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(0, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(128, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(128, 132);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await setSelection(131, 128);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue(" x ");
});

type SearchReadRace = Window & {
  searchReadRace: { releaseOld: () => void; releaseNext: () => void; oldReadFinished: boolean };
};

for (const change of ["query", "case sensitivity"] as const) {
  test(`changing ${change} discards clickable search results before delayed reads settle`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSyntheticApp(page);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/Old.md": "OLD old new new new",
        "/fixtures/active.md": "unrelated",
        "/fixtures/zeta.md": "old",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
      await window.__MD_EDITOR_E2E__!.openFixture("/fixtures/active.md");
    });
    await page.evaluate(async (modulePath) => {
      const adapter = await import(modulePath);
      const old = Promise.withResolvers<void>();
      const next = Promise.withResolvers<void>();
      const race = { releaseOld: old.resolve, releaseNext: next.resolve, oldReadFinished: false };
      (window as SearchReadRace).searchReadRace = race;
      let prefixReads = 0;
      let tailReads = 0;
      adapter.setWorkspaceSearchReaderOverride(
        async (_root: string, path: string, metadataOnly: boolean) => {
          if (metadataOnly) return { kind: "eligible", filePath: path };
          const prefix = path.endsWith("/Old.md");
          const delayedOldRead = path.endsWith("/zeta.md") && ++tailReads === 1;
          if (delayedOldRead) {
            await old.promise;
            race.oldReadFinished = true;
          }
          if (prefix && ++prefixReads === 2) await next.promise;
          const markdown = prefix ? "OLD old new new new" : delayedOldRead ? "old" : "unrelated";
          return {
            kind: "read",
            document: { filePath: path, markdown, version: "synthetic-version" },
          };
        },
      );
    }, "/src/desktop/file-adapter.ts");

    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    const input = page.getByRole("searchbox", { name: "搜索工作区" });
    const matchCase = page.getByRole("button", { name: "区分大小写" });
    await expect(input).toBeFocused();
    await input.fill("old");
    const oldCount = page.getByRole("button", { name: /正文.*1 个文件.*2 处/ });
    const oldRows = page.locator("button[data-search-row]");
    await expect(oldCount).toBeVisible();
    await expect(
      page.locator('[aria-live="polite"]').filter({ hasText: /正在搜索…$/u }),
    ).toBeVisible();
    const visibleRows = await oldRows.elementHandles();
    const beforePath = await page.evaluate(
      () => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath,
    );
    expect(beforePath).toBe("/fixtures/active.md");

    if (change === "query") {
      await input.fill("new");
    } else {
      // WebKit may keep focus on the search input after a mouse click on the button.
      await matchCase.focus();
      await page.keyboard.press("Space");
    }
    await expect(oldRows).toHaveCount(0);
    for (const row of visibleRows) {
      expect(
        await row.evaluate((element) => {
          element.click();
          return element.isConnected;
        }),
      ).toBe(false);
    }
    const expectedCount = change === "query" ? /正文.*1 个文件.*3 处/ : /正文.*1 个文件.*1 处/;
    const count = page.getByRole("button", { name: expectedCount });
    await page.evaluate(() => (window as SearchReadRace).searchReadRace.releaseNext());
    await expect(count).toBeVisible();
    const scroller = page.locator(".file-tree-scrollbar");
    const beforeScroll = await scroller.evaluate((element) => element.scrollTop);

    await page.evaluate(async () => {
      const race = (window as SearchReadRace).searchReadRace;
      race.releaseOld();
      await new Promise(requestAnimationFrame);
      if (!race.oldReadFinished) throw new Error("The old read did not settle");
    });
    await expect(input).toHaveValue(change === "query" ? "new" : "old");
    await expect(change === "query" ? input : matchCase).toBeFocused();
    await expect(count).toBeVisible();
    await expect(oldCount).toHaveCount(0);
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(beforeScroll);
    expect(
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath),
    ).toBe(beforePath);
  });
}
