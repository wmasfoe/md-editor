/**
 * @file settings-font-size-editor.spec.ts
 * @description 编辑区字号（原「所见即所得字号」）的端到端验收：即时生效、两种编辑模式、持久化。
 *
 * 三层证据：
 * - 设置页保存后，主编辑区 `.cm-scroller` 的 **computed font-size** 立即变成保存值；
 * - 叠加真实模式切换按钮后，源码模式与所见即所得模式解析到同一个字号变量；
 * - 跨窗口实时预览（设置窗口 → 主窗口）走的是同一条 `md-editor-app-editor-preview-changed` 通道：
 *   浏览器环境用同窗口 CustomEvent 承载（桌面端为 Tauri IPC），
 *   因此这里断言的是主窗口接收端 + 编辑器主题变量，而不是测试桩。
 *
 * 限制：浏览器模式无法驱动真实 Tauri 子窗口与 IPC，原生设置窗口→主窗口的跨进程预览只能由
 * 单元测试（apps/desktop/tests/editor-font-preview.test.ts）与上述接收端断言共同覆盖。
 */
import { expect, test, type Page } from "@playwright/test";

const SCROLLER = ".cm-md-editor .cm-scroller";
const PREVIEW_EVENT = "md-editor-app-editor-preview-changed";

async function openDocument(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__?.createNewDocument());
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}

async function scrollerFontSize(page: Page): Promise<string> {
  return page.evaluate((selector) => {
    const scroller = document.querySelector(selector);
    if (!scroller) throw new Error(`missing ${selector}`);
    return getComputedStyle(scroller).fontSize;
  }, SCROLLER);
}

async function dispatchPreview(page: Page, sequence: number, editor: unknown): Promise<void> {
  await page.evaluate(
    ({ eventName, detail }) => {
      window.dispatchEvent(new CustomEvent(eventName, { detail }));
    },
    { eventName: PREVIEW_EVENT, detail: { sessionId: "e2e-settings-preview", sequence, editor } },
  );
}

test.describe("editor font size: one setting for both modes", () => {
  test("S-FONT-2: 设置页保存后即时改变所见即所得字号，切到源码仍是同一字号，重开应用后保持", async ({
    page,
  }) => {
    await openDocument(page);
    await expect.poll(() => scrollerFontSize(page)).toBe("17px");
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "wysiwyg");

    // 文档栏齿轮打开设置（浏览器环境降级为内嵌设置页，保存走同一条 saveAppSettings 链路）。
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const spin = page.getByRole("spinbutton", { name: "字号" });
    await expect(spin).toHaveValue("17");
    await spin.fill("21");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "保存", exact: true }).click();

    // 保存后回到编辑器：新字号立即生效。
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    await expect.poll(() => scrollerFontSize(page)).toBe("21px");

    // 真实切换到源码模式：同一个字号设置继续生效。
    await page.getByRole("button", { name: "切换到源码" }).click();
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => scrollerFontSize(page)).toBe("21px");

    // 再切回所见即所得。
    await page.getByRole("button", { name: "切换到所见即所得" }).click();
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect.poll(() => scrollerFontSize(page)).toBe("21px");

    // 重新打开应用（reload）后再次新建文档：仍然使用已保存的 21px。
    await page.reload();
    await expect(page.locator("#welcome-title")).toBeVisible();
    await page.evaluate(() => window.__MD_EDITOR_E2E__?.createNewDocument());
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    await expect.poll(() => scrollerFontSize(page)).toBe("21px");

    // 标题层级按 em 继承：基准字号变化时 H1 仍保持 1.65 倍比例，不被钉死成固定 px。
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__?.replaceDocument(
        "# 字号比例\n\n正文段落",
        "/fixtures/font-size-ratio.md",
        "wysiwyg",
      ),
    );
    await expect.poll(() => page.locator(".cm-md-heading--level-1").count()).toBe(1);
    const scale = await page.evaluate(() => {
      const base = document.querySelector(".cm-md-editor .cm-scroller");
      const heading = document.querySelector(".cm-md-heading--level-1");
      if (!base || !heading) throw new Error("font scale targets are missing");
      return {
        base: Number.parseFloat(getComputedStyle(base).fontSize),
        heading: Number.parseFloat(getComputedStyle(heading).fontSize),
      };
    });
    expect(scale.base).toBe(21);
    expect(scale.heading / scale.base).toBeCloseTo(1.65, 2);
  });

  test("S-FONT-4: 旧版本已保存的字号（只含 editor.wysiwygFontSize）仍然生效", async ({ page }) => {
    // 模拟历史配置文件：旧设置只存了 editor.wysiwygFontSize，其它字段缺失。
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({ editor: { wysiwygFontSize: 19 } }),
      );
    });
    await page.goto("/");
    await expect(page.locator("#welcome-title")).toBeVisible();
    await page.evaluate(() => window.__MD_EDITOR_E2E__?.createNewDocument());
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    await expect.poll(() => scrollerFontSize(page)).toBe("19px");

    await page.getByRole("button", { name: "设置", exact: true }).click();
    await expect(page.getByRole("spinbutton", { name: "字号" })).toHaveValue("19");
  });

  test("S-FONT-3: 设置窗口的实时预览即时作用于两种模式，结束预览后回滚到已保存值", async ({
    page,
  }) => {
    await openDocument(page);
    await expect.poll(() => scrollerFontSize(page)).toBe("17px");

    // 预览进行中：所见即所得字号立即变成 20px。
    await dispatchPreview(page, 1, { wysiwygFontSize: 20 });
    await expect.poll(() => scrollerFontSize(page)).toBe("20px");

    // 预览期间切到源码模式：仍然是 20px（同一条 --theme-editor-font-size）。
    await page.getByRole("button", { name: "切换到源码" }).click();
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => scrollerFontSize(page)).toBe("20px");

    // 取消设置（预览会话结束）：回滚到已保存的 17px，模式不变。
    await dispatchPreview(page, 2, null);
    await expect.poll(() => scrollerFontSize(page)).toBe("17px");
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-editor-mode", "source");

    await page.getByRole("button", { name: "切换到所见即所得" }).click();
    await expect.poll(() => scrollerFontSize(page)).toBe("17px");
  });
});
