import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // 组件行为测试使用 `.tsx`（JSX 断言可读性更高）；纯逻辑测试保持 `.ts`。
    include: ["tests/**/*.test.{ts,tsx}"],
  },
});
