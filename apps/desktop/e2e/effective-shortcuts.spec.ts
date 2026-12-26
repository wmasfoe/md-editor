import { expect, test, type Page } from "@playwright/test";
import { loadDoc, readDoc, setCaret } from "./editor-e2e-helpers";

const graph = "editor.editGraphicalCodeBlock";
const settingsKey = "md-editor-settings";
const fixture = "/e2e/fixtures/shortcut-ports.ts";

function color(value: string) {
  return value.match(/[0-9.]+/g)!.map(Number);
}

function luminance(rgb: number[]) {
  return rgb.slice(0, 3).reduce((sum, channel, i) => {
    const v = channel / 255;
    return (
      sum + [0.2126, 0.7152, 0.0722][i]! * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
}

// The settings card is translucent. Measure contrast against its composited surface.
function noticeContrast(summary: { text: string; card: string; surface: string }) {
  const [r, g, b, a = 1] = color(summary.card);
  const surface = color(summary.surface);
  const foreground = luminance(color(summary.text));
  const background = luminance([r, g, b].map((value, i) => value * a + surface[i]! * (1 - a)));
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
}

async function register(page: Page, key: string) {
  return page.evaluate(async ([url, value]) => (await import(url)).register(value), [fixture, key]);
}
async function count(page: Page) {
  return page.evaluate(async (url) => (await import(url)).count(), fixture);
}
async function open(page: Page) {
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
  await expect(page.locator(".cm-editor")).toHaveCount(1);
}
async function openSettings(page: Page) {
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
  await page.getByRole("tab", { name: "快捷键", exact: true }).click();
}
async function save(page: Page) {
  await page.getByRole("button", { name: "保存", exact: true }).click();
}
test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
  );
});

