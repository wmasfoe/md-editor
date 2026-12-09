import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/components",
  // 该目录同时存放 Vitest 单测（`*.test.ts`），而 Playwright 默认 testMatch 会把
  // `*.test.*` 也收进来：一旦命中就直接 import `vitest`，配置阶段即报
  // "Vitest failed to access its internal state" 并让整条 diagram E2E 失败。
  // 与 `playwright.settings.config.ts` 的做法对齐，只跑真正由 Playwright 编写的 spec。
  testMatch: "**/*.spec.ts",
  outputDir: "./test-results/diagram-e2e",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5174/playground/",
    browserName: "chromium",
    locale: "zh-CN",
    acceptDownloads: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5174",
    url: "http://127.0.0.1:5174/playground/",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  timeout: 60_000,
});
