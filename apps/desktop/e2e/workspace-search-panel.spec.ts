import { expect, test } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import type { Page, Request } from "@playwright/test";

test.setTimeout(120_000);

async function openSyntheticApp(page: Page) {
  page.on("pageerror", (error) => console.error("Synthetic fixture page error:", error));
  await page.goto("/");
  expect(new URL(page.url()).origin).toBe(new URL("/", test.info().project.use.baseURL).origin);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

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

const workspaceSearchBundlePath = "/src/app/search/workspace-search-bundle.ts";

function workspaceSearchBundleMatcher(baseURL: string | undefined) {
  const bundleURL = new URL(workspaceSearchBundlePath, baseURL);
  return (url: URL) => url.origin === bundleURL.origin && url.pathname === bundleURL.pathname;
}

async function openColdSearchWorkspace(page: Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(async () => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({ "/fixtures/match.md": "needle needle" });
    await window.__MD_EDITOR_E2E__!.openFolder();
  });
  return {
    button: page.getByRole("button", { name: "搜索文件", exact: true }),
    input: page.getByRole("searchbox", { name: "搜索工作区" }),
    matches: page.getByRole("button", { name: /正文.*1 个文件.*2 处/ }),
  };
}

test("cold search accepts input while its results module loads", async ({ page, baseURL }) => {
  const { promise: requested, resolve: markRequested } = Promise.withResolvers<void>();
  const { promise: release, resolve: allowLoad } = Promise.withResolvers<void>();
  await page.route(workspaceSearchBundleMatcher(baseURL), async (route) => {
    markRequested();
    await release;
    await route.continue();
  });

  try {
    const { button, input, matches } = await openColdSearchWorkspace(page);
    await button.click();
    await expect(input).toBeFocused();
    await requested;
    await page.keyboard.type("needle");
    await expect(input).toHaveValue("needle");
    await expect(matches).toHaveCount(0);
    allowLoad();
    await expect(matches).toBeVisible();
  } finally {
    allowLoad();
  }
});

test("cold search loads its results module once and reuses it on reopen", async ({
  page,
  baseURL,
}) => {
  // Playwright routing disables HTTP caching, so WebKit can fetch concurrent imports separately.
  // Observe every request for this module, including URLs with query parameters.
  const matchesBundle = workspaceSearchBundleMatcher(baseURL);
  const requests: Request[] = [];
  page.on("request", (request) => {
    if (matchesBundle(new URL(request.url()))) requests.push(request);
  });

  const { button, input, matches } = await openColdSearchWorkspace(page);
  expect(requests.map((request) => request.url())).toHaveLength(0);

  await button.click();
  await expect(input).toBeFocused();
  await page.keyboard.type("needle");
  await expect(matches).toBeVisible();
  expect(requests.map((request) => request.url())).toHaveLength(1);
  expect(requests[0]?.resourceType()).toBe("script");
  expect((await requests[0]?.response())?.status()).toBe(200);

  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await expect(input).toHaveCount(0);
  await button.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await page.keyboard.type("needle");
  await expect(matches).toBeVisible();
  expect(requests.map((request) => request.url())).toHaveLength(1);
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

test("superseded delayed reads do not change the active query, counts, focus or scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(async () => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
      "/fixtures/aaa.md": "unrelated",
      "/fixtures/zeta.md": "old new new",
    });
    await window.__MD_EDITOR_E2E__!.openFolder();
  });
  await page.evaluate(async (modulePath) => {
    const adapter = await import(modulePath);
    const probe = window as unknown as { searchTestReads: number };
    probe.searchTestReads = 0;
    adapter.setWorkspaceSearchReaderOverride(
      async (_root: string, path: string, metadataOnly: boolean) => {
        if (metadataOnly) return { kind: "eligible", filePath: path };
        probe.searchTestReads++;
        const readNumber = probe.searchTestReads;
        await new Promise((resolve) => setTimeout(resolve, readNumber === 1 ? 800 : 30));
        return {
          kind: "read",
          document: { filePath: path, markdown: "old new new", version: "synthetic-version" },
        };
      },
    );
  }, "/src/desktop/file-adapter.ts");
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await expect(input).toBeFocused();
  await input.fill("old");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { searchTestReads: number }).searchTestReads),
    )
    .toBeGreaterThan(0);
  await input.fill("new");
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*2 处/ })).toBeVisible();
  const scroller = page.locator(".file-tree-scrollbar");
  const before = await scroller.evaluate((element) => element.scrollTop);
  await page.waitForTimeout(900);
  await expect(input).toHaveValue("new");
  await expect(input).toBeFocused();
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*2 处/ })).toBeVisible();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(before);
});
