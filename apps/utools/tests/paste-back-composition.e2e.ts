import { expect, test, type Locator, type Page } from "@playwright/test";

const platforms = [
  { os: "macOS", platform: "MacIntel", agent: "Macintosh; Intel Mac OS X", mod: "Meta" },
  { os: "Windows", platform: "Win32", agent: "Windows NT 10.0; Win64; x64", mod: "Control" },
  { os: "Linux", platform: "Linux x86_64", agent: "X11; Linux x86_64", mod: "Control" },
] as const;

type Platform = (typeof platforms)[number];
type ImeSignal = "isComposing" | "compositionstart" | "229";

test.use({ serviceWorkers: "block", acceptDownloads: false });

interface TestBridge {
  enter?: (entry: { code: string; text: string }) => void;
  calls: string[][];
}

declare global {
  interface Window {
    pasteBackTest: TestBridge;
  }
}

async function openSelection(page: Page, fixture: Platform, markdown?: string): Promise<Locator> {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  await page.addInitScript(({ os, platform, agent }) => {
    Object.defineProperties(navigator, {
      platform: { value: platform },
      userAgent: {
        value: `Mozilla/5.0 (${agent}) AppleWebKit/537.36 Chrome/142.0 Safari/537.36`,
      },
      userAgentData: { value: { platform: os } },
    });
    const bridge: TestBridge = { calls: [] };
    window.pasteBackTest = bridge;
    Object.defineProperty(window, "inkpointNodeBridge", {
      value: {
        subscribeLifecycle: (enter: TestBridge["enter"]) => {
          bridge.enter = enter;
          return () => {};
        },
        closeDocument: () => {},
        closeWorkspace: () => {},
      },
    });
    Object.defineProperty(window, "utools", {
      value: {
        hideMainWindowPasteText: (text: string) => {
          bridge.calls.push(["paste", text]);
          return true;
        },
        hideMainWindow: () => bridge.calls.push(["hide"]),
      },
    });
  }, fixture);
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.pasteBackTest.enter));
  await page.evaluate(
    (text) => window.pasteBackTest.enter?.({ code: "edit", text }),
    markdown ?? "selection",
  );
  const content = page.locator(".cm-content");
  if (markdown !== undefined) return content;
  await expect(content).toHaveText("selection");
  await content.click();
  await page.keyboard.press(fixture.mod + "+a");
  await page.keyboard.insertText("hot");
  await expect(content).toHaveText("hot");
  return content;
}

function readLines(content: Locator) {
  return content.locator(".cm-line").allTextContents();
}

function readSelection(content: Locator) {
  return content.evaluate((element) => {
    const selection = window.getSelection();
    const offset = (node: Node | null, position: number) => {
      if (!node || !element.contains(node)) return null;
      const range = document.createRange();
      range.setStart(element, 0);
      range.setEnd(node, position);
      return range.toString().length;
    };
    return {
      anchor: offset(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0),
      head: offset(selection?.focusNode ?? null, selection?.focusOffset ?? 0),
    };
  });
}

function sendImeEnter(content: Locator, input: { mod: Platform["mod"]; signal: ImeSignal }) {
  return content.evaluate((element, { mod, signal }) => {
    if (signal !== "229") {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    }
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
      metaKey: mod === "Meta",
      ctrlKey: mod === "Control",
      isComposing: signal === "isComposing",
      keyCode: signal === "229" ? 229 : 13,
    } as KeyboardEventInit);
    element.dispatchEvent(event);
    if (signal !== "229") {
      element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    }
    return {
      prevented: event.defaultPrevented,
      composing: event.isComposing,
      code: event.keyCode,
    };
  }, input);
}

