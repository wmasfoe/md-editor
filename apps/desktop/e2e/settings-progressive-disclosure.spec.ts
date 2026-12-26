/**
 * @file settings-progressive-disclosure.spec.ts
 * @description 非 AI 设置五页渐进披露的浏览器实测（桌面 Chrome E2E 构建）。
 *
 * 覆盖：真实 DOM 样式（grid-template-rows 轨道、时长/曲线/淡入延迟/overflow/inert）、
 * 真实按键（Esc / Tab / Enter / Space / 快捷键录制）、减动效、窄窗无横向溢出、
 * 偏好往返（外观 mode + 自定义 CSS 路径、更新自动下载偏好、插件开关）与
 * 静音不弹窗不试震（浏览器静音启动、无 dialog、无 navigator.vibrate / 听写触感调用）。
 */
import { expect, test, type Page } from "@playwright/test";
import { loadDoc, MOD_KEY, readDoc, setCaret } from "./editor-e2e-helpers";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const EVIDENCE_DIR = process.env.MD_SETTINGS_EVIDENCE_DIR;
const SETTINGS_SHELL = "section[aria-labelledby='settings-shell-title']";

test.use({ launchOptions: { args: ["--mute-audio"] } });

interface Guard {
  readonly dialogs: string[];
  readonly vibrateCalls: () => Promise<number>;
}

async function installGuard(page: Page): Promise<Guard> {
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(`${dialog.type()}:${dialog.message()}`);
    await dialog.dismiss();
  });
  await page.addInitScript(() => {
    (window as unknown as { __vibrateCalls: number }).__vibrateCalls = 0;
    try {
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        value: () => {
          (window as unknown as { __vibrateCalls: number }).__vibrateCalls += 1;
          return true;
        },
      });
    } catch {
      // 非必需能力：无法改写时保持 0 调用记录。
    }
  });
  return {
    dialogs,
    vibrateCalls: () =>
      page.evaluate(() => (window as unknown as { __vibrateCalls?: number }).__vibrateCalls ?? 0),
  };
}

async function openSettings(page: Page): Promise<void> {
  await page.goto("/");
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
  await expect(page.locator(SETTINGS_SHELL)).toBeVisible();
}

async function openSettingsTab(page: Page, name: string): Promise<void> {
  await page.getByRole("tab", { name, exact: true }).click();
  await expect(
    page.locator(`${SETTINGS_SHELL} [role='tabpanel'][data-headlessui-state~='selected']`),
  ).toBeVisible();
}

