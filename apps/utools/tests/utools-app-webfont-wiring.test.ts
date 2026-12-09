/**
 * @fileoverview uTools 端「字体设置 → WebFont 挂载」接线守护（与桌面端同构）。
 *
 * 这条链路没有声明式断言点（effect 里调的是副作用函数），渲染整个应用容器需要
 * uTools runtime + 文件系统一大圈 mock，因此在源码层面锁住三件事：
 * 1. 解析后的正文/代码字体栈必须交给 `ensureWebFontsForFontStacks` 按需挂 `@font-face`；
 * 2. 同一份解析结果必须继续走官方 theme 通道（`--theme-font` / `--theme-mono-font`）；
 * 3. 解析结果要在 effect 依赖里，字体设置一改就重新挂载。
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const utoolsAppSource = readFileSync(
  new URL("../src/components/UtoolsApp.tsx", import.meta.url),
  "utf8",
);

describe("uTools webfont wiring", () => {
  it("把解析后的字体栈交给 WebFont 加载器按需挂载", () => {
    expect(utoolsAppSource).toContain(
      "ensureWebFontsForFontStacks([proseFontFamily, codeFontFamily])",
    );
    expect(utoolsAppSource).toContain("}, [proseFontFamily, codeFontFamily]);");
  });

  it("同一份解析结果继续走官方 theme 通道", () => {
    expect(utoolsAppSource).toContain("resolveProseFontStack(settings.proseFontFamily)");
    expect(utoolsAppSource).toContain("resolveCodeFontStack(settings.codeFontFamily)");
    expect(utoolsAppSource).toMatch(/proseFontFamily,\s*\n\s*codeFontFamily,\s*\n\s*\},/u);
  });
});
