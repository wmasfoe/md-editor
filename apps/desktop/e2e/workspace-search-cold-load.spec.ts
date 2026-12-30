import { expect, test, type Page, type Request } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import { openSyntheticApp } from "./workspace-search-e2e-helpers";

test.setTimeout(120_000);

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
  // Keep HTTP caching enabled. This assumes the current browsers can coalesce concurrent imports
  // of the same URL. Observe script responses and count every matching request, including query
  // variants. The observation cannot identify the cache layer or count module evaluations.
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
  const response = await requests[0]?.response();
  expect(response?.status()).toBe(200);
  // Playwright returns null once the response body finishes without an error.
  expect(await response?.finished()).toBeNull();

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

for (const mode of ["light", "dark"] as const) {
  test(`cold search recovers from a failed module request in ${mode}`, async ({
    page,
    baseURL,
  }, testInfo) => {
    const pageErrors: Error[] = [];
    page.on("pageerror", (error) => pageErrors.push(error));
    await page.addInitScript(
      (theme) =>
        localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode: theme } })),
      mode,
    );
    let requests = 0;
    await page.route(workspaceSearchBundleMatcher(baseURL), async (route) => {
      if (++requests === 1) await route.abort();
      else await route.continue();
    });

    const { button, input, matches } = await openColdSearchWorkspace(page);
    const resizer = page.getByRole("separator", { name: "调整侧栏宽度" });
    const bounds = await resizer.boundingBox();
    if (!bounds) throw new Error("Sidebar resizer unavailable");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(220, bounds.y + bounds.height / 2);
    await page.mouse.up();

    await button.click();
    await expect(input).toBeFocused();
    await input.fill("needle");
    const failure = page.getByRole("status").filter({ hasText: /^搜索失败$/u });
    const retry = page.getByRole("button", { name: "重试", exact: true });
    await expect(failure).toBeVisible();
    await expect(input).toBeFocused();
    await expect(matches).toHaveCount(0);
    expect(requests).toBe(1);

    await page.screenshot({ path: testInfo.outputPath(`search-failure-1280-${mode}.png`) });
    const sidebar = page.locator("[data-sidebar-surface]");
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(sidebar).toHaveAttribute("aria-hidden", "true");
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    await expect(failure).toBeVisible();
    expect(await sidebar.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await sidebar.evaluate((node) => node.getBoundingClientRect().width)).toBe(220);
    for (const text of [failure, retry]) {
      const contrast = await text.evaluate((element) => {
        const surface = element.closest("[data-sidebar-surface]");
        if (!surface) throw new Error("Search feedback is outside the sidebar");
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
        const luminance = (rgb: string) => {
          const weights = [0.2126, 0.7152, 0.0722];
          const channels =
            rgb
              .match(/[\d.]+/gu)
              ?.slice(0, 3)
              .map(Number) ?? [];
          return channels.reduce((total, channel, index) => {
            const value = channel / 255;
            const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            return total + weights[index]! * linear;
          }, 0);
        };
        const fg = luminance(getComputedStyle(element).color);
        const bg = luminance(getComputedStyle(surface).backgroundColor);
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
    await page.screenshot({ path: testInfo.outputPath(`search-failure-760-${mode}.png`) });

    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toHaveCount(0);
    await expect(failure).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    await expect(matches).toBeVisible();
    expect(requests).toBe(2);
    expect(pageErrors).toEqual([]);
  });
}
