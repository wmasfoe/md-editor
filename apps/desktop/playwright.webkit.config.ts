import { defineConfig, devices } from "@playwright/test";

/**
 * Bounded Chromium + WebKit config for the cross-engine editing regressions
 * (hard-break Enter, no-space blockquote input/save, table cell line breaks/undo/rectangular
 * paste, IME composition end, Callout property pointer saves and history, task-checkbox
 * pointer/focus/undo viewport regressions), plus the
 * lazy continuation quote spec.
 *
 * Keeps the existing desktop Chromium suite sharding in playwright.config.ts untouched;
 * CI runs the bounded WebKit project once per PR.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: [
    /wysiwyg-cross-engine\.spec\.ts$/u,
    /wysiwyg-blockquote-lazy-continuation\.spec\.ts$/u,
    /codemirror-task-checkbox\.spec\.ts$/u,
    /footnote-preview\.spec\.ts$/u,
    /codemirror-react-suggestion-language\.spec\.ts$/u,
    /codemirror-mermaid-host-viewer\.spec\.ts$/u,
    /codemirror-m4-mdx\.spec\.ts$/u,
    /codemirror-syntax-plugin-translator\.spec\.ts$/u,
    /mermaid-export-readability\.spec\.ts$/u,
    "**/workspace-search-input.spec.ts",
    /workspace-text-search\.spec\.ts$/u,
    "**/workspace-search-cold-load.spec.ts",
    "**/workspace-search-reverify-focus.spec.ts",
  ],
  outputDir: "./test-results/playwright-webkit",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "line",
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
