import { defineConfig } from "@playwright/test";

/**
 * Web 设置弹窗的浏览器布局回归（与 `playwright.diagram.config.ts` 同构）：
 * 用 dev server 渲染真实 Tailwind 产物，避免额外引入与弹窗无关的 Web 样式。
 *
 * 用例位于 `tests/components/`（与 `src/components/` 镜像），因此既可由
 * `pnpm --filter @md-editor/web test:browser:settings` 单独跑，也会被
 * `playwright.diagram.config.ts` 的组件浏览器套件一并执行。
 */
export default defineConfig({
  testDir: "./tests/components",
  testMatch: "**/settings-modal-layout.spec.ts",
  outputDir: "./test-results/settings-e2e",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:5180/playground/",
    browserName: "chromium",
    locale: "zh-CN",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5180",
    url: "http://127.0.0.1:5180/playground/",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
  timeout: 60_000,
});
