import { expect, test, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

const LONG_NAME = `${"long-synthetic-document-name-".repeat(8)}.mdx`;
const PATH = `/fixtures/${LONG_NAME}`;
const ARTICLE = [
  "# Lock fixture",
  "",
  "One line to find.",
  "",
  "- [ ] Keep this task unchecked",
  "",
  "| value | detail |",
  "| --- | --- |",
  `| buffered | ${"wide ".repeat(35)} |`,
  "",
  ...Array.from({ length: 60 }, (_, index) => `Synthetic paragraph ${index + 1}.\n`),
].join("\n");

async function openFixture(page: Page, platform = "mac") {
  await page.goto(`/?e2ePlatform=${platform}`);
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await page.evaluate(
    ({ markdown, path }) => window.__MD_EDITOR_E2E__!.replaceDocument(markdown, path),
    {
      markdown: ARTICLE,
      path: PATH,
    },
  );
  await expect(page.locator(".cm-content")).toBeVisible();
}

function snapshot(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot);
}

async function menuToggle(page: Page, locked: boolean) {
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: locked ? "解锁编辑" : "锁定编辑" }).click();
  await expect
    .poll(() => page.locator(".cm-content").getAttribute("aria-readonly"))
    .toBe(locked ? null : "true");
}

async function dispatch(page: Page, command: string) {
  await page.evaluate((id) => window.__MD_EDITOR_E2E__!.dispatchCommand(id), command);
}

async function tabTo(page: Page, target: Locator, key = "Tab") {
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press(key);
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  await expect(target).toBeFocused();
}

async function simulateWindows(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "Win32" });
    Object.defineProperty(navigator, "userAgent", { value: "Windows NT 10.0" });
    Object.defineProperty(navigator, "userAgentData", { value: { platform: "Windows" } });
  });
}

test("macOS title, source and visual write refusal, document identity, and undo after unlocking", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await openFixture(page);
  const content = page.locator(".cm-content");
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(2, 2));
  await page.keyboard.insertText("Dirty ");
  const edited = await snapshot(page);
  expect(edited.isDirty).toBe(true);
  await menuToggle(page, false);
  await expect(page.getByTestId("title-bar-dirty-dot")).toBeVisible();
  await expect(page.getByTestId("title-bar-dirty-mark")).toHaveText("*");
  await expect(page.getByTestId("title-bar-file-extension")).toHaveText(".mdx");
  const unlock = page.getByTestId("title-bar-unlock");
  await expect(unlock).toHaveAccessibleName("解锁编辑");
  expect(await unlock.boundingBox()).toMatchObject({ width: 28, height: 28 });
  await page.getByTestId("title-bar-file-base").focus();
  await expect(page.getByTestId("title-bar-file-hint")).toHaveText(`${LONG_NAME}*`);
  await page.screenshot({ path: testInfo.outputPath("macos-locked-long-dirty.png") });

  for (const mode of ["wysiwyg", "source"] as const) {
    await page.evaluate((value) => window.__MD_EDITOR_E2E__!.setMode(value), mode);
    await expect(content).toHaveAttribute("aria-readonly", "true");
    await content.focus();
    await page.keyboard.insertText("denied");
    await content.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "denied clipboard/drop");
      element.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
      );
      element.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }),
      );
    });
    if (mode === "wysiwyg") await page.locator(".cm-md-task-checkbox").click();
    const external = await page.evaluate(() => ({
      edit: window.__MD_EDITOR_E2E__!.applyExternalEdit("denied external").status,
      undo: window.__MD_EDITOR_E2E__!.undo(),
    }));
    expect(external).toEqual({ edit: "busy", undo: false });
    for (const id of [
      "format.bold",
      "lint.fixAll",
      "editor.replace",
      "table.insert",
      "block.delete",
    ]) {
      await dispatch(page, id);
    }
    expect(await snapshot(page)).toMatchObject({
      markdown: edited.markdown,
      contentRevision: edited.contentRevision,
    });
  }

  await unlock.focus();
  await unlock.press("Enter");
  await expect(unlock).toHaveCount(0);
  await expect(content).toBeFocused();
  expect(await page.evaluate(() => window.__MD_EDITOR_E2E__!.undo())).toBe(true);
  expect((await snapshot(page)).markdown).toBe(ARTICLE);
  await menuToggle(page, false);
  await page.evaluate(
    (path) => window.__MD_EDITOR_E2E__!.replaceDocument("Other", path),
    "/fixtures/other.md",
  );
  await expect(content).not.toHaveAttribute("aria-readonly", "true");
  await page.evaluate(
    ({ path, markdown }) => window.__MD_EDITOR_E2E__!.replaceDocument(markdown, path),
    { path: PATH, markdown: ARTICLE },
  );
  await expect(content).toHaveAttribute("aria-readonly", "true");
});

