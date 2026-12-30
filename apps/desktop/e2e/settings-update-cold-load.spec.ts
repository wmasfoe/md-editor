import { expect, test, type Page } from "@playwright/test";

const aiPath = "**/src/components/settings/AiSettingsPanel.tsx*";
const stylePath = "**/src/components/settings/style-learning/StyleLearningSettings.tsx*";
const noticePath = "**/src/components/updates/UpdateNoticeDialog.tsx*";

async function failFirstRequest(page: Page, pattern: string) {
  let requests = 0;
  await page.route(pattern, async (route) => {
    if (++requests === 1) await route.abort();
    else await route.continue();
  });
  return () => requests;
}

for (const theme of ["light", "dark"] as const) {
  test(`settings defer AI, MCP, and style controls and retry cold failures in ${theme}`, async ({
    page,
  }, testInfo) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    const loadDiagnostics: string[] = [];
    page.on("console", (message) => {
      if (message.text().startsWith("[desktop] On-demand surface load failed")) {
        loadDiagnostics.push(message.text());
      }
    });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 760, height: 520 });
    const aiRequests = await failFirstRequest(page, aiPath);
    const styleRequests = await failFirstRequest(page, stylePath);
    await page.goto("/?window=settings");
    const editorTab = page.getByRole("tab", { name: "编辑器", exact: true });
    const aiTab = page.getByRole("tab", { name: "AI", exact: true });
    const failed = page.getByRole("status").filter({ hasText: /^加载失败$/u });
    const retry = page.getByRole("button", { name: "重试", exact: true });
    const panel = page.getByRole("tabpanel");
    await expect(editorTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: "排版", exact: true })).toBeVisible();
    expect(aiRequests()).toBe(0);
    expect(styleRequests()).toBe(0);

    await aiTab.click();
    await expect(failed).toBeVisible();
    await expect(aiTab).toBeFocused();
    expect(aiRequests()).toBe(1);
    await expect(page.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
    await page.screenshot({ path: testInfo.outputPath(`settings-failed-${theme}.png`) });

    await retry.press("Enter");
    await expect(panel).toBeFocused();
    await expect(page.getByRole("heading", { name: "AI 设置", exact: true })).toBeVisible();
    expect(aiRequests()).toBe(2);
    expect(styleRequests()).toBe(0);
    const mcp = page.getByTestId("mcp-bridge-toggle");
    await mcp.check();
    await page.getByTestId("ai-local-toggle").check();
    await expect(failed).toBeVisible();
    expect(styleRequests()).toBe(1);
    await expect(mcp).toBeChecked();
    await retry.click();
    await expect(page.getByTestId("ai-style-learning-toggle")).toBeVisible();
    expect(styleRequests()).toBe(2);
    await editorTab.click();
    await aiTab.click();
    await expect(mcp).toBeChecked();
    await expect(page.getByTestId("ai-style-learning-toggle")).toBeVisible();
    expect(aiRequests()).toBe(2);
    expect(styleRequests()).toBe(2);
    expect(loadDiagnostics).toEqual(
      Array<string>(2).fill("[desktop] On-demand surface load failed"),
    );
    expect(errors).toEqual([]);
  });
}

test("a settings target waits for the cold AI tab before scrolling to the runtime", async ({
  page,
}) => {
  const { promise: release, resolve: allowLoad } = Promise.withResolvers<void>();
  await page.route(aiPath, async (route) => {
    await release;
    await route.continue();
  });
  await page.addInitScript(() => {
    localStorage.setItem("md-editor:settings-target", "ai-runtime");
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (this.id === "local-ai-runtime-card") this.setAttribute("data-scrolled-to", "");
      scrollIntoView.call(this, options);
    };
  });

  try {
    await page.goto("/?window=settings");
    await expect(page.getByRole("tab", { name: "AI", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("status").filter({ hasText: /^加载中/u })).toBeVisible();
    // Outlast the old bounded scroll polling while the first import is still blocked.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 24; frame++) await new Promise(requestAnimationFrame);
    });
    allowLoad();
    await expect(page.locator("#local-ai-runtime-card")).toHaveAttribute("data-scrolled-to", "");
  } finally {
    allowLoad();
  }
});

for (const failFirst of [false, true]) {
  test(`update notice ${failFirst ? "recovers after a failed import" : "loads only with release notes"}`, async ({
    page,
  }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    let requests = 0;
    await page.route(noticePath, async (route) => {
      if (++requests === 1 && failFirst) await route.abort();
      else await route.continue();
    });
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
    const opener = page.getByRole("button", { name: "新建文档", exact: true }).first();
    await opener.focus();
    expect(requests).toBe(0);

    const showRelease = () =>
      page.evaluate(() =>
        window.__MD_EDITOR_E2E__!.setUpdateStatusOverride({
          currentVersion: "0.26.0",
          latestVersion: "0.27.0",
          releaseNotes: "## 0.27.0\n- Cold release notes",
          state: "available",
        }),
      );
    await showRelease();
    const dialog = page.getByRole("dialog", { name: "发现新版本 0.27.0" });
    if (failFirst) {
      await expect(dialog.getByText("加载失败", { exact: true })).toBeVisible();
      const retry = dialog.getByRole("button", { name: "重试", exact: true });
      await expect(retry).toBeFocused();
      expect(requests).toBe(1);
      await retry.click();
    }
    await expect(dialog.getByText("Cold release notes", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "立即更新" })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "跳过此版本" })).toBeVisible();
    expect(requests).toBe(failFirst ? 2 : 1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    await showRelease();
    await expect(dialog).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
