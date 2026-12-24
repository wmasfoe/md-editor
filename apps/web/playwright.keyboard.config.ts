import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/lib/keyboard-browser",
  // Playwright 运行前会清空默认的 `test-results` 根目录；diagram 套件把产物写在
  // `test-results/diagram-e2e`，共用根目录会在本套件启动时把它的失败诊断一起删掉。
  outputDir: "./test-results/keyboard-e2e",
  use: { baseURL: "http://127.0.0.1:5189", browserName: "chromium" },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5189",
    port: 5189,
    reuseExistingServer: false,
  },
});