test("locked source and visual modes copy the selected text without changing the document", async ({
  page,
}) => {
  await openFixture(page);
  await menuToggle(page, false);
  const content = page.locator(".cm-content");
  const text = "One line to find.";
  const from = ARTICLE.indexOf(text);
  const before = await snapshot(page);
  for (const mode of ["wysiwyg", "source"] as const) {
    await page.evaluate(
      async ({ editorMode, selectionStart, selectionEnd }) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        await bridge.setMode(editorMode);
        bridge.setSelection(selectionStart, selectionEnd);
      },
      { editorMode: mode, selectionStart: from, selectionEnd: from + text.length },
    );
    await expect(content).toHaveAttribute("aria-readonly", "true");
    await content.focus();
    await page.evaluate(() => {
      delete document.body.dataset.documentLockCopied;
      document.addEventListener(
        "copy",
        (event) => {
          if (event.isTrusted) {
            document.body.dataset.documentLockCopied = event.clipboardData?.getData("text/plain");
          }
          event.preventDefault();
        },
        { once: true },
      );
    });
    await page.keyboard.press("ControlOrMeta+c");
    await expect(page.locator("body")).toHaveAttribute("data-document-lock-copied", text);
    expect(await snapshot(page)).toMatchObject({
      mode,
      markdown: before.markdown,
      contentRevision: before.contentRevision,
    });
  }
});

test("IME preserves the draft while a queued edit is cancelled before locking", async ({
  page,
}) => {
  await openFixture(page);
  await page.evaluate(() => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.setCompositionActive(true);
    const queued = bridge.applyExternalEdit("stale replacement");
    if (queued.status !== "queued-composition") throw new Error(`Unexpected ${queued.status}`);
    void queued.settled.then((result) =>
      document.body.setAttribute("data-queued-edit-status", result.status),
    );
    void bridge.dispatchCommand("file.lockEditing");
  });
  await expect(page.locator("body")).toHaveAttribute("data-queued-edit-status", "cancelled");
  await expect(page.getByTestId("title-bar-unlock")).toHaveCount(0);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setCompositionActive(false));
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  await page.getByTestId("title-bar-unlock").press("Space");
  await expect(page.getByTestId("title-bar-unlock")).toHaveCount(0);
  expect((await snapshot(page)).markdown).toBe(ARTICLE);
});

for (const platform of ["windows", "linux"]) {
  test(`${platform} simulation uses a keyboard-accessible 40px menu row and native title prefix`, async ({
    page,
    browserName,
  }, testInfo) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await page.addInitScript((os) => {
      Object.defineProperty(navigator, "platform", {
        value: os === "windows" ? "Win32" : "Linux x86_64",
      });
      Object.defineProperty(navigator, "userAgent", {
        value: os === "windows" ? "Windows NT 10.0" : "Linux x86_64",
      });
      Object.defineProperty(navigator, "userAgentData", { value: { platform: os } });
    }, platform);
    await openFixture(page, platform);
    const row = page.getByTestId("native-title-bar-actions");
    const more = row.getByRole("button", { name: "更多操作" });
    const content = page.locator(".cm-content");
    expect(await more.boundingBox()).toMatchObject({ width: 40, height: 40 });
    expect(await row.boundingBox()).toMatchObject({ height: 40 });
    const key = browserName === "webkit" ? "Alt+Tab" : "Tab";
    await tabTo(page, more, key);
    expect(await more.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${platform}-more-tab-focus.png`) });
    await page.keyboard.press(key);
    await tabTo(page, more, `Shift+${key}`);
    await more.press("Enter");
    await expect(page.getByRole("menuitem", { name: "锁定编辑" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await more.press("Space");
    await page.keyboard.press("Enter");
    await expect(content).toHaveAttribute("aria-readonly", "true");
    await expect(page).toHaveTitle(`已锁定 · ${LONG_NAME}`);
    await expect(content).toBeFocused();
    await dispatch(page, "editor.find");
    await expect(page.locator(".cm-search-liquid-panel")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${platform}-locked-find.png`) });
    await page.keyboard.press("Control+k");
    const palette = page.getByLabel(/命令搜索|Command search/);
    await expect(palette).toBeVisible();
    await palette.fill("解锁编辑");
    await palette.press("Enter");
    await expect(content).not.toHaveAttribute("aria-readonly", "true");
    await expect(content).toBeFocused();
    await expect(page).toHaveTitle(LONG_NAME);
  });
}

