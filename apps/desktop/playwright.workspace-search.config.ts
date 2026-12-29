import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// An isolated port prevents the fixture test from reusing another workspace's server.
const port = Number(process.env.INK_SEARCH_E2E_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("Set INK_SEARCH_E2E_PORT to an available local port");
}

export default defineConfig({
  ...base,
  use: { ...base.use, baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `pnpm exec vite --mode e2e --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
