import { defineConfig, devices } from "@playwright/test";

/**
 * 本 lane 专用（GFM 表格行内格式 + 有序列表编号）的隔离浏览器配置。
 *
 * 用独立端口（4318）避免与其它并行 lane 的 dev server / Playwright 实例抢占 4173；
 * 同一配置下分别跑 chromium 与 webkit，验证表格单元格 contenteditable 归一化差异
 * （WebKit 走 `contenteditable="true"` 回退路径）。
 *
 * 复验：
 *   pnpm --filter @md-editor/desktop exec playwright test \
 *     --config playwright.gfm-table-inline.config.ts
 */
const PORT = Number(process.env.GFM_TABLE_E2E_PORT ?? 4318);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/gfm-table-inline-and-ordered-list.spec.ts",
  outputDir: "./test-results/playwright-gfm-table-inline",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "line",
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "zh-CN",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], locale: "zh-CN" },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], locale: "zh-CN" },
    },
  ],
  webServer: {
    command: `pnpm --filter @md-editor/desktop exec vite --mode e2e --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