test("settles a table draft before locking and lets Save As keep the current lock", async ({
  page,
}, testInfo) => {
  await openFixture(page);
  const tableCell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
  await tableCell.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" kept");
  await expect(tableCell).toContainText("kept");
  await dispatch(page, "file.lockEditing");
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  const locked = await snapshot(page);
  expect(locked.markdown).toContain("kept");
  await expect(tableCell).toHaveAttribute("contenteditable", "false");
  await tableCell.click();
  await page.keyboard.insertText(" refused");
  expect((await snapshot(page)).markdown).toBe(locked.markdown);
  await page.screenshot({ path: testInfo.outputPath("macos-locked-table.png") });
  const savePath = "/fixtures/saved-by-lock-test.mdx";
  await page.evaluate(async (path) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.enqueueSaveBehavior({ status: "success", actualPath: path });
    await bridge.save(true);
  }, savePath);
  expect(await snapshot(page)).toMatchObject({
    filePath: savePath,
    markdown: locked.markdown,
    isDirty: false,
  });
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.createNewDocument());
  await expect(page.locator(".cm-content")).not.toHaveAttribute("aria-readonly", "true");
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await page.evaluate(
    (path) => window.__MD_EDITOR_E2E__!.replaceDocument("Reopened fixture", path),
    savePath,
  );
  const reloadedEditor = page.locator(".cm-content");
  await expect(reloadedEditor).not.toHaveAttribute("aria-readonly", "true");
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setSelection(0, 0));
  await reloadedEditor.focus();
  await page.keyboard.insertText("Edited after restart. ");
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ markdown: "Edited after restart. Reopened fixture", isDirty: true });
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme} locked title preserves the 559/560 breakpoint and update status`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 643, height: 520 });
    await openFixture(page);
    await page.evaluate(() => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.applyExternalEdit("# Dirty fixture\n");
      bridge.setUpdateStatusOverride({
        currentVersion: "0.32.3",
        latestVersion: "0.33.0",
        state: "available",
      });
    });
    await menuToggle(page, false);
    const label = page.getByTestId("title-bar-update-label");
    const lock = page.getByTestId("title-bar-unlock");
    const title = page.locator("[data-sidebar-flip-title]");
    const width = () =>
      title.evaluate((element) => {
        const bar = element.parentElement!;
        const style = getComputedStyle(bar);
        return bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
    expect(await width()).toBe(559);
    await expect(label).toBeHidden();
    await expect(page.getByTestId("title-bar-dirty-dot")).toBeVisible();
    await expect(page.getByTestId("title-bar-file-extension")).toBeVisible();
    const actions = await page.getByTestId("title-bar-actions").boundingBox();
    const button = await lock.boundingBox();
    expect(actions!.x - (button!.x + button!.width)).toBeGreaterThanOrEqual(8);
    await expect(page.getByTestId("document-lock-announcement")).toHaveText("已锁定编辑。");
    await page.screenshot({ path: testInfo.outputPath(`${colorScheme}-559-available.png`) });
    await page.setViewportSize({ width: 644, height: 520 });
    expect(await width()).toBe(560);
    await expect(label).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${colorScheme}-560-available.png`) });
    await page.setViewportSize({ width: 643, height: 520 });
    await page.evaluate(() =>
      window.__MD_EDITOR_E2E__!.setUpdateStatusOverride({
        currentVersion: "0.32.3",
        latestVersion: "0.33.0",
        state: "downloaded",
      }),
    );
    await expect(label).toBeVisible();
    await expect(page.getByTestId("title-bar-file-base")).toBeVisible();
    await expect(page.getByText(/已下载完成/u)).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath(`${colorScheme}-559-downloaded.png`) });
  });
}

