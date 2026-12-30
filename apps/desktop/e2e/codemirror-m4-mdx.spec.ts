import { expect, test, type Page } from "@playwright/test";

const CALLOUT_MARKDOWN = [
  '<Callout type="info" title="提示">',
  "body content",
  "</Callout>",
  "",
].join("\n");

const UNKNOWN_MARKDOWN = ["<Unknown>raw</Unknown>", ""].join("\n");

const SCRIPT_SMUGGLE_MARKDOWN = ["<Callout>body</Callout><script>alert(1)</script>", ""].join("\n");
const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";

async function openHarness(page: Page): Promise<void> {
  await page.goto("/?surface=codemirror-editor&mdx=1");
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.getDiagnostics()))
    .toMatchObject({ rendererAccess: "available", cmEditorCount: 1 });
}

async function diagnostics(page: Page) {
  return page.evaluate(() => {
    const harness = window.__CODEMIRROR_EDITOR_E2E__;
    if (!harness) throw new Error("CodeMirror editor harness is unavailable.");
    return harness.getDiagnostics();
  });
}

async function replaceDocument(page: Page, markdown: string): Promise<void> {
  await page.evaluate((nextMarkdown) => {
    window.__CODEMIRROR_EDITOR_E2E__?.replaceDocument(nextMarkdown, "wysiwyg");
  }, markdown);
  await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(markdown);
}

