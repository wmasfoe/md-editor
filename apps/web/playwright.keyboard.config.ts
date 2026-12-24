import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/lib/keyboard-browser",
  use: { baseURL: "http://127.0.0.1:5189", browserName: "chromium" },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5189",
    port: 5189,
    reuseExistingServer: false,
  },
});