test("960×520 keeps the locked title visible beside a 420px sidebar and inside the drawer layout", async ({
  page,
  browserName,
}, testInfo) => {
  await page.setViewportSize({ width: 960, height: 520 });
  await openFixture(page);
  const handle = page.locator(
    '[role="separator"][aria-orientation="vertical"][aria-valuemax="420"]',
  );
  await expect(handle).toHaveCount(1);
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(420, 300, { steps: 12 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "420");
  await menuToggle(page, false);
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  await expect(page.getByTestId("title-bar-file-extension")).toHaveText(".mdx");
  await page.screenshot({ path: testInfo.outputPath("macos-960-sidebar-420.png") });
  await page.setViewportSize({ width: 760, height: 520 });
  const drawer = page.locator("[data-sidebar-surface]");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  await page.getByRole("button", { name: "显示侧栏" }).click();
  const main = page.locator("section:has([data-sidebar-flip-content])");
  await expect(main).toHaveAttribute("inert", "");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  await expect
    .poll(async () => {
      const drawerBounds = await drawer.boundingBox();
      return drawerBounds && { x: drawerBounds.x, width: drawerBounds.width };
    })
    .toEqual({ x: 0, width: 420 });
  const backdrop = page.getByRole("button", { name: "关闭侧栏" });
  const key = browserName === "webkit" ? "Alt+Tab" : "Tab";
  await tabTo(page, backdrop, `Shift+${key}`);
  await page.screenshot({ path: testInfo.outputPath("macos-760-drawer.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  await expect.poll(async () => (await drawer.boundingBox())?.width ?? 0).toBe(0);
  await expect(main).not.toHaveAttribute("inert", "");
  await expect(page.locator(".cm-content")).toBeFocused();
  const unlock = page.getByTestId("title-bar-unlock");
  await tabTo(page, unlock, `Shift+${key}`);
  await page.keyboard.press(`Shift+${key}`);
  await tabTo(page, unlock, key);
  await expect(unlock).toBeFocused();
  expect(
    await page
      .getByTestId("title-bar-unlock")
      .evaluate((button) => button.matches(":focus-visible")),
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("macos-760-closed-unlock-tab-focus.png") });
});

const metrics = (target: Page) =>
  target.locator(".cm-scroller").evaluate((scroller) => {
    const viewport = scroller.getBoundingClientRect();
    const visible = [...scroller.querySelectorAll(".cm-line")].filter((line) => {
      const rect = line.getBoundingClientRect();
      return rect.y >= viewport.y && rect.bottom <= viewport.bottom;
    });
    return {
      viewport: viewport.height,
      top: scroller.scrollTop,
      firstVisible: visible.at(0)?.textContent,
      count: visible.length,
    };
  });

test("compares archive and candidate at the same document offset and 125 percent layout zoom", async ({
  page,
  browser,
}, testInfo) => {
  const baselineUrl = process.env.INK_LOCK_BASELINE_URL;
  test.skip(!baselineUrl, "requires the locally archived baseline server");
  const baseline = await browser.newPage({
    viewport: { width: 760, height: 520 },
    locale: "zh-CN",
  });
  try {
    await Promise.all([simulateWindows(page), simulateWindows(baseline)]);
    // The archive predates the platform override. Change only its browser fallback,
    // using the same navigator fixture as the candidate. Shell layout code stays intact.
    await baseline.route("**/src/app/AppWindowChrome.tsx*", async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const browserFallback = /if \(!isTauri\(\)\) \{\s*return true;\s*\}/u;
      if (!browserFallback.test(source)) throw new Error("Baseline platform branch not found");
      await route.fulfill({
        response,
        body: source.replace(
          browserFallback,
          "if (!isTauri()) { return navigator.platform === 'MacIntel'; }",
        ),
      });
    });
    await page.setViewportSize({ width: 760, height: 520 });
    await openFixture(page, "windows");
    await baseline.goto(`${baselineUrl}/?e2ePlatform=windows`);
    await expect
      .poll(() => baseline.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
      .toBe(true);
    await baseline.evaluate(
      ({ markdown, path }) => window.__MD_EDITOR_E2E__!.replaceDocument(markdown, path),
      { markdown: ARTICLE, path: PATH },
    );
    await expect(baseline.locator(".cm-content")).toBeVisible();
    for (const target of [baseline, page]) {
      expect(await target.evaluate(() => navigator.platform)).toBe("Win32");
      await expect(target.locator("[data-sidebar-flip-title]")).toHaveCount(0);
    }
    await expect(page.getByTestId("native-title-bar-actions")).toBeVisible();
    await expect(baseline.getByTestId("native-title-bar-actions")).toHaveCount(0);
    const report = [];
    for (const mode of ["source", "wysiwyg"] as const) {
      for (const browserPage of [baseline, page]) {
        await browserPage.evaluate(async (targetMode) => {
          document.documentElement.style.zoom = "1.25";
          const bridge = window.__MD_EDITOR_E2E__!;
          await bridge.setMode(targetMode);
          bridge.scrollToLine(40, { focus: true });
        }, mode);
        await dispatch(browserPage, "editor.find");
        await expect(browserPage.locator(".cm-search-liquid-panel")).toBeVisible();
      }
      const before = await metrics(baseline);
      await page.locator(".cm-scroller").evaluate((scroller, top) => {
        scroller.scrollTop = top;
      }, before.top);
      await expect.poll(async () => (await metrics(page)).top).toBeCloseTo(before.top, 0);
      const candidate = await metrics(page);
      expect(before.viewport - candidate.viewport).toBeCloseTo(50, 0);
      expect(candidate.count).toBeGreaterThan(0);
      expect(candidate.count).toBeLessThanOrEqual(before.count);
      await menuToggle(page, false);
      const locked = await metrics(page);
      expect(locked).toEqual(candidate);
      await baseline.screenshot({ path: testInfo.outputPath(`baseline-windows-${mode}-125.png`) });
      await page.screenshot({
        path: testInfo.outputPath(`candidate-windows-${mode}-125-locked.png`),
      });
      report.push({ mode, baseline: before, candidate, locked });
      await menuToggle(page, true);
    }
    const comparison = testInfo.outputPath("viewport-comparison.json");
    await writeFile(comparison, JSON.stringify(report, null, 2));
    await testInfo.attach("viewport-comparison", {
      path: comparison,
      contentType: "application/json",
    });
  } finally {
    await baseline.close();
  }
});

test("waits for final cell composition after the menu takes focus", async ({ page }, testInfo) => {
  await openFixture(page);
  const cell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
  await cell.click();
  await cell.evaluate((editor) => {
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    editor.textContent = "pending";
  });
  const menu = page.getByRole("button", { name: "更多操作" });
  await menu.click();
  await page.getByRole("menuitem", { name: "锁定编辑" }).click();
  await expect(page.getByTestId("title-bar-unlock")).toHaveCount(0);
  expect((await snapshot(page)).markdown).toBe(ARTICLE);
  await cell.evaluate((editor) => {
    editor.textContent = "组字上屏";
    editor.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: "组字上屏" }),
    );
  });
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  expect((await snapshot(page)).markdown).toContain("| 组字上屏 |");
  await page.screenshot({ path: testInfo.outputPath("macos-locked-table-ime.png") });
});

