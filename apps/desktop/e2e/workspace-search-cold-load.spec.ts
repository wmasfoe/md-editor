import { expect, test, type Page, type Request } from "@playwright/test";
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
