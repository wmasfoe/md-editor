/**
 * 表格单元格 / 菜单 / 搜索面板 / IME / 设置捕获下的查找与替换键位归属（真实浏览器按键）。
 *
 * 宿主 `command-bindings.ts` 对 `.cm-content` 内的 `editor.find` / `editor.replace`
 * 按键让渡给编辑器；表格 widget 的 DOM 又不在 CM6 keymap 的事件链上。这里锁住：
 * - 默认、改绑、解绑都跟随当前 keymap；
 * - 正文、单元格、表格操作菜单、搜索输入框各按一次只打开一个面板；
 * - IME 组合期不派发搜索命令；
 * - 设置页快捷键录制框内宿主不抢键（由 window capture 探针断言未被提前 preventDefault）。
 */
import { expect, test, type Page } from "@playwright/test";

const TABLE_MARKDOWN = [
  "Before table.",
  "",
  "| Header A | Header B |",
  "| --- | --- |",
  "| one | two |",
  "| three | four |",
  "",
  "After table.",
  "",
].join("\n");

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const FIND_KEY = `${MOD}+f`;
const REPLACE_KEY = `${MOD}+h`;
const TOGGLE_SOURCE_KEY = `${MOD}+/`;
const TOGGLE_SOURCE_REBOUND_KEY = `${MOD}+F9`;

const panel = (page: Page) => page.locator(".cm-search-liquid-panel");
const menu = (page: Page) => page.locator(".cm-md-table-widget__menu");
const cellEditor = (page: Page) => page.locator("tbody .cm-md-table-widget__cell-editor").first();
const markdown = (page: Page) =>
  page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().renderer?.markdown ?? null);

async function openPage(page: Page): Promise<void> {
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await expect(page.locator("#welcome-title")).toBeVisible();
}

async function loadTable(page: Page): Promise<void> {
  await page.evaluate(
    (source) => window.__MD_EDITOR_E2E__!.replaceDocument(source, "/fixtures/widget-keymap.md"),
    TABLE_MARKDOWN,
  );
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
  await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
}

async function pressAndExpectPanel(page: Page, chord: string, replace = false): Promise<void> {
  await page.keyboard.press(chord);
  await expect(panel(page)).toHaveCount(1);
  await expect(panel(page)).toBeVisible();
  if (replace) {
    await expect(page.locator(".cm-replace-row")).toBeVisible();
    await expect(page.locator(".cm-replace-input")).toBeFocused();
  } else {
    await expect(page.locator(".cm-search-input").first()).toBeFocused();
  }
}

async function closePanelWithEscape(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
}

async function focusBody(page: Page): Promise<void> {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(0, 0));
  await expect(page.locator(".cm-content")).toBeFocused();
}

async function focusCell(page: Page): Promise<void> {
  const editor = cellEditor(page);
  await editor.click();
  await expect(editor).toBeFocused();
}

async function openTableMenu(page: Page): Promise<void> {
  await page.locator("[data-table-toggle='row']").first().click();
  await expect(menu(page)).toBeVisible();
}

async function closeTableMenu(page: Page): Promise<void> {
  await page
    .locator(".cm-line")
    .filter({ hasText: "Before table." })
    .first()
    .click({ position: { x: 4, y: 8 } });
  await expect(menu(page)).toBeHidden();
}

async function openTableMenuItem(page: Page): Promise<void> {
  await openTableMenu(page);
  const item = menu(page).locator("[data-table-action]").first();
  await item.focus();
  await expect(item).toBeFocused();
}

