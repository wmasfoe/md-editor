/**
 * @fileoverview 桌面端「字体设置 → WebFont 挂载」接线守护。
 *
 * 这条链路没有声明式断言点（effect 里调的是副作用函数），且挂载整个编辑器组件
 * 需要一大圈 Tauri / runtime mock，因此在源码层面锁住这三件事：
 * 1. 解析后的正文/代码字体栈必须交给 `ensureWebFontsForFontStacks` 按需挂 `@font-face`；
 * 2. 同一份解析结果必须继续走官方 theme 通道（`--theme-font` / `--theme-mono-font`）；
 * 3. 解析结果要在 effect 依赖里，字体设置一改就重新挂载。
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const desktopCodeMirrorSource = readFileSync(
  new URL("../src/components/DesktopCodeMirrorEditor.tsx", import.meta.url),
  "utf8",
);

describe("desktop webfont wiring", () => {
  it("把解析后的字体栈交给 WebFont 加载器按需挂载", () => {
    expect(desktopCodeMirrorSource).toContain(
      "ensureWebFontsForFontStacks([proseFontFamily, codeFontFamily])",
    );
    expect(desktopCodeMirrorSource).toContain("}, [proseFontFamily, codeFontFamily]);");
  });

  it("同一份解析结果继续走官方 theme 通道", () => {
    expect(desktopCodeMirrorSource).toContain(
      "resolveProseFontStack(settings.editor.proseFontFamily)",
    );
    expect(desktopCodeMirrorSource).toContain(
      "resolveCodeFontStack(settings.editor.codeFontFamily)",
    );
    expect(desktopCodeMirrorSource).toMatch(/proseFontFamily,\s*\n\s*codeFontFamily,\s*\n\s*\},/u);
  });
});