for (const completion of ["unchanged", "committed", "removed", "blurred"] as const) {
  test(`settles a queued table edit once when the composition is ${completion}`, async ({
    page,
  }) => {
    await openFixture(page);
    const cell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
    await cell.click();
    await cell.evaluate((editor) => {
      editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const result = window.__MD_EDITOR_E2E__!.applyExternalEdit("# Queued replacement");
      if (result.status !== "queued-composition") throw new Error(result.status);
      void result.settled.then(({ status }) => {
        document.body.dataset.tableQueueResult = status;
      });
    });
    await cell.evaluate((editor, kind) => {
      if (kind === "removed") {
        editor.remove();
        return;
      }
      if (kind === "blurred") {
        editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        return;
      }
      if (kind === "committed") editor.textContent = "final cell";
      editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    }, completion);
    await expect(page.locator("body")).toHaveAttribute(
      "data-table-queue-result",
      { unchanged: "applied", committed: "stale", removed: "cancelled", blurred: "cancelled" }[
        completion
      ],
      { timeout: 3000 },
    );
    if (completion === "committed") expect((await snapshot(page)).markdown).toContain("final cell");
  });
}

async function editImageFixtureCell(page: Page) {
  await openFixture(page);
  const cell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
  await cell.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" typed");
  await expect(cell).toContainText("typed");
  expect((await snapshot(page)).markdown).not.toContain("typed");
  return cell;
}

