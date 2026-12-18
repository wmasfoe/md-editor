import { defineConfig, devices } from "@playwright/test";

/**
 * 表格单元格竖线转义保真专项的隔离浏览器配置。
 *
 * 用 `TABLE_CELL_PIPE_E2E_PORT` 指定独立空闲端口（默认 4327），避免与其它并行 lane
 * 的 dev server / Playwright 实例抢占 4173；同一配置下分别跑 chromium 与 webkit，
 * 覆盖两个 contenteditable 引擎的输入归一化差异。
 *
 * 复验：
 *   TABLE_CELL_PIPE_E2E_PORT=<free-port> pnpm --filter @md-editor/desktop exec playwright test \
 *     --config playwright.table-cell-pipe.config.ts
 */
const PORT = Number(process.env.TABLE_CELL_PIPE_E2E_PORT ?? 4327);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/table-cell-pipe-preservation.spec.ts",
  outputDir: "./test-results/playwright-table-cell-pipe",
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 60_000 },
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
