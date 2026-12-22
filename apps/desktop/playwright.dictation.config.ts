import { defineConfig, devices } from "@playwright/test";

/**
 * Focused Chromium + WebKit config for macOS dictation integration tests.
 * Keeps the existing desktop e2e suite on Chromium only while this feature
 * exercises both engines' pointer/keyboard behavior.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: /macos-dictation\.spec\.ts/u,
  outputDir: "./test-results/playwright-dictation",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "line" : "list",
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