test("persists the pending table cell before saving and inserting a pasted image exactly once", async ({
  page,
}) => {
  const cell = await editImageFixtureCell(page);
  const receipt = await page.evaluate(async () => {
    const bridge = window.__MD_EDITOR_E2E__!;
    let calls = 0;
    let markdownAtStorage = "";
    let bytes = 0;
    const png = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQ0AAAAASUVORK5CYII=",
      ),
      (byte) => byte.charCodeAt(0),
    );
    await bridge.pasteImage(new File([png], "fixture.png", { type: "image/png" }), {
      save: async (input) => {
        calls++;
        bytes = input.bytes.length;
        markdownAtStorage = bridge.getDiagnostics().snapshot.markdown;
        return { src: "assets/fixture.png" };
      },
    });
    return { calls, bytes, markdownAtStorage };
  });
  expect(receipt).toMatchObject({ calls: 1, bytes: 68 });
  expect(receipt.markdownAtStorage).toMatch(/\| .*typed \|/);
  const markdown = (await snapshot(page)).markdown;
  expect(markdown).toBe(
    receipt.markdownAtStorage.replace("typed |", "typed![fixture](assets/fixture.png) |"),
  );
  await expect(page.locator(".cm-md-table-widget")).toHaveCount(1);
  await expect(page.locator(".cm-md-table-widget tbody td")).toHaveCount(2);
  await expect(cell).toContainText("typed![fixture](assets/fixture.png)");
  await expect(cell).toBeFocused();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("file.save"));
  const persisted = await page.evaluate(
    (path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path),
    PATH,
  );
  expect(persisted).toBe(markdown);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await expect.poll(async () => (await snapshot(page)).markdown).toBe(receipt.markdownAtStorage);
  await expect(cell).toContainText("typed");
  await expect(cell).toBeFocused();
});

test("publishes an unnamed table's first-save root before storing its image", async ({ page }) => {
  await openFixture(page);
  await page.evaluate(
    (markdown) => window.__MD_EDITOR_E2E__!.replaceDocument(markdown, null),
    ARTICLE,
  );
  const cell = page.locator("tbody .cm-md-table-widget__cell-editor").first();
  await cell.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" typed");
  await expect(cell).toContainText("typed");
  expect(await snapshot(page)).toMatchObject({ filePath: null });
  expect((await snapshot(page)).markdown).not.toContain("typed");

  const target = "/fixtures/first-save-image.md";
  const observed = await page.evaluate(async (path) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    const initial = bridge.getDiagnostics();
    bridge.enqueueSaveBehavior({ status: "success", actualPath: path });
    const storage: { path: string; session: number | undefined; persisted: string | null }[] = [];
    await bridge.pasteImage(new File(["image"], "fixture.png", { type: "image/png" }), {
      save: async ({ context }) => {
        storage.push({
          path: context.documentPath,
          session: bridge.getDiagnostics().workspaceSession,
          persisted: bridge.readPersistedMarkdown(path),
        });
        return { src: "assets/fixture.png" };
      },
    });
    const after = bridge.getDiagnostics();
    return {
      storage,
      initialSession: initial.workspaceSession,
      finalSession: after.workspaceSession,
      saves: after.platform.nativeSaveCount - initial.platform.nativeSaveCount,
    };
  }, target);

  expect(observed.initialSession).toBe(0);
  expect(observed.storage).toHaveLength(1);
  const stored = observed.storage[0]!;
  expect(stored.path).toBe(target);
  expect(stored.session).not.toBe(observed.initialSession);
  expect(stored.session).toBe(observed.finalSession);
  expect(stored.persisted).toMatch(/\| .*typed \|/);
  expect(stored.persisted).not.toContain("fixture.png");
  expect(observed.saves).toBe(1);
  expect(await snapshot(page)).toMatchObject({
    filePath: target,
    markdown: stored.persisted!.replace("typed |", "typed![fixture](assets/fixture.png) |"),
  });
  await expect(cell).toBeFocused();
});

test("reports image storage failure while preserving the submitted table text", async ({
  page,
}) => {
  await editImageFixtureCell(page);
  const attempts = await page.evaluate(async () => {
    let calls = 0;
    await window
      .__MD_EDITOR_E2E__!.pasteImage(new File(["image"], "fixture.png", { type: "image/png" }), {
        save: async () => {
          calls++;
          throw new Error("Image store fixture failure");
        },
      })
      .catch(() => {});
    return calls;
  });
  expect(attempts).toBe(1);
  await expect(page.getByText("Image store fixture failure")).toBeVisible();
  expect((await snapshot(page)).markdown).toContain("typed");
  expect((await snapshot(page)).markdown).not.toContain("fixture.png");
});

