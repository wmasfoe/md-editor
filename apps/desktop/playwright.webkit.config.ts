import { defineConfig, devices } from "@playwright/test";

/**
 * WebKit 保真配置（**本地/按需**运行，不是默认 CI 门禁）。
 *
 * 桌面壳在 macOS/Linux 上跑的是系统 WebView（WKWebView / WebKitGTK），而默认的
 * `playwright.config.ts` 只装 Chromium（CI 也只 `playwright install chromium`）。
 * 表格单元格换行这类**跟浏览器 contenteditable 归一化行为强相关**的改动，
 * 必须在 WebKit 上再用真实键盘验一遍，否则「Chromium 通过」会掩盖 WebKit 回退路径
 * （`contenteditable="true"` 而不是 `plaintext-only`）的差异。
 *
 * 用法（先 `pnpm --filter @md-editor/desktop exec playwright install webkit`）：
 *
 * ```bash
 * pnpm --filter @md-editor/desktop exec playwright test \
 *   --config playwright.webkit.config.ts
 * ```
 */
export default defineConfig({
  testDir: "./e2e",
  // 只跑与本次契约直接相关的 spec，避免把 Chromium 专属假设（剪贴板/拖拽几何）
  // 带进 WebKit 造成与主题无关的噪音。
  testMatch: "**/table-cell-line-break.spec.ts",
  outputDir: "./test-results/playwright-webkit",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: "line",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "zh-CN",
  },
  projects: [
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], locale: "zh-CN" },
    },
  ],
  webServer: {
    command: "pnpm --filter @md-editor/desktop dev:e2e",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