for (const platform of platforms) {
  const { os, mod } = platform;
  test.describe(os, () => {
    for (const prefix of ["- Item", "> Quote"]) {
      test(`footnote focus mode preserves editing and paste-back in ${prefix}`, async ({
        page,
      }) => {
        const source = `First [^note]\n\n${prefix} [^note]\n\n[^note]: Local definition`;
        const content = await openSelection(page, platform, source);
        const refs = content.locator(
          '.cm-md-default-atom[data-syntax-kind="footnote"]:not(.cm-md-default-atom--block)',
        );
        const go = page.getByRole("button", { name: "跳转到定义" });
        const back = page.getByRole("button", { name: "返回引用" });
        await refs.nth(1).click();
        await expect(go.locator("kbd")).toHaveText("Esc → Tab");
        await page.keyboard.press("Tab");
        await expect(content).toBeFocused();
        await page.keyboard.press(mod + "+z");
        await refs.nth(1).click();
        await expect(go).toBeVisible();
        await expect(refs.nth(1)).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("Escape");
        await expect(go).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(go).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(back).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(back).toBeFocused();
        await page.keyboard.press("Space");
        await expect(content).toBeFocused();
        await expect(refs.nth(1)).toHaveAttribute("aria-selected", "true");
        await expect(refs.first()).toHaveAttribute("aria-selected", "false");
        await page.keyboard.press(mod + "+Enter");
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([["paste", source]]);
      });
    }

    for (const [container, prefix] of [
      ["quote", "> "],
      ["list", "- "],
    ]) {
      test(`returns by Escape then Tab from a definition in a ${container}`, async ({ page }) => {
        const source = `First [^note]\n\nSecond [^note]\n\n${prefix}[^note]: Local definition`;
        const content = await openSelection(page, platform, source);
        const refs = content.locator(
          '.cm-md-default-atom[data-syntax-kind="footnote"]:not(.cm-md-default-atom--block)',
        );
        await refs.nth(1).click();
        const go = page.getByRole("button", { name: "跳转到定义" });
        await expect(go).toBeVisible();
        await page.keyboard.press("Tab");
        await expect(go).toBeFocused();
        await page.keyboard.press("Enter");
        const back = page.getByRole("button", { name: "返回引用" });
        await expect(back.locator("kbd")).toHaveText("Esc → Tab");
        await expect(back).not.toHaveAttribute("aria-keyshortcuts");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Tab");
        await expect(back).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(content).toBeFocused();
        await expect(refs.nth(1)).toHaveAttribute("aria-selected", "true");
        await expect(refs.first()).toHaveAttribute("aria-selected", "false");
        await page.keyboard.press(mod + "+Enter");
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([["paste", source]]);
      });
    }

    test("narrow footnote return stays reachable by Tab without taking over paste-back", async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 420, height: 520 });
      const body = "Long definitions leave no spare room on the writing line. ".repeat(15);
      const source = `First [^note]\n\nSecond [^note]\n\n[^before]: ${body}\n[^note]: Local definition ${body}\n[^after]: ${body}`;
      const content = await openSelection(page, platform, source);
      const references = content.locator(
        '.cm-md-default-atom[data-syntax-kind="footnote"]:not(.cm-md-default-atom--block)',
      );
      const preview = page.getByRole("dialog", { name: "脚注预览" });
      const go = preview.getByRole("button", { name: "跳转到定义" });
      const back = page.getByRole("button", { name: "返回引用" });
      await references.nth(1).click();
      await expect(go).toBeVisible();
      await expect(go).not.toHaveAttribute("aria-keyshortcuts");
      await expect(go.locator("kbd")).toHaveText("Tab");
      await page.keyboard.press("Tab");
      await expect(go).toBeFocused();
      expect(await go.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
      await page.keyboard.press("Enter");
      await expect(back).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(back).toBeFocused();
      expect(await back.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
      await page.screenshot({ path: info.outputPath("footnote-narrow-return-focus.png") });
      await page.keyboard.press("Shift+Tab");
      await expect(content).toBeFocused();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      await expect(references.nth(1)).toHaveAttribute("aria-selected", "true");
      await expect(references.first()).toHaveAttribute("aria-selected", "false");
      await expect(preview).toBeVisible();
      const gap = await preview.evaluate((card) => {
        const anchor = document.querySelector(
          '.cm-md-default-atom--selected[data-syntax-kind="footnote"]',
        )!;
        const rect = anchor.getBoundingClientRect();
        const outline = getComputedStyle(anchor);
        const outset = parseFloat(outline.outlineWidth) + parseFloat(outline.outlineOffset);
        const bounds = card.getBoundingClientRect();
        return card.getAttribute("data-side") === "above"
          ? rect.top - outset - bounds.bottom
          : bounds.top - rect.bottom - outset;
      });
      expect(gap).toBeGreaterThanOrEqual(3.9);
      expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([]);
      await page.screenshot({ path: info.outputPath("footnote-returned.png") });
      await page.keyboard.press(mod + "+Enter");
      expect(await page.evaluate(() => window.pasteBackTest.calls)).toContainEqual([
        "paste",
        source,
      ]);
    });

    for (const signal of ["isComposing", "compositionstart", "229"] as const) {
      test(`IME ${signal} preserves text, selection and history before paste-back`, async ({
        page,
      }) => {
        const content = await openSelection(page, platform);
        await page.keyboard.press("Shift+ArrowLeft");
        const selection = { anchor: 3, head: 2 };
        expect(await readSelection(content)).toEqual(selection);

        expect(await sendImeEnter(content, { mod, signal })).toEqual({
          prevented: false,
          composing: signal === "isComposing",
          code: signal === "229" ? 229 : 13,
        });
        expect(await readLines(content)).toEqual(["hot"]);
        expect(await readSelection(content)).toEqual(selection);
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([]);

        // The very next exact shortcut is a real browser keypress and uses the published Markdown.
        await page.keyboard.press(mod + "+Enter");
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([["paste", "hot"]]);
        expect(await readLines(content)).toEqual(["hot"]);
        expect(await readSelection(content)).toEqual(selection);

        // A stray insertion would consume the first undo instead of reverting the replacement.
        await page.keyboard.press(mod + "+z");
        await expect.poll(() => readLines(content)).toEqual(["selection"]);
        await page.keyboard.press(os === "macOS" ? "Meta+Shift+z" : "Control+y");
        await expect.poll(() => readLines(content)).toEqual(["hot"]);
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([["paste", "hot"]]);
      });
    }

    test("ordinary and modified Enter retain their own behavior", async ({ page }) => {
      const content = await openSelection(page, platform);
      const otherMod = mod === "Meta" ? "Control" : "Meta";
      for (const modifier of [otherMod, mod + "+" + otherMod, mod + "+Alt"]) {
        await page.keyboard.press(modifier + "+Enter");
        expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([]);
      }
      await page.keyboard.press(mod + "+Shift+Enter");
      expect((await readLines(content)).length).toBeGreaterThan(1);
      expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([]);

      await page.keyboard.press(mod + "+z");
      await expect.poll(() => readLines(content)).toEqual(["hot"]);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Enter");
      expect((await readLines(content)).length).toBeGreaterThan(1);
      expect(await page.evaluate(() => window.pasteBackTest.calls)).toEqual([]);
    });
  });
}