test("does not store or insert an image while table IME is pending", async ({ page }) => {
  const cell = await editImageFixtureCell(page);
  await cell.evaluate((editor) =>
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  const attempts = await page.evaluate(async () => {
    let calls = 0;
    await window
      .__MD_EDITOR_E2E__!.pasteImage(new File(["image"], "fixture.png", { type: "image/png" }), {
        save: async () => {
          calls++;
          return { src: "assets/fixture.png" };
        },
      })
      .catch(() => {});
    return calls;
  });
  expect(attempts).toBe(0);
  expect((await snapshot(page)).markdown).not.toContain("fixture.png");
  await cell.evaluate((editor) =>
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  await expect.poll(async () => (await snapshot(page)).markdown).toContain("typed");
});

test("locked narrow drawer hands keyboard focus to Files and restores it on immediate Escape", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 520 });
  await openFixture(page);
  const handle = page.locator(
    '[role="separator"][aria-orientation="vertical"][aria-valuemax="420"]',
  );
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, 300);
  await page.mouse.down();
  await page.mouse.move(420, 300, { steps: 12 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", "420");
  await menuToggle(page, false);
  await page.setViewportSize({ width: 760, height: 520 });
  const drawer = page.locator("[data-sidebar-surface]");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  const content = page.locator(".cm-content");
  await content.click({ position: { x: 150, y: 35 } });
  await expect(content).toBeFocused();
  const before = await snapshot(page);
  const scroll = (await metrics(page)).top;
  const files = page
    .getByTestId("sidebar-top-tools")
    .getByRole("button", { name: "文件", exact: true });
  await page.keyboard.press("Meta+Shift+b");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  await expect(files).toBeFocused();
  expect(await files.evaluate((node) => getComputedStyle(node).outlineWidth)).toBe("2px");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(content).toBeFocused();
  expect((await snapshot(page)).contentRevision).toBe(before.contentRevision);
  expect((await metrics(page)).top).toBe(scroll);
  await expect(content).toHaveAttribute("aria-readonly", "true");
  await page.keyboard.press("Meta+Shift+b");
  await expect(drawer).toHaveAttribute("aria-hidden", "false");
  await page.keyboard.press("Escape");
  await expect(content).toBeFocused();
});

test("back-to-back drawer Escape preserves the source selection and leaves search and dialogs first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?e2ePlatform=mac");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await page.evaluate(
    async ({ path, markdown }) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles({ [path]: markdown });
      await bridge.openFolder();
    },
    { path: PATH, markdown: ARTICLE },
  );
  await expect.poll(async () => (await snapshot(page)).filePath).toBe(PATH);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
  const drawer = page.locator("[data-sidebar-surface]");
  await page.setViewportSize({ width: 959, height: 520 });
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  const editor = page.locator(".cm-content");
  const files = page
    .getByTestId("sidebar-top-tools")
    .getByRole("button", { name: "文件", exact: true });
  await editor.click({ position: { x: 111, y: 90 } });
  const paragraph = editor.getByText("One line to find.", { exact: true });
  await paragraph.click({ position: { x: 90, y: 8 } });
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");

  const read = () =>
    page.evaluate(() => {
      const { snapshot: documentState, renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
      return {
        anchor: renderer!.selectionAnchor,
        head: renderer!.selectionHead,
        top: document.querySelector(".cm-scroller")!.scrollTop,
        markdown: documentState.markdown,
        revision: documentState.contentRevision,
        locked: document.querySelector(".cm-content")!.getAttribute("aria-readonly"),
      };
    });
  const before = await read();
  expect(before.anchor).toBeGreaterThan(before.head!);
  for (let iteration = 0; iteration < 5; iteration++) {
    await page.keyboard.press("Meta+Shift+b");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveAttribute("aria-hidden", "true");
    await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
    await expect(editor).toBeFocused();
    expect(await read()).toEqual(before);
  }

  await page.keyboard.press("Meta+Shift+b");
  await expect(files).toBeFocused();
  await page.keyboard.press("Meta+k");
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modal).toBeHidden();
  await expect(drawer).toHaveAttribute("aria-hidden", "false");
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  const input = page.getByRole("searchbox");
  await input.pressSequentially("probe");
  await expect(input).toHaveValue("probe");
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(drawer).toHaveAttribute("aria-hidden", "false");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(editor).toBeFocused();
  expect(await read()).toEqual(before);
});

