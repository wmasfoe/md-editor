import { defineConfig } from "@playwright/test";

const port = process.env.UTOOLS_BROWSER_PORT ?? "5182";
const baseURL = `http://127.0.0.1:${port}/`;

/**
 * uTools 设置与快捷键浏览器实测：用 dev server 渲染真实应用。
 * 与 Web/Desktop 的 Playwright 配置同构，只收集 Playwright spec，避免误收集 Vitest 单测。
 */
export default defineConfig({
  testDir: "./tests",
  testMatch: ["**/settings-progressive-disclosure.e2e.ts", "**/paste-back-composition.e2e.ts"],
  outputDir: "./test-results/settings-e2e",
  workers: 1,
  use: {
    baseURL,
    browserName: "chromium",
    locale: "zh-CN",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  timeout: 60_000,
});
