import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: "node",
      globals: true,
      // 组件测试用 `.tsx`（JSX 断言可读性更高）；纯逻辑测试仍保持 `.ts`。
      include: ["tests/**/*.test.{ts,tsx}"],
    },
  }),
);
