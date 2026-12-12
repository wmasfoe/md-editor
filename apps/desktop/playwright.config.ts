import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results/playwright",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  // CI 默认重试 1 次以吸收已知 flaky；release 流程通过 PLAYWRIGHT_RETRIES=0 严格单次。
  retries: process.env.CI ? Number(process.env.PLAYWRIGHT_RETRIES ?? 1) : 0,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "line",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "zh-CN",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], locale: "zh-CN" },
    },
    // 跨引擎核对：CI 只安装 chromium（见 `.github/workflows/build-desktop.yml`），
    // 默认不跑 WebKit，避免给每个 shard 加一次浏览器下载。
    // 需要时：`PLAYWRIGHT_WEBKIT=1 pnpm --filter @md-editor/desktop exec playwright test prose-hard-break`。
    ...(process.env.PLAYWRIGHT_WEBKIT
      ? [
          {
            name: "webkit",
            // 只跑输入语义专项，不把既有 chromium-only spec 拉进 WebKit。
            testMatch: /prose-hard-break\.spec\.ts/,
            use: { ...devices["Desktop Safari"], locale: "zh-CN" },
          },
        ]
      : []),
  ],
  webServer: {
    command: "pnpm --filter @md-editor/desktop dev:e2e",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
