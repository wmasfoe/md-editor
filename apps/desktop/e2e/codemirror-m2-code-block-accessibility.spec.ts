import { expect, test, type Page } from "@playwright/test";

import { MOD_KEY } from "./editor-e2e-helpers";

const ACCESSIBILITY_FIXTURE = [
  "Before",
  "",
  "```ts meta=1",
  "const wrapped = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz';",
  "const second = 2;",
  "```",
  "",
  "After",
  "",
].join("\n");

async function openCodeBlock(page: Page): Promise<void> {
  await page.goto("/?surface=codemirror-editor");
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await page.evaluate((markdown) => {
    window.__CODEMIRROR_EDITOR_E2E__?.replaceDocument(markdown, "wysiwyg");
    window.__CODEMIRROR_EDITOR_E2E__?.setCodeBlockLineNumbers(true);
  }, ACCESSIBILITY_FIXTURE);
  await expect(page.getByRole("toolbar", { name: "fenced code block actions" })).toHaveCount(1);
}

test.describe("CodeMirror M2 code-block accessibility", () => {
  test("M2C-A01/A05 exposes keyboard-reachable actions without fence syntax", async ({ page }) => {
    await page.setViewportSize({ width: 620, height: 520 });
    await openCodeBlock(page);

    const toolbar = page.getByRole("toolbar", { name: "fenced code block actions" });
    const language = page.getByRole("combobox", { name: "Code language" });
    const select = page.getByRole("button", { name: "Select code block body" });
    const copy = page.getByRole("button", { name: "Copy code block body" });
    const status = toolbar.getByRole("status");

    await expect(language).toHaveValue("typescript");
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expect(
      page.locator('.cm-md-code-structural-line-hidden[aria-hidden="true"]'),
    ).toHaveCount(2);
    await expect(page.locator(".cm-content")).not.toContainText("```ts meta=1");

    // **需求变更（属主决策，2026-09-25）**：不考虑纯键盘用户 —— 侧栏/键位已有快捷键，
    // 不需要"把焦点从内容交给控件"。Tab 由编辑器内容消费（行级缩进），焦点必须留在内容区。
    // 因此本用例不再断言"Tab 依次聚焦语言/选择/复制按钮"，改为：
    //   ① Tab 后焦点仍在内容区（新契约）；
    //   ② 控件仍具备正确的可访问性语义（role/name/value）且**在被聚焦后**可正常操作。
    await page.keyboard.press("Tab");
    await expect(page.locator(".cm-content"), "Tab 后焦点必须仍在内容区").toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator(".cm-content"), "再按一次仍须留在内容区").toBeFocused();
    await page.keyboard.press(`${MOD_KEY}+z`); // 撤销上一步缩进，保持夹具文本不变

    await expect(language).toHaveValue("typescript");
    await expect(select).toHaveAccessibleName(/select code block body/iu);
    await expect(copy).toHaveAccessibleName(/copy code block body/iu);
    await language.click();
    await expect(language, "控件被聚焦后仍是可操作的真实控件").toBeFocused();

    const markdown = await page.evaluate(
      () => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics().renderer?.markdown,
    );
    expect(markdown).toBe(ACCESSIBILITY_FIXTURE);
  });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`M2C-A02-A04 keeps ${colorScheme} line numbers legible and chrome clear`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 480, height: 520 });
      await openCodeBlock(page);

      const wrapped = page.locator(".cm-md-code-line-numbered").first();
      await wrapped.click();
      const geometry = await page.locator(".cm-editor").evaluate((editor) => {
        const toolbar = editor.querySelector<HTMLElement>(".cm-md-code-toolbar");
        const firstBodyLine = editor.querySelector<HTMLElement>(".cm-md-code-line-numbered");
        const scroller = editor.querySelector<HTMLElement>(".cm-scroller");
        if (!toolbar || !firstBodyLine || !scroller) {
          throw new Error("Code-block visual geometry is unavailable.");
        }
        const walker = document.createTreeWalker(firstBodyLine, NodeFilter.SHOW_TEXT);
        let firstText: Text | null = null;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent?.trim()) {
            firstText = node as Text;
            break;
          }
        }
        if (!firstText) {
          throw new Error("Code-block text geometry is unavailable.");
        }

        const pseudo = getComputedStyle(firstBodyLine, "::before");
        const root = getComputedStyle(document.documentElement);
        // 计算值可能是 color-mix() 解析出的 oklab(...)，无法直接按 rgb() 解析：
        // 让浏览器自己把任意颜色写法落成 sRGB 字节（1×1 canvas + getImageData）。
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate 只序列化回调自身源码
        const resolveSrgb = (color: string): [number, number, number] => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("2D canvas is unavailable.");
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
          return [red ?? 0, green ?? 0, blue ?? 0];
        };
        const bodyRect = firstBodyLine.getBoundingClientRect();
        const firstGlyph = document.createRange();
        firstGlyph.setStart(firstText, 0);
        firstGlyph.setEnd(firstText, 1);
        return {
          toolbarBottom: toolbar.getBoundingClientRect().bottom,
          bodyTop: bodyRect.top,
          bodyHeight: bodyRect.height,
          lineHeight: Number.parseFloat(getComputedStyle(firstBodyLine).lineHeight),
          borderLeftWidth: Number.parseFloat(getComputedStyle(firstBodyLine).borderLeftWidth),
          borderRightWidth: Number.parseFloat(getComputedStyle(firstBodyLine).borderRightWidth),
          lineBackgroundRgb: resolveSrgb(getComputedStyle(firstBodyLine).backgroundColor),
          canvasBackgroundRgb: resolveSrgb(root.getPropertyValue("--theme-bg").trim()),
          outlineWidth: Number.parseFloat(getComputedStyle(firstBodyLine).outlineWidth),
          numberContent: pseudo.content,
          numberColor: pseudo.color,
          numberRight:
            bodyRect.left +
            Number.parseFloat(pseudo.insetInlineStart) +
            Number.parseFloat(pseudo.width),
          firstTokenLeft: firstGlyph.getBoundingClientRect().left,
          backgroundColor: root.getPropertyValue("--theme-bg").trim(),
          horizontalOverflow: scroller.scrollWidth > scroller.clientWidth + 1,
        };
      });

      expect(geometry.toolbarBottom).toBeLessThanOrEqual(geometry.bodyTop + 1);
      expect(geometry.bodyHeight).toBeGreaterThan(geometry.lineHeight);
      // 代码块卡片无四周硬边框（DESIGN.md §6 / 终版原型 v4）：边界只由纸面色阶块表达。
      // 这条用例的原意是「行号可读、卡片边界可辨」，因此把旧设计里「必须有 1px 左硬边」的
      // 代理判据换成等价判据：左右无边框 + 代码行底色与画布底色明确可区分。
      expect(geometry.borderLeftWidth).toBe(0);
      expect(geometry.borderRightWidth).toBe(0);
      const [lineRed, lineGreen, lineBlue] = geometry.lineBackgroundRgb;
      const [canvasRed, canvasGreen, canvasBlue] = geometry.canvasBackgroundRgb;
      const maxChannelDelta = Math.max(
        Math.abs(lineRed - canvasRed),
        Math.abs(lineGreen - canvasGreen),
        Math.abs(lineBlue - canvasBlue),
      );
      expect(maxChannelDelta).toBeGreaterThanOrEqual(4);
      expect(geometry.outlineWidth).toBe(0);
      expect(geometry.numberContent).toBe('"1"');
      expect(geometry.numberRight).toBeLessThanOrEqual(geometry.firstTokenLeft);
      expect(geometry.horizontalOverflow).toBe(false);
      expect(contrastRatio(geometry.numberColor, geometry.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  }
});

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(parseColor(foreground));
  const backgroundLuminance = relativeLuminance(parseColor(background));
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseColor(color: string): readonly [number, number, number] {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  if (hex) {
    return [
      Number.parseInt(hex[1]!, 16),
      Number.parseInt(hex[2]!, 16),
      Number.parseInt(hex[3]!, 16),
    ];
  }
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color);
  if (!rgb) {
    throw new Error(`Unsupported computed color: ${color}`);
  }
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

function relativeLuminance(color: readonly [number, number, number]): number {
  const [red, green, blue] = color.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}