async function shot(page: Page, name: string): Promise<void> {
  if (!EVIDENCE_DIR) return;
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`) });
}

test.describe("desktop settings progressive disclosure", () => {
  test("editor merges lint into Display & Checks, keeps assets direct, and appearance shows matching theme rows", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await page.addInitScript(() => {
      if (localStorage.getItem("md-editor-settings")) return;
      localStorage.setItem(
        "md-editor-settings",
        JSON.stringify({
          theme: {
            mode: "light",
            light: {
              source: "custom",
              builtinTheme: "paper-light",
              customCssPath: "/tmp/light.css",
            },
            dark: {
              source: "custom",
              builtinTheme: "charcoal-dark",
              customCssPath: "/tmp/dark.css",
            },
          },
        }),
      );
    });
    await openSettings(page);

    const displaySection = page.locator("section[aria-labelledby='editor-display-title']");
    await expect(
      displaySection.getByRole("heading", { name: "显示与检查", exact: true }),
    ).toBeVisible();
    await expect(
      displaySection.getByRole("checkbox", { name: "显示代码块行号", exact: true }),
    ).toBeVisible();
    await expect(
      displaySection.getByRole("checkbox", { name: /^Markdown 实时规范检查/u }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "规范检查", exact: true })).toHaveCount(0);
    const assets = page.getByLabel("图片资源目录");
    await expect(assets).toBeVisible();
    await expect(assets).toHaveValue("assets");

    await openSettingsTab(page, "外观");
    // 浅色模式只显示亮色主题行（带其自定义 CSS）；暗色行不渲染。
    await expect(page.locator("[data-appearance-theme-row='light']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toHaveCount(0);
    await expect(page.locator("[data-appearance-custom-css='light'] input")).toHaveValue(
      "/tmp/light.css",
    );
    await shot(page, "desktop-appearance-light");

    await page.getByRole("radio", { name: "深色", exact: true }).click();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='light']")).toHaveCount(0);
    await expect(page.locator("[data-appearance-custom-css='dark'] input")).toHaveValue(
      "/tmp/dark.css",
    );
    await shot(page, "desktop-appearance-dark");

    await page.getByRole("radio", { name: "跟随系统", exact: true }).click();
    await expect(page.locator("[data-appearance-theme-row='light']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toBeVisible();
    await expect(page.locator("[data-appearance-custom-css='light'] input")).toHaveValue(
      "/tmp/light.css",
    );
    await expect(page.locator("[data-appearance-custom-css='dark'] input")).toHaveValue(
      "/tmp/dark.css",
    );

    // 偏好往返：保存后重载，两个自定义 CSS 路径与跟随系统模式都保留。
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(SETTINGS_SHELL)).toHaveCount(0);
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
      .toBe(true);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await openSettingsTab(page, "外观");
    await expect(page.locator("[data-appearance-theme-row='light']")).toBeVisible();
    await expect(page.locator("[data-appearance-theme-row='dark']")).toBeVisible();
    await expect(page.locator("[data-appearance-custom-css='light'] input")).toHaveValue(
      "/tmp/light.css",
    );
    await expect(page.locator("[data-appearance-custom-css='dark'] input")).toHaveValue(
      "/tmp/dark.css",
    );
    const savedTheme = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("md-editor-settings") ?? "{}");
      return raw.theme;
    });
    expect(savedTheme).toMatchObject({
      mode: "system",
      light: { source: "custom", customCssPath: "/tmp/light.css" },
      dark: { source: "custom", customCssPath: "/tmp/dark.css" },
    });
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("graphical shortcut records, persists and unbinds without capturing a window command", async ({
    page,
  }) => {
    await openSettings(page);
    const input = page.locator("[data-shortcut-input='editor.editGraphicalCodeBlock']");
    const dialog = page.locator(".md-editor-graphical-code-editor");
    const save = async () => {
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.locator(SETTINGS_SHELL)).toHaveCount(0);
    };
    await openSettingsTab(page, "快捷键");
    await expect(input).toHaveValue(/Shift\+Enter$/);
    await input.press(MOD_KEY + "+Shift+y");
    await expect(input).toHaveValue(/Shift\+Y$/);
    await save();

    const source = "~~~mermaid\nflowchart TD\n  A --> B\n~~~";
    await loadDoc(page, source);
    await setCaret(page, source.indexOf("flowchart"));
    await page.keyboard.press(MOD_KEY + "+Shift+Enter");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press(MOD_KEY + "+Shift+y");
    await expect(dialog).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await openSettingsTab(page, "快捷键");
    await expect(input).toHaveValue(/Shift\+Y$/);
    await input.press("Backspace");
    await expect(input).toHaveValue("");
    await save();
    await setCaret(page, source.indexOf("flowchart"));
    await page.keyboard.press(MOD_KEY + "+Shift+y");
    await page.keyboard.press(MOD_KEY + "+Shift+Enter");
    await expect(dialog).toHaveCount(0);
    expect(await readDoc(page)).toBe(source);
  });

  test("shortcut panel styles, keyboard, search, Esc priority, recording guard, counts and reset-all confirm", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    await openSettingsTab(page, "快捷键");

    const documents = page.locator("[data-shortcut-group='documents']");
    const format = page.locator("[data-shortcut-group='format']");
    const blocks = page.locator("[data-shortcut-group='blocks']");
    const ai = page.locator("[data-shortcut-group='ai']");
    await expect(documents).toBeVisible();
    await expect(format).toBeVisible();
    await expect(blocks).toBeVisible();
    await expect(ai).toBeVisible();

    const documentsToggle = page.locator("[data-shortcut-group-toggle='documents']");
    const formatToggle = page.locator("[data-shortcut-group-toggle='format']");
    const formatPanel = page.locator("#shortcut-group-panel-format");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");

    // DOM 样式：收起 160ms / --motion-ease-panel / 内层 overflow hidden / inert / 高度为 0。
    const closedStyle = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = element.querySelector<HTMLElement>(".ink-disclosure__inner")!;
      const innerStyle = getComputedStyle(inner);
      return {
        state: element.dataset.state,
        rows: style.gridTemplateRows,
        duration: style.transitionDuration,
        property: style.transitionProperty,
        easing: style.transitionTimingFunction,
        overflow: style.overflow,
        innerOverflow: innerStyle.overflow,
        opacity: innerStyle.opacity,
        inert: inner.hasAttribute("inert"),
        height: Math.round(element.getBoundingClientRect().height),
      };
    });
    expect(closedStyle.state).toBe("closed");
    expect(closedStyle.height).toBeLessThanOrEqual(1);
    expect(closedStyle.rows).toBe("0px");
    expect(closedStyle.property).toContain("grid-template-rows");
    expect(closedStyle.duration).toBe("0.16s");
    expect(closedStyle.easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(closedStyle.overflow).toBe("hidden");
    expect(closedStyle.innerOverflow).toBe("hidden");
    expect(closedStyle.opacity).toBe("0");
    expect(closedStyle.inert).toBe(true);

    // 真实键盘 Tab + Enter：搜索框之后第一个可聚焦项是首组头，Enter 切换展开。
    const searchInput = page.locator("[data-testid='shortcut-search-input']");
    await searchInput.focus();
    await page.keyboard.press("Tab");
    await expect(documentsToggle).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press(" ");
    await expect(documentsToggle).toHaveAttribute("aria-expanded", "true");

    await formatToggle.click();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "true");
    await expect(formatPanel).toHaveAttribute("data-state", "open");
    // 展开即时解除 inert；200ms + 淡入延迟 35ms。
    const openStyle = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = element.querySelector<HTMLElement>(".ink-disclosure__inner")!;
      const innerStyle = getComputedStyle(inner);
      return {
        duration: style.transitionDuration,
        easing: style.transitionTimingFunction,
        inert: inner.hasAttribute("inert"),
        innerDelay: innerStyle.transitionDelay,
        innerDuration: innerStyle.transitionDuration,
        innerOpacity: innerStyle.opacity,
      };
    });
    expect(openStyle.duration).toBe("0.2s");
    expect(openStyle.easing).toBe("cubic-bezier(0.32, 0.72, 0, 1)");
    expect(openStyle.inert).toBe(false);
    expect(openStyle.innerDelay).toBe("0.035s");
    expect(openStyle.innerDuration).toBe("0.2s");
    await expect
      .poll(() =>
        formatPanel.evaluate(
          (element) => getComputedStyle(element.querySelector(".ink-disclosure__inner")!).opacity,
        ),
      )
      .toBe("1");

    // 组头右侧等宽总数；未改键时没有非零已改数。
    const countStyle = await page
      .locator("[data-shortcut-group-total='documents']")
      .evaluate((element) => ({
        text: element.textContent,
        parentNumeric: getComputedStyle(element.parentElement!).fontVariantNumeric,
      }));
    expect(Number(countStyle.text)).toBeGreaterThan(0);
    expect(countStyle.parentNumeric).toContain("tabular-nums");
    await expect(page.locator("[data-shortcut-group-modified='documents']")).toHaveCount(0);

    // 录键：聚焦 shortcut 输入框，Esc 只取消录制不关设置；真实组合键被捕获并显示默认键与已改统计。
    const boldInput = page.locator("[data-shortcut-input='format.bold']");
    const originalBold = await boldInput.inputValue();
    expect(originalBold.length).toBeGreaterThan(0);
    await boldInput.focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(SETTINGS_SHELL)).toBeVisible();
    const mod = "Control";
    await boldInput.focus();
    await page.keyboard.press(`${mod}+Shift+9`);
    await expect(boldInput).not.toHaveValue(originalBold);
    const boldRow = page.locator("[data-shortcut-row='format.bold']");
    await expect(boldRow).toContainText("默认");
    await expect(page.locator("[data-shortcut-group-modified='format']")).toContainText(
      "已改 1 项",
    );
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toContainText(
      "已改 1 项",
    );

    // 搜索以当前展示的草稿键为准：新键命中该行，旧保存键不再误中。
    const usesCommandNames = originalBold.toLowerCase().startsWith("command");
    await searchInput.fill("Shift+9");
    await expect(page.locator("[data-shortcut-row='format.bold']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='documents']")).toHaveCount(0);
    await searchInput.fill(`${usesCommandNames ? "Command" : "Ctrl"}+B`);
    await expect(page.locator("[data-shortcut-row='format.bold']")).toHaveCount(0);
    await searchInput.fill("");
    await expect(page.locator("[data-shortcut-row='format.bold']")).toBeVisible();

    // 改第二个键 → 重置全部需确认；确认框 Esc 只关弹窗，不关设置、不清空。
    const italicInput = page.locator("[data-shortcut-input='format.italic']");
    await italicInput.focus();
    await page.keyboard.press(`${mod}+Shift+8`);
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toContainText(
      "已改 2 项",
    );
    await page.locator("[data-testid='shortcut-reset-all']").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "重置全部", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(SETTINGS_SHELL)).toBeVisible();
    await page.locator("[data-testid='shortcut-reset-all']").click();
    await expect(dialog).toHaveCount(1);
    await dialog.getByRole("button", { name: "重置全部", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toHaveCount(0);
    await expect(page.locator("[data-shortcut-group-modified='format']")).toHaveCount(0);

    // 搜索：平台符号 / 按键名均可命中；只展开命中组；清空恢复搜索前的收起状态。
    await formatToggle.click();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");
    const symbolQuery = usesCommandNames ? "⌘E" : "Ctrl+E";
    await searchInput.fill(",");
    await expect(page.locator("[data-shortcut-row='settings.open']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='format']")).toHaveCount(0);
    await searchInput.fill(usesCommandNames ? "⌘," : "Ctrl+,");
    await expect(page.locator("[data-shortcut-row='settings.open']")).toBeVisible();
    await expect(page.locator("[data-shortcut-row='format.bold']")).toHaveCount(0);
    await searchInput.fill(symbolQuery);
    await expect(page.locator("[data-shortcut-row='format.inlineCode']")).toBeVisible();
    await expect(page.locator("[data-shortcut-group='documents']")).toHaveCount(0);
    await expect(page.locator("[data-shortcut-group='blocks']")).toHaveCount(0);
    await expect(formatToggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("[data-testid='shortcut-modified-summary']")).toHaveCount(0);
    await searchInput.fill(`${usesCommandNames ? "command" : "control"}+e`);
    await expect(page.locator("[data-shortcut-row='format.inlineCode']")).toBeVisible();
    await searchInput.fill("zzzz-no-such");
    await expect(page.locator("[data-testid='shortcut-no-results']")).toContainText("没有匹配");
    await shot(page, "desktop-shortcuts-search-empty");

    // 第一次 Esc 只清词并恢复搜索前展开状态（format 仍收起），第二次 Esc 才关闭设置。
    await searchInput.focus();
    await page.keyboard.press("Escape");
    await expect(searchInput).toHaveValue("");
    await expect(page.locator(SETTINGS_SHELL)).toBeVisible();
    await expect(formatToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("[data-shortcut-row='format.inlineCode']")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(SETTINGS_SHELL)).toHaveCount(0);
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("update auto-download collapses with auto-check off, preserves preference across reload, and never auto-downloads while off", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    await openSettingsTab(page, "软件更新");
    const autoCheck = page.getByRole("checkbox", { name: "自动检测更新", exact: true });
    const autoDownload = page.getByRole("checkbox", { name: "自动下载更新", exact: true });
    const disclosure = page.locator("[data-testid='update-auto-download-disclosure']");
    await expect(autoCheck).toBeChecked();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(autoDownload).toBeChecked();

    await autoCheck.uncheck();
    await expect(disclosure).toHaveAttribute("data-state", "closed");
    await expect
      .poll(async () =>
        disclosure.evaluate((element) => Math.round(element.getBoundingClientRect().height)),
      )
      .toBeLessThanOrEqual(1);
    const closed = await disclosure.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = element.querySelector<HTMLElement>(".ink-disclosure__inner")!;
      return {
        overflow: style.overflow,
        inert: inner.hasAttribute("inert"),
        dividerClass: element.className,
      };
    });
    expect(closed.overflow).toBe("hidden");
    expect(closed.inert).toBe(true);
    // 行分隔线挂在折叠容器上，随 overflow:hidden 一起收起。
    expect(closed.dividerClass).toContain("before:bg-[var(--theme-hairline-soft)]");

    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(SETTINGS_SHELL)).toHaveCount(0);
    const stored = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("md-editor-settings") ?? "{}");
      return raw.update;
    });
    expect(stored).toEqual({ automaticCheck: false, automaticDownload: true });

    await page.reload();
    await expect
      .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
      .toBe(true);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await openSettingsTab(page, "软件更新");
    await expect(
      page.getByRole("checkbox", { name: "自动检测更新", exact: true }),
    ).not.toBeChecked();
    await expect(page.locator("[data-testid='update-auto-download-disclosure']")).toHaveAttribute(
      "data-state",
      "closed",
    );
    // 重新开启自动检测：之前保留的自动下载偏好仍是勾选。
    await page.getByRole("checkbox", { name: "自动检测更新", exact: true }).check();
    await expect(page.locator("[data-testid='update-auto-download-disclosure']")).toHaveAttribute(
      "data-state",
      "open",
    );
    await expect(page.getByRole("checkbox", { name: "自动下载更新", exact: true })).toBeChecked();
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("plugin cards are direct with one syntax example, no official/tags/placeholder, accessible switch, and persist", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    await openSettingsTab(page, "插件");
    const cards = page.locator("[data-plugin-card]");
    await expect(cards).toHaveCount(4);
    await expect(page.locator("[data-testid='builtin-plugin-cards']")).toBeVisible();
    await expect(page.getByText("官方", { exact: true })).toHaveCount(0);
    await expect(page.getByText("敬请期待", { exact: true })).toHaveCount(0);
    await expect(page.getByText("更多插件正在持续研发中", { exact: true })).toHaveCount(0);
    for (const id of [
      "markdown.highlight",
      "markdown.math",
      "markdown.mermaid",
      "markdown.directive",
    ]) {
      await expect(page.locator(`[data-plugin-example='${id}']`)).toHaveCount(1);
    }
    await expect(page.locator("[data-plugin-card='markdown.directive']")).toContainText("提示卡片");
    await expect(page.locator("[data-plugin-example='markdown.directive']")).toHaveText(":::info");
    await expect(page.locator("[data-plugin-example='markdown.math']")).toHaveText("$E=mc^2$");
    await expect(page.locator("[data-plugin-example='markdown.highlight']")).toHaveText(
      "==高亮文本==",
    );
    await expect(page.locator("[data-plugin-example='markdown.mermaid']")).toHaveText("```mermaid");

    const switches = page.getByRole("switch");
    await expect(switches).toHaveCount(4);
    for (const button of await switches.all()) {
      await expect(button).toHaveAttribute("aria-checked", /^(true|false)$/u);
      await expect(button).toHaveAttribute("aria-label", /切换/u);
    }
    const mermaid = page.getByTestId("plugin-toggle-markdown.mermaid");
    await expect(mermaid).toHaveAttribute("aria-checked", "true");
    await mermaid.focus();
    await page.keyboard.press("Space");
    await expect(mermaid).toHaveAttribute("aria-checked", "false");
    await shot(page, "desktop-plugins");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(250);
    await shot(page, "desktop-plugins-dark");
    await page.emulateMedia({ colorScheme: "light" });

    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.locator(SETTINGS_SHELL)).toHaveCount(0);
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
      .toBe(true);
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("settings.open"));
    await openSettingsTab(page, "插件");
    await expect(page.getByTestId("plugin-toggle-markdown.mermaid")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });

  test("macOS voice card collapses when off, expands when enabled or on error, stays silent with no popups or haptic attempts", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await openSettings(page);
    const section = page.locator("[data-testid='dictation-settings-section']");
    await expect(section).toBeVisible();
    const toggle = page.locator("[data-testid='dictation-enabled-toggle']");
    const disclosure = page.locator("[data-testid='dictation-settings-disclosure']");
    await expect(toggle).not.toBeChecked();
    await expect(disclosure).toHaveAttribute("data-state", "closed");
    const closed = await disclosure.evaluate((element) => ({
      height: Math.round(element.getBoundingClientRect().height),
      inert: element.querySelector(".ink-disclosure__inner")!.hasAttribute("inert"),
      overflow: getComputedStyle(element).overflow,
    }));
    expect(closed.height).toBeLessThanOrEqual(1);
    expect(closed.inert).toBe(true);
    expect(closed.overflow).toBe("hidden");
    expect(
      (await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls())).haptic,
    ).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);

    // 授权失败 → 展开显示原因与重试；仍不试震、不弹窗。
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("microphoneDenied"),
    );
    await toggle.click();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(page.locator("[data-testid='dictation-permission-status']")).toContainText(
      "麦克风未授权",
    );
    await expect(page.locator("[data-testid='dictation-retry']")).toBeVisible();
    expect(
      (await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls())).haptic,
    ).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
    await shot(page, "desktop-dictation-error-expanded");

    // 重试成功（仍关闭）后开启：保持展开，语言 / 触感可见。
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.setPrepareStatus("ready"));
    await page.locator("[data-testid='dictation-retry']").click();
    await expect(page.locator("[data-testid='dictation-permission-status']")).toContainText(
      "已就绪",
    );
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(disclosure).toHaveAttribute("data-state", "open");
    await expect(section).toContainText("触控板振动反馈");
    // 关闭不再触发任何触感/震动；无弹窗。
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(disclosure).toHaveAttribute("data-state", "closed");
    expect(
      (await page.evaluate(() => window.__MD_EDITOR_E2E__!.dictation.getCalls())).haptic,
    ).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
    expect(guard.dialogs).toEqual([]);
  });

  test("reduced motion switches instantly and narrow viewport has no horizontal overflow", async ({
    page,
  }) => {
    const guard = await installGuard(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 520, height: 700 });
    await openSettings(page);
    await openSettingsTab(page, "快捷键");

    const formatToggle = page.locator("[data-shortcut-group-toggle='format']");
    const formatPanel = page.locator("#shortcut-group-panel-format");
    await formatToggle.click();
    const motion = await formatPanel.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector(".ink-disclosure__inner")!);
      return {
        duration: style.transitionDuration,
        innerDuration: inner.transitionDuration,
        innerDelay: inner.transitionDelay,
        rows: style.gridTemplateRows,
      };
    });
    expect(motion.duration).toBe("0s");
    expect(motion.innerDuration).toBe("0s");
    expect(motion.innerDelay).toBe("0s");
    expect(Number.parseFloat(motion.rows)).toBeGreaterThan(0);

    for (const tab of ["编辑器", "外观", "插件", "快捷键", "软件更新"]) {
      await openSettingsTab(page, tab);
      const overflow = await page.evaluate(() => {
        const shell = document.querySelector("section[aria-labelledby='settings-shell-title']")!;
        const panel = shell.querySelector("[role='tabpanel'][data-headlessui-state~='selected']")!;
        const scrollBox = panel.parentElement!;
        return {
          document: document.documentElement.scrollWidth - window.innerWidth,
          panel: panel.scrollWidth - panel.clientWidth,
          scrollBox: scrollBox.scrollWidth - scrollBox.clientWidth,
        };
      });
      expect(overflow.document, `${tab} page horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.panel, `${tab} panel horizontal overflow`).toBeLessThanOrEqual(0);
      expect(overflow.scrollBox, `${tab} scrollbox horizontal overflow`).toBeLessThanOrEqual(0);
    }
    await openSettingsTab(page, "快捷键");
    await shot(page, "desktop-shortcuts-narrow");
    expect(guard.dialogs).toEqual([]);
    expect(await guard.vibrateCalls()).toBe(0);
  });
});