test.describe("CodeMirror M4 MDX projection", () => {
  test("M5-E01: renders a registered Callout component as a widget", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, CALLOUT_MARKDOWN);

    const widget = page.locator(".cm-md-mdx-widget");
    await expect(widget).toHaveCount(1);
    await expect(widget.locator("strong")).toHaveText("Callout");
    await expect(widget.locator(".cm-md-property__value")).toHaveText(["info", "提示"]);
    // children 以纯文本预览,不解析为 HTML
    await expect(widget.locator("pre")).toContainText("body content");
    // 源码保留:切换 source 模式可见原始 MDX
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("source"));
    await expect(page.locator(".cm-content")).toContainText("<Callout");
  });

  test("M5-E02: unknown component shows a placeholder without executing", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, UNKNOWN_MARKDOWN);

    const widget = page.locator(".cm-md-mdx-widget");
    await expect(widget).toHaveCount(1);
    await expect(widget.locator("strong")).toHaveText("Unknown");
    await expect(widget.locator(".cm-md-mdx-widget__badge")).toHaveText("未注册组件");
  });

  test("M5-E03: atomically selects and deletes the component block, undo restores", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, CALLOUT_MARKDOWN);

    // 点击组件块触发原子选中(与 HTML/table widget 同语义,跨平台可靠)
    const widget = page.locator(".cm-md-mdx-widget");
    await widget.locator(".cm-md-mdx-widget__header").click();
    await expect(widget).toHaveAttribute("aria-selected", "true");
    // 慢环境(并行 worker/CI)下等待 selection 完全生效再删除,避免 Backspace 落空
    await page.waitForTimeout(100);
    await page.keyboard.press("Backspace");
    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown)
      .not.toContain("Callout");

    await page.keyboard.press(UNDO_KEY);
    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown)
      .toContain("<Callout");
  });

  test("M5-E04: script smuggling does not produce a component widget", async ({ page }) => {
    await openHarness(page);
    await replaceDocument(page, SCRIPT_SMUGGLE_MARKDOWN);

    // 只有 Callout 是组件;script 小写标签走 HTML 路径(不产生 mdx widget)
    const widgets = page.locator(".cm-md-mdx-widget");
    await expect(widgets).toHaveCount(1);
    await expect(widgets.first().locator("strong")).toHaveText("Callout");
  });

  test("M5-E05: editing children in source mode round-trips back to the widget", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, CALLOUT_MARKDOWN);

    await page.evaluate(
      ([length]) => {
        window.__CODEMIRROR_EDITOR_E2E__?.setMode("source");
        // 程序化全选(跨平台可靠,替代 Control+A 在 macOS 上的映射差异)
        window.__CODEMIRROR_EDITOR_E2E__?.setSelection(0, length);
      },
      [CALLOUT_MARKDOWN.length],
    );
    await page.keyboard.insertText('<Callout type="info">\n新内容\n</Callout>');
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__?.setMode("wysiwyg"));

    await expect(page.locator(".cm-md-mdx-widget")).toHaveCount(1);
    await expect(page.locator(".cm-md-mdx-widget pre")).toContainText("新内容");
  });

  test("keeps editor history on the saved button and native draft history in the input", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, CALLOUT_MARKDOWN);
    const property = page.locator('.cm-md-mdx-widget [data-property-key="title"]');
    const trigger = property.locator(".cm-md-property__value");
    const input = property.getByRole("textbox");
    const type = page.locator(
      '.cm-md-mdx-widget [data-property-key="type"] .cm-md-property__value',
    );
    const editor = page.locator(".cm-content");
    await expect(type).toHaveAttribute("tabindex", "-1");
    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setSelection(0, 0));
    await page.keyboard.press("Alt+Enter");
    await expect(type).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(editor).toBeFocused();
    await page.keyboard.press("Alt+Enter");
    await page.keyboard.press("Tab");
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    await page.keyboard.press("Alt+Enter");
    await expect(type).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(type).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await input.fill("Discarded draft");
    await input.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText("提示");

    await page.keyboard.press("Enter");
    await input.fill('A "quote" & detail');
    await input.press("Enter");
    const edited = CALLOUT_MARKDOWN.replace("提示", "A &quot;quote&quot; &amp; detail");
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(edited);
    await expect(trigger).toHaveText('A "quote" & detail');
    await expect(trigger).toBeFocused();

    await page.keyboard.press(UNDO_KEY);
    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown)
      .toBe(CALLOUT_MARKDOWN);
    await expect(trigger).toBeFocused();
    await page.keyboard.press(REDO_KEY);
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(edited);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(input).toHaveValue('A "quote" & detail');
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("!");
    await expect(input).toHaveValue('A "quote" & detail!');
    await page.keyboard.press(UNDO_KEY);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('A "quote" & detail');
    expect((await diagnostics(page)).renderer?.markdown).toBe(edited);
  });

  test("saves and cancels drafts with pointer activation and outside focus", async ({ page }) => {
    await openHarness(page);
    const source = `${CALLOUT_MARKDOWN}\nOutside paragraph`;
    await replaceDocument(page, source);
    const property = page.locator('.cm-md-mdx-widget [data-property-key="title"]');
    const trigger = property.locator(".cm-md-property__value");
    const input = property.getByRole("textbox");
    await trigger.click();
    await expect(input).toBeFocused();
    await input.fill("Discard with Cancel");
    await property.getByRole("button", { name: /^(Cancel|取消)$/u }).click();
    await expect(trigger).toBeFocused();
    await expect(input).toBeHidden();
    expect((await diagnostics(page)).renderer?.markdown).toBe(source);

    await trigger.click();
    await expect(input).toHaveValue("提示");
    await input.fill("Discard on blur");
    await page.locator(".cm-content").getByText("Outside paragraph", { exact: true }).click();
    await expect(input).toBeHidden();
    expect((await diagnostics(page)).renderer?.markdown).toBe(source);

    await trigger.click();
    await expect(input).toHaveValue("提示");
    await input.fill('A "pointer" draft');
    await property.getByRole("button", { name: /^(Save|保存)$/u }).click();
    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown)
      .toBe(source.replace("提示", "A &quot;pointer&quot; draft"));
    await expect(trigger).toBeFocused();
  });

  test("edits just the static Callout after JavaScript expressions and compact ESM", async ({
    page,
  }) => {
    await openHarness(page);
    const source = [
      `export{a}from"<Callout title='module decoy' />"`,
      "",
      "- opening explanation",
      "",
      "{a / b < 3 && /}/.test(`value ${b} <Callout title='expression decoy' />`)}",
      "",
      CALLOUT_MARKDOWN,
    ].join("\n");
    await replaceDocument(page, source);
    const widgets = page.locator(".cm-md-mdx-widget");
    await expect(widgets).toHaveCount(1);
    const property = widgets.locator('[data-property-key="title"]');
    const trigger = property.locator(".cm-md-property__value");
    await expect(trigger).toHaveText("提示");
    await trigger.click();
    const input = property.getByRole("textbox");
    await input.fill('Follow-up "note"');
    await input.press("Enter");
    await expect
      .poll(async () => (await diagnostics(page)).renderer?.markdown)
      .toBe(source.replace("提示", "Follow-up &quot;note&quot;"));
    await expect(trigger).toHaveText('Follow-up "note"');
    await page.keyboard.press(UNDO_KEY);
    await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(source);
  });

  test("keeps the original source during composition, a competing lock, and a document switch", async ({
    page,
  }) => {
    await openHarness(page);
    await replaceDocument(page, CALLOUT_MARKDOWN);
    const property = page.locator('.cm-md-mdx-widget [data-property-key="title"]');
    const trigger = property.locator(".cm-md-property__value");
    const input = property.getByRole("textbox");
    await trigger.click();
    await input.fill("日本語");
    await input.dispatchEvent("compositionstart", { bubbles: true });
    await input.press("Enter");
    await expect(input).toBeVisible();
    expect((await diagnostics(page)).renderer?.markdown).toBe(CALLOUT_MARKDOWN);
    await input.dispatchEvent("compositionend", { bubbles: true });

    await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setCompetingEditLock(true));
    try {
      await input.press("Enter");
      await expect(input).toHaveAttribute("aria-invalid", "true");
      expect((await diagnostics(page)).renderer?.markdown).toBe(CALLOUT_MARKDOWN);
      expect(await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.getUndoDepth())).toBe(0);
    } finally {
      await page.evaluate(() => window.__CODEMIRROR_EDITOR_E2E__!.setCompetingEditLock(false));
    }

    const oldDraft = await input.elementHandle();
    const next = CALLOUT_MARKDOWN.replace("body content", "A different document");
    await replaceDocument(page, next);
    await oldDraft.evaluate((element) => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect((await diagnostics(page)).renderer?.markdown).toBe(next);
    await trigger.click();
    await expect(input).toHaveValue("提示");
  });
});