test("drawer Escape on the welcome page returns focus to the reveal button", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await page.goto("/?e2ePlatform=mac");
  const drawer = page.locator("[data-sidebar-surface]");
  const reveal = page.getByTestId("sidebar-reveal-handle");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await reveal.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(reveal).toBeFocused();

  await page.keyboard.press("Enter");
  const files = page
    .getByTestId("sidebar-top-tools")
    .getByRole("button", { name: "文件", exact: true });
  await expect(files).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(reveal).toBeFocused();
  await expect(page.locator("#welcome-title")).toBeVisible();
});

test("sidebar shortcut preserves wide focus and hands off at the 959px drawer boundary in source mode", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 960, height: 520 });
  await openFixture(page);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
  const content = page.locator(".cm-content");
  const drawer = page.locator("[data-sidebar-surface]");
  await content.click({ position: { x: 140, y: 40 } });
  await page.keyboard.press("Meta+Shift+b");
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await page.keyboard.press("Meta+Shift+b");
  await expect(drawer).toHaveAttribute("aria-hidden", "false");
  await expect(content).toBeFocused();
  await page.setViewportSize({ width: 959, height: 520 });
  await expect(drawer).toHaveAttribute("aria-hidden", "true");
  await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
  await page.keyboard.press("Shift+ArrowRight");
  const selection = await page.evaluate(() => window.getSelection()?.toString());
  const top = (await metrics(page)).top;
  await page.keyboard.press("Meta+Shift+b");
  const files = page
    .getByTestId("sidebar-top-tools")
    .getByRole("button", { name: "文件", exact: true });
  await expect(files).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("source-mode-959-drawer-focus.png") });
  await page.keyboard.press("Escape");
  await expect(content).toBeFocused();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(selection);
  expect((await metrics(page)).top).toBe(top);
});

test("the desktop drawer, mask, and inert region switch together at 960 CSS pixels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 961, height: 520 });
  await openFixture(page);
  const drawer = page.locator("[data-sidebar-surface]");
  const region = page.locator("[data-sidebar-editor-region]");
  const mask = page.getByRole("button", { name: "关闭侧栏", exact: true });

  // Visit the breakpoint in both directions with the sidebar already open.
  let wasNarrow = false;
  for (const width of [961, 960, 959, 958, 760, 959, 960, 959, 961]) {
    const narrow = width < 960;
    await page.setViewportSize({ width, height: 520 });
    if (narrow && !wasNarrow) {
      await expect(drawer).toHaveAttribute("aria-hidden", "true");
      await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
      await page.keyboard.press("Meta+Shift+b");
    }
    wasNarrow = narrow;
    await expect(drawer).toHaveAttribute("aria-hidden", "false");
    await expect(drawer).toHaveAttribute("data-panel-motion", "idle");
    await expect(drawer).toHaveCSS("position", narrow ? "fixed" : "relative");
    if (narrow) {
      await expect(mask).toBeVisible();
      await expect(region).toHaveAttribute("inert", "");
    } else {
      await expect(mask).toBeHidden();
      await expect(region).not.toHaveAttribute("inert");
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("WebKit plain Tab observation keeps the simulated native menu gap separate", async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName !== "webkit", "records the WebKit default keyboard path");
  await simulateWindows(page);
  await openFixture(page, "windows");
  const more = page
    .getByTestId("native-title-bar-actions")
    .getByRole("button", { name: "更多操作" });
  const trace: string[] = [];
  for (let count = 0; count < 24; count++) {
    await page.keyboard.press("Tab");
    trace.push(
      await page.evaluate(
        () =>
          document.activeElement?.getAttribute("aria-label") ??
          document.activeElement?.tagName ??
          "",
      ),
    );
  }
  await writeFile(testInfo.outputPath("webkit-plain-tab.json"), JSON.stringify(trace, null, 2));
  expect(trace).not.toContain("更多操作");
  await tabTo(page, more, "Alt+Tab");
  await expect(more).toBeFocused();
});
