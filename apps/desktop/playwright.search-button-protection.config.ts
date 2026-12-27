import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.workspace-search.config";

export default defineConfig({
  ...base,
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], locale: "zh-CN" } },
    { name: "webkit", use: { ...devices["Desktop Safari"], locale: "zh-CN" } },
  ],
});