test.describe("editor widget keymap ownership", () => {
  test("默认绑定：正文、单元格、表格菜单、搜索输入各按一次只打开一个面板", async ({ page }) => {
    await openPage(page);
    await loadTable(page);

    // 正文：查找 / 替换各一次。
    await focusBody(page);
    await pressAndExpectPanel(page, FIND_KEY);
    await closePanelWithEscape(page);
    await pressAndExpectPanel(page, REPLACE_KEY, true);
    await closePanelWithEscape(page);

    // 单元格：查找 / 替换各一次。
    await focusCell(page);
    await pressAndExpectPanel(page, FIND_KEY);
    await closePanelWithEscape(page);
    await focusCell(page);
    await pressAndExpectPanel(page, REPLACE_KEY, true);
    await closePanelWithEscape(page);

    // 表格行操作菜单项聚焦：仍走编辑器搜索命令，不触发菜单动作。
    await openTableMenuItem(page);
    await pressAndExpectPanel(page, FIND_KEY);
    await closePanelWithEscape(page);
    await menu(page).locator("[data-table-action]").first().focus();
    await pressAndExpectPanel(page, REPLACE_KEY, true);
    await closePanelWithEscape(page);

    // 搜索输入框聚焦：再次按查找只保留一个面板，输入仍可用；按替换展开并聚焦替换框。
    await focusBody(page);
    await pressAndExpectPanel(page, FIND_KEY);
    const searchInput = page.locator(".cm-search-input").first();
    await expect(searchInput).toBeFocused();
    await page.keyboard.press(FIND_KEY);
    await expect(panel(page)).toHaveCount(1);
    await expect(searchInput).toBeFocused();
    await page.keyboard.type("one");
    await expect(searchInput).toHaveValue("one");
    await page.keyboard.press(REPLACE_KEY);
    await expect(panel(page)).toHaveCount(1);
    await expect(page.locator(".cm-replace-row")).toBeVisible();
    await expect(page.locator(".cm-replace-input")).toBeFocused();
    await closePanelWithEscape(page);

    // 搜索命令没有改写文档。
    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("改绑：旧键位在正文/单元格/菜单均不触发，新键位各触发一次", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          language: "en",
          shortcuts: [
            { id: "editor.find", key: "Mod-F2" },
            { id: "editor.replace", key: "Mod-F6" },
          ],
        }),
      );
    });
    await openPage(page);
    // 语言从默认 zh-CN 切到 en，证明持久化设置（含快捷键）已加载并应用。
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await loadTable(page);

    for (const chord of [FIND_KEY, REPLACE_KEY]) {
      await focusBody(page);
      await page.keyboard.press(chord);
      await expect(panel(page)).toHaveCount(0);

      await focusCell(page);
      await page.keyboard.press(chord);
      await expect(panel(page)).toHaveCount(0);

      await openTableMenuItem(page);
      await page.keyboard.press(chord);
      await expect(panel(page)).toHaveCount(0);
      await closeTableMenu(page);
    }

    await focusBody(page);
    await pressAndExpectPanel(page, `${MOD}+F2`);
    await closePanelWithEscape(page);
    await pressAndExpectPanel(page, `${MOD}+F6`, true);
    await closePanelWithEscape(page);

    await focusCell(page);
    await pressAndExpectPanel(page, `${MOD}+F2`);
    await closePanelWithEscape(page);
    await focusCell(page);
    await pressAndExpectPanel(page, `${MOD}+F6`, true);
    await closePanelWithEscape(page);

    await openTableMenu(page);
    const firstItem = menu(page).locator("[data-table-action]").first();
    await firstItem.focus();
    await pressAndExpectPanel(page, `${MOD}+F2`);
    await closePanelWithEscape(page);
    await firstItem.focus();
    await pressAndExpectPanel(page, `${MOD}+F6`, true);
    await closePanelWithEscape(page);
    await closeTableMenu(page);

    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("解绑：正文、单元格、表格菜单的查找/替换键位都不打开面板、不改文档", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          language: "en",
          shortcuts: [
            { id: "editor.find", key: "" },
            { id: "editor.replace", key: "" },
          ],
        }),
      );
    });
    await openPage(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await loadTable(page);

    await focusBody(page);
    await page.keyboard.press(FIND_KEY);
    await page.keyboard.press(REPLACE_KEY);
    await expect(panel(page)).toHaveCount(0);

    await focusCell(page);
    await page.keyboard.press(FIND_KEY);
    await page.keyboard.press(REPLACE_KEY);
    await expect(panel(page)).toHaveCount(0);

    await openTableMenuItem(page);
    await page.keyboard.press(FIND_KEY);
    await page.keyboard.press(REPLACE_KEY);
    await expect(panel(page)).toHaveCount(0);
    await closeTableMenu(page);

    // 单元格仍可正常输入与提交，解绑没有破坏表格编辑路径。
    await focusCell(page);
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => markdown(page))
      .toBe(TABLE_MARKDOWN.replace("| one | two |", "| onex | two |"));
  });

  test("IME 组合期：单元格内不派发查找/替换，组合结束后恢复", async ({ page }) => {
    await openPage(page);
    await loadTable(page);
    await focusCell(page);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(true));
    await page.keyboard.press(FIND_KEY);
    await expect(panel(page)).toHaveCount(0);
    await page.keyboard.press(REPLACE_KEY);
    await expect(panel(page)).toHaveCount(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(false));
    await pressAndExpectPanel(page, FIND_KEY);
    await closePanelWithEscape(page);
    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("设置捕获：快捷键录制框内的查找键不被宿主提前拦截", async ({ page }) => {
    await openPage(page);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
    await expect(page.locator(".cm-editor")).toHaveCount(1);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    const shell = page.locator("section[aria-labelledby='settings-shell-title']");
    await expect(shell).toBeVisible();
    await page.getByRole("tab", { name: "快捷键", exact: true }).click();
    const shortcutInput = page.locator("[data-shortcut-input='editor.find']");
    await expect(shortcutInput).toBeVisible();

    await page.evaluate(() => {
      const probe: Array<{
        key: string;
        defaultPrevented: boolean;
        shortcutInput: string | null;
      }> = [];
      (
        window as unknown as {
          __shortcutCaptureProbe: typeof probe;
        }
      ).__shortcutCaptureProbe = probe;
      window.addEventListener(
        "keydown",
        (event) => {
          probe.push({
            key: event.key,
            defaultPrevented: event.defaultPrevented,
            shortcutInput: (event.target as HTMLElement | null)?.dataset?.shortcutInput ?? null,
          });
        },
        { capture: true },
      );
    });

    await shortcutInput.focus();
    await expect(shortcutInput).toBeFocused();
    await page.keyboard.press(FIND_KEY);

    const probe = await page.evaluate(
      () =>
        (
          window as unknown as {
            __shortcutCaptureProbe: Array<{
              key: string;
              defaultPrevented: boolean;
              shortcutInput: string | null;
            }>;
          }
        ).__shortcutCaptureProbe,
    );
    const captured = probe.at(-1);
    expect(captured).toBeDefined();
    expect(captured!.key.toLowerCase()).toBe("f");
    expect(captured!.shortcutInput).toBe("editor.find");
    // 宿主监听器先于该探针在 window capture 注册；若它误抢键，defaultPrevented 会已是 true。
    expect(captured!.defaultPrevented).toBe(false);
    await expect(shell).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  test("view.toggleSource 默认绑定：正文、单元格、表格菜单都可切换，单元格未提交输入先提交", async ({
    page,
  }) => {
    await openPage(page);
    await loadTable(page);
    const editor = page.locator(".cm-editor");

    await focusBody(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);

    await focusCell(page);
    await page.keyboard.type("x");
    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    const flushedMarkdown = TABLE_MARKDOWN.replace("| one | two |", "| onex | two |");
    await expect.poll(() => markdown(page)).toBe(flushedMarkdown);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
    await openTableMenuItem(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => markdown(page)).toBe(flushedMarkdown);
  });

  test("view.toggleSource 改绑：旧键不触发，新键在正文、单元格、表格菜单生效", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          language: "en",
          shortcuts: [{ id: "view.toggleSource", key: "Mod-F9" }],
        }),
      );
    });
    await openPage(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await loadTable(page);
    const editor = page.locator(".cm-editor");

    await focusBody(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await focusCell(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await openTableMenuItem(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await closeTableMenu(page);

    await focusBody(page);
    await page.keyboard.press(TOGGLE_SOURCE_REBOUND_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);

    await focusCell(page);
    await page.keyboard.press(TOGGLE_SOURCE_REBOUND_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);

    await openTableMenuItem(page);
    await page.keyboard.press(TOGGLE_SOURCE_REBOUND_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "source");
    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("view.toggleSource 解绑：正文、单元格、表格菜单按默认键均不切换", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          language: "en",
          shortcuts: [{ id: "view.toggleSource", key: "" }],
        }),
      );
    });
    await openPage(page);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await loadTable(page);
    const editor = page.locator(".cm-editor");

    await focusBody(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await focusCell(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await openTableMenuItem(page);
    await page.keyboard.press(TOGGLE_SOURCE_KEY);
    await expect(editor).toHaveAttribute("data-editor-mode", "wysiwyg");
    await closeTableMenu(page);
    await expect.poll(() => markdown(page)).toBe(TABLE_MARKDOWN);
  });

  test("format.bold 在正文仍生效（Mod+B），不破坏表格文档", async ({ page }) => {
    await openPage(page);
    await loadTable(page);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(0, 6));
    await expect(page.locator(".cm-content")).toBeFocused();
    await page.keyboard.press(`${MOD}+b`);
    await expect
      .poll(() => markdown(page))
      .toBe(TABLE_MARKDOWN.replace("Before table.", "**Before** table."));
  });
});
