import { defineConfig } from "@playwright/test";

/**
 * uTools 设置弹窗渐进披露浏览器实测：用 dev server 渲染真实 Tailwind 产物。
 * 与 Web/Desktop 的 Playwright 配置同构，只收集 Playwright spec，避免误收集 Vitest 单测。
 */
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/settings-progressive-disclosure.e2e.ts",
  outputDir: "./test-results/settings-e2e",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5182/",
    browserName: "chromium",
    locale: "zh-CN",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5182",
    url: "http://127.0.0.1:5182/",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  timeout: 60_000,
});