for (const [platform, mod] of [
  ["MacIntel", "Meta"],
  ["Win32", "Control"],
]) {
  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((targetPlatform) => {
        Object.defineProperty(navigator, "platform", { value: targetPlatform });
        Object.defineProperty(navigator, "userAgentData", { value: undefined });
      }, platform);
    });

    test("one owner through settings save, host reload, paragraph insertion and read-only", async ({
      page,
    }) => {
      await open(page);
      const chord = mod + "+Shift+y";
      const dialog = page.locator(".md-editor-graphical-code-editor");
      const source = "~~~mermaid\nflowchart TD\n  A --> B\n~~~";
      const input = page.locator(`[data-shortcut-input='${graph}']`);
      expect(await register(page, "Shift-Mod-y")).toMatchObject({ effectiveKey: "Shift-Mod-y" });
      await openSettings(page);
      await input.press(chord);
      await save(page);
      await expect(page.getByRole("alert")).toContainText("example.draw.open");
      expect(await count(page)).toBe(0);
      await register(page, "");
      await save(page);
      await expect(page.locator(".cm-editor")).toHaveCount(1);
      await loadDoc(page, source);
      await setCaret(page, source.indexOf("flowchart"));
      for (const key of ["Mod-Shift-Y", "Shift-Mod-y"]) {
        expect(await register(page, key)).toMatchObject({
          effectiveKey: null,
          overrideError: { kind: "conflict", message: graph },
        });
        await page.keyboard.press(chord);
        await expect(dialog).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        expect(await count(page)).toBe(0);
        await setCaret(page, source.indexOf("flowchart"));
      }

      expect(await register(page, "Mod-Shift-Enter")).toMatchObject({
        effectiveKey: null,
        overrideError: { message: "editor.insertParagraphAbove" },
      });
      await loadDoc(page, "paragraph");
      await setCaret(page, 3);
      await page.keyboard.press(mod + "+Shift+Enter");
      await expect.poll(() => readDoc(page)).toBe("\n\nparagraph");
      expect(await count(page)).toBe(0);
      expect(await register(page, "Mod-Shift-X")).toMatchObject({ effectiveKey: "Mod-Shift-X" });
      await page.keyboard.press(mod + "+Shift+x");
      await expect.poll(() => count(page)).toBe(1);
      await register(page, "");
      await page.keyboard.press(mod + "+Shift+x");
      expect(await count(page)).toBe(1);

      await loadDoc(page, source);
      await setCaret(page, source.indexOf("flowchart"));
      await register(page, "Mod-Shift-Y");
      expect(await page.evaluate(async (url) => (await import(url)).makeReadOnly(), fixture)).toBe(
        true,
      );
      await page.keyboard.press(chord);
      await page.keyboard.press(mod + "+Shift+Enter");
      await expect(dialog).toHaveCount(0);
      expect(await readDoc(page)).toBe(source);
      expect(await count(page)).toBe(1);
    });

    for (const [key, owner] of [
      ["Mod-Shift-Enter", "在上方新建段落"],
      ["Mod-J", "AI 续写"],
      ["Mod-K", "打开命令面板"],
      ["Mod-Alt-G", "显示文档关系"],
    ]) {
      test(`legacy ${key} survives unrelated font save and reload`, async ({ page }) => {
        const dark = platform === "Win32";
        const narrow = key === "Mod-Shift-Enter" || key === "Mod-J";
        await page.setViewportSize(
          narrow ? { width: 760, height: 520 } : { width: 1280, height: 720 },
        );
        await page.addInitScript(
          ({ storage, key: binding, dark: darkMode }) => {
            if (!localStorage.getItem(storage))
              localStorage.setItem(
                storage,
                JSON.stringify({
                  theme: { mode: darkMode ? "dark" : "light" },
                  shortcuts: [{ id: "editor.find", key: binding }],
                }),
              );
          },
          { storage: settingsKey, key, dark },
        );
        await open(page);
        await openSettings(page);
        const notices = page.getByTestId("shortcut-notices");
        await expect(notices).toContainText(owner);
        await expect(notices).toContainText("文档内查找");
        if (key === "Mod-Shift-Enter") await expect(notices).toContainText("图形化编辑代码块");
        const summary = await notices.evaluate((element) => {
          const style = getComputedStyle(element.querySelector("p")!);
          return {
            text: style.color,
            card: getComputedStyle(element).backgroundColor,
            surface: getComputedStyle(element.closest('[role="tabpanel"]')!.parentElement!)
              .backgroundColor,
            overflow: [element, ...element.children, document.documentElement].some(
              (el) => el.scrollWidth > el.clientWidth + 1,
            ),
            scheme: document.documentElement.dataset.themeScheme,
          };
        });
        expect(summary.overflow).toBe(false);
        const contrast = noticeContrast(summary);
        expect(contrast).toBeGreaterThanOrEqual(4.5);
        expect(summary.scheme).toBe(dark ? "dark" : "light");
        if (process.env.MD_SETTINGS_EVIDENCE_DIR) {
          const file = `${process.env.MD_SETTINGS_EVIDENCE_DIR}/${test.info().project.name}-${platform}-${key}`;
          await page.screenshot({ path: `${file}.png` });
          console.info(file, { contrast, ...summary });
        }
        await page.getByRole("tab", { name: "编辑器", exact: true }).click();
        const spin = page.getByRole("spinbutton", { name: "字号" });
        await spin.fill("21");
        await spin.press("Enter");
        await save(page);
        await expect(page.locator(".cm-editor")).toHaveCount(1);
        const saved = await page.evaluate(
          (storage) => JSON.parse(localStorage.getItem(storage)!),
          settingsKey,
        );
        expect(saved.editor.wysiwygFontSize).toBe(21);
        expect(saved.shortcuts).toContainEqual({ id: "editor.find", key });
        const expected = key === "Mod-Shift-Enter" ? "" : "Mod-Shift-Enter";
        expect(saved.shortcuts).toContainEqual({ id: graph, key: expected });
        await page.reload();
        await expect(page.locator("#welcome-title")).toBeVisible();
        await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
        await openSettings(page);
        await expect(notices).toContainText(owner);
        await expect(page.locator("[data-shortcut-input='editor.find']")).toHaveValue(
          new RegExp(key.split("-").at(-1) + "$"),
        );
      });
    }
  });
}
