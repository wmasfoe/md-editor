import { expect, test, type Locator, type Page } from "@playwright/test";

const FIXTURE_PATH = "/fixtures/m1-s2-media.md";
const TASK_PATH = "/fixtures/inkpoint-task-checkbox.md";

const TASK_MARKDOWN = [
  "- [ ] Alpha task",
  "- [x] Bravo task",
  "- [ ] Charlie task",
  "  - [ ] Nested task",
  "    - [x] Deep done",
  "  - Plain nested",
  "- plain item",
  "1. [ ] Ordered task",
  "* [x] Star done",
  "> - [ ] Quoted task",
  "",
].join("\n");

const SCROLL_LINES = Array.from({ length: 92 }, (_, index) => `Line ${index + 1}`);
const SCROLL_MARKDOWN = ["- [ ] Top task", ...SCROLL_LINES, "- [ ] Bottom task", ""].join("\n");

const UNDO_KEY = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO_KEY = process.platform === "darwin" ? "Meta+Shift+z" : "Control+y";
const UNDO_SELECTION_KEY = process.platform === "darwin" ? "Meta+u" : "Control+u";
// macOS 的 historyKeymap redoSelection（Mod-Shift-u）被格式化快捷键 format.bulletList
// （同一 chord 且 Prec.high）覆盖，属既有产品快捷键冲突；实际按键仅 Linux 可用 Alt-u，
// macOS 的 redoSelection 命令级覆盖由 packages/editor 集成测试验证。
const LINUX_REDO_SELECTION_KEYS = process.platform === "darwin" ? [] : ["Alt+u"];

async function openTaskPage(
  page: Page,
  colorScheme: "light" | "dark",
  markdown: string,
): Promise<void> {
  await page.emulateMedia({ colorScheme });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await expect(page.locator("#welcome-title")).toBeVisible();
  await page.evaluate((path) => window.__MD_EDITOR_E2E__!.openFixture(path), FIXTURE_PATH);
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await page.evaluate(
    ({ source, path }) => window.__MD_EDITOR_E2E__!.replaceDocument(source, path),
    { source: markdown, path: TASK_PATH },
  );
  await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(markdown);
  await expect.poll(async () => (await diagnostics(page)).renderer?.mode).toBe("wysiwyg");
}

async function diagnostics(page: Page) {
  return page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics());
}

async function rendererDiagnostics(page: Page) {
  const renderer = (await diagnostics(page)).renderer;
  if (!renderer) {
    throw new Error("Renderer diagnostics are unavailable.");
  }
  return renderer;
}

async function checkboxForText(page: Page, text: string): Promise<Locator> {
  return page.locator(".cm-md-block-line", { hasText: text }).locator(".cm-md-task-checkbox");
}

async function checkboxBox(page: Page, text: string) {
  const box = await (await checkboxForText(page, text)).boundingBox();
  if (!box) {
    throw new Error(`Task checkbox is not visible: ${text}`);
  }
  return box;
}

async function clickTaskCenter(page: Page, text: string): Promise<void> {
  const box = await checkboxBox(page, text);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function waitForMarkdown(page: Page, markdown: string): Promise<void> {
  await expect.poll(async () => (await diagnostics(page)).renderer?.markdown).toBe(markdown);
}

async function scrollEditorToBottom(page: Page): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".cm-scroller");
        if (!scroller) return 0;
        scroller.scrollTop = scroller.scrollHeight;
        scroller.dispatchEvent(new Event("scroll"));
        return scroller.scrollTop;
      }),
    )
    .toBeGreaterThan(1000);
  await expect.poll(async () => (await rendererDiagnostics(page)).scrollTop).toBeGreaterThan(1000);
}

interface ProtectedHistoryStepExpectation {
  readonly markdown: string;
  readonly scrollTop: number;
  readonly selection: number;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

async function expectProtectedHistoryStep(
  page: Page,
  action: () => Promise<void>,
  expected: ProtectedHistoryStepExpectation,
  previous: Awaited<ReturnType<typeof rendererDiagnostics>>,
) {
  await action();
  await waitForMarkdown(page, expected.markdown);
  const after = await rendererDiagnostics(page);
  expect(after.focused).toBe(true);
  expect(after.scrollTop).toBeCloseTo(expected.scrollTop, 0);
  expect(after.selectionAnchor).toBe(expected.selection);
  expect(after.selectionHead).toBe(expected.selection);
  expect(after.documentTransactionCount).toBe(previous.documentTransactionCount + 1);
  expect(after.undoDepth).toBe(expected.undoDepth);
  expect(after.redoDepth).toBe(expected.redoDepth);
  expect(after.wysiwyg.dirtyBlockRebuildCount).toBe(previous.wysiwyg.dirtyBlockRebuildCount + 1);
  expect(after.wysiwyg.fullIndexBuildCount).toBe(previous.wysiwyg.fullIndexBuildCount);
  return after;
}

function parseRgb(color: string): readonly [number, number, number] {
  const channels = color
    .match(/[\d.]+/gu)
    ?.slice(0, 3)
    .map(Number);
  if (!channels || channels.length < 3) {
    throw new Error(`Unable to parse CSS color: ${color}`);
  }
  return [channels[0]!, channels[1]!, channels[2]!];
}

function luminance(color: string): number {
  const [red, green, blue] = parseRgb(color).map((value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function contrastRatio(foreground: string, background: string): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

interface CheckboxMeasurement {
  readonly checked: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly lineHeight: number;
  readonly lineTop: number;
  readonly outerTransform: string;
  readonly pseudoContent: string;
  readonly pseudoPosition: string;
  readonly pseudoPointerEvents: string;
  readonly pseudoTransform: string;
  readonly pseudoBackground: string;
  readonly pseudoBorder: string;
  readonly pseudoColor: string;
}

async function measureCheckbox(page: Page, text: string): Promise<CheckboxMeasurement> {
  const locator = await checkboxForText(page, text);
  return locator.evaluate((element) => {
    const checkbox = element as HTMLElement;
    const line = checkbox.closest<HTMLElement>(".cm-line");
    const rect = checkbox.getBoundingClientRect();
    const lineRect = line?.getBoundingClientRect();
    const outer = getComputedStyle(checkbox);
    const pseudo = getComputedStyle(checkbox, "::after");
    return {
      checked: checkbox.getAttribute("aria-checked"),
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      lineHeight: lineRect?.height ?? 0,
      lineTop: lineRect?.top ?? 0,
      outerTransform: outer.transform,
      pseudoContent: pseudo.content,
      pseudoPosition: pseudo.position,
      pseudoPointerEvents: pseudo.pointerEvents,
      pseudoTransform: pseudo.transform,
      pseudoBackground: pseudo.backgroundColor,
      pseudoBorder: pseudo.borderTopColor,
      pseudoColor: pseudo.color,
    };
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`WYSIWYG task checkbox interactions (${colorScheme})`, () => {
    test("geometry, hit area, hover contrast, and duplicate bullet removal stay stable", async ({
      page,
    }) => {
      await openTaskPage(page, colorScheme, TASK_MARKDOWN);
      await expect(page.locator(".cm-md-task-checkbox")).toHaveCount(8);
      await expect(page.locator(".cm-md-block-marker--list-item-unordered")).toHaveCount(2);
      await expect(page.locator(".cm-md-block-marker--list-item-ordered")).toHaveCount(1);
      await expect(page.locator(".cm-md-block-marker--list-item-ordered")).toHaveText("1.");

      const theme = await page.evaluate(() => ({
        builtin: document.documentElement.dataset.themeBuiltin,
        scheme: document.documentElement.dataset.themeScheme,
      }));
      expect(theme).toEqual({
        builtin: colorScheme === "light" ? "paper-light" : "charcoal-dark",
        scheme: colorScheme,
      });

      const taskLineTexts = await page
        .locator(".cm-line")
        .evaluateAll((lines) =>
          lines
            .filter((line) => line.querySelector(".cm-md-task-checkbox"))
            .map((line) => line.textContent ?? ""),
        );
      expect(taskLineTexts).toHaveLength(8);
      for (const text of taskLineTexts) {
        expect(text).not.toContain("•");
      }

      const alphaBefore = await measureCheckbox(page, "Alpha task");
      const bravoBefore = await measureCheckbox(page, "Bravo task");
      const nestedBefore = await measureCheckbox(page, "Nested task");
      const deepBefore = await measureCheckbox(page, "Deep done");
      const allBefore = await page.locator(".cm-md-task-checkbox").evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          const line = element.closest<HTMLElement>(".cm-line")!.getBoundingClientRect();
          return {
            width: rect.width,
            height: rect.height,
            relY: rect.y - line.top,
            lineHeight: line.height,
          };
        }),
      );
      expect(new Set(allBefore.map((item) => `${item.width}x${item.height}`)).size).toBe(1);
      expect(
        Math.max(...allBefore.map((item) => item.relY)) -
          Math.min(...allBefore.map((item) => item.relY)),
      ).toBeLessThan(0.05);
      expect(alphaBefore.x).toBeCloseTo(bravoBefore.x, 3);
      expect(alphaBefore.width).toBeCloseTo(bravoBefore.width, 3);
      expect(alphaBefore.height).toBeCloseTo(bravoBefore.height, 3);
      expect(nestedBefore.x).toBeGreaterThan(alphaBefore.x + 4);
      expect(deepBefore.x).toBeGreaterThan(nestedBefore.x + 4);
      // Checked/unchecked share the same baseline and fixed pseudo-element visual box.
      expect(alphaBefore.checked).toBe("false");
      expect(bravoBefore.checked).toBe("true");
      expect(alphaBefore.y).toBeCloseTo(bravoBefore.y - alphaBefore.lineHeight, 2);
      expect(alphaBefore.pseudoPosition).toBe("absolute");
      expect(alphaBefore.pseudoPointerEvents).toBe("none");
      expect(alphaBefore.outerTransform).toBe("none");
      expect(bravoBefore.pseudoContent).toContain("✓");

      const transactionBefore = (await rendererDiagnostics(page)).documentTransactionCount;
      await clickTaskCenter(page, "Alpha task");
      await expect
        .poll(async () => (await measureCheckbox(page, "Alpha task")).checked)
        .toBe("true");
      const alphaAfter = await measureCheckbox(page, "Alpha task");
      expect(alphaAfter.x).toBeCloseTo(alphaBefore.x, 3);
      expect(alphaAfter.y).toBeCloseTo(alphaBefore.y, 3);
      expect(alphaAfter.width).toBeCloseTo(alphaBefore.width, 3);
      expect(alphaAfter.height).toBeCloseTo(alphaBefore.height, 3);
      expect(alphaAfter.lineHeight).toBeCloseTo(alphaBefore.lineHeight, 3);
      expect(alphaAfter.pseudoContent).toContain("✓");
      expect((await rendererDiagnostics(page)).documentTransactionCount).toBe(
        transactionBefore + 1,
      );

      // Pressing at the inner bottom edge must keep the outer hit area fixed and
      // only scale the internal visual; the edge release must still toggle once.
      const charlieBox = await checkboxBox(page, "Charlie task");
      const edgeX = charlieBox.x + charlieBox.width / 2;
      const edgeY = charlieBox.y + charlieBox.height - 1;
      await page.mouse.move(edgeX, edgeY);
      await page.mouse.down();
      await page.waitForTimeout(50);
      const pressed = await (
        await checkboxForText(page, "Charlie task")
      ).evaluate(
        (element, point) => {
          const checkbox = element as HTMLElement;
          const rect = checkbox.getBoundingClientRect();
          const outer = getComputedStyle(checkbox);
          const pseudo = getComputedStyle(checkbox, "::after");
          const hit = document.elementFromPoint(point.x, point.y);
          return {
            width: rect.width,
            height: rect.height,
            outerTransform: outer.transform,
            pseudoTransform: pseudo.transform,
            hitIsCheckbox: hit === checkbox || checkbox.contains(hit),
          };
        },
        { x: edgeX, y: edgeY },
      );
      expect(pressed.width).toBeCloseTo(charlieBox.width, 3);
      expect(pressed.height).toBeCloseTo(charlieBox.height, 3);
      expect(pressed.outerTransform).toBe("none");
      expect(pressed.pseudoTransform).not.toBe("none");
      expect(pressed.hitIsCheckbox).toBe(true);
      await page.mouse.up();
      await expect
        .poll(async () => (await measureCheckbox(page, "Charlie task")).checked)
        .toBe("true");

      // Checked hover must retain the filled primary state and readable checkmark
      // in both light (paper) and dark (charcoal) themes.
      await page.mouse.move(10, 10);
      await page.waitForTimeout(180);
      const bravoIdle = await measureCheckbox(page, "Bravo task");
      const bravoCenterBox = await checkboxBox(page, "Bravo task");
      await page.mouse.move(
        bravoCenterBox.x + bravoCenterBox.width / 2,
        bravoCenterBox.y + bravoCenterBox.height / 2,
      );
      await page.waitForTimeout(180);
      const bravoHover = await measureCheckbox(page, "Bravo task");
      expect(bravoHover.pseudoBackground).toBe(bravoIdle.pseudoBackground);
      expect(bravoHover.pseudoBorder).toBe(bravoIdle.pseudoBorder);
      expect(
        contrastRatio(bravoHover.pseudoColor, bravoHover.pseudoBackground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(bravoHover.pseudoContent).toContain("✓");
      await page.mouse.move(10, 10);
      await page.waitForTimeout(180);
      const bravoAfterLeave = await measureCheckbox(page, "Bravo task");
      expect(bravoAfterLeave.pseudoBackground).toBe(bravoIdle.pseudoBackground);
    });

    test("focus, selection preservation, and task-toggle undo/redo keep the viewport stable", async ({
      page,
    }) => {
      await openTaskPage(page, colorScheme, SCROLL_MARKDOWN);
      const topHead = SCROLL_MARKDOWN.indexOf("Top task");
      await page.evaluate(
        (position) => window.__MD_EDITOR_E2E__!.setSelection(position, position),
        topHead,
      );
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect
        .poll(async () => page.evaluate(() => document.activeElement?.className ?? ""))
        .not.toContain("cm-content");
      await scrollEditorToBottom(page);
      await expect(page.locator(".cm-line", { hasText: "Bottom task" })).toHaveCount(1);

      const before = await rendererDiagnostics(page);
      const bottomBox = await checkboxBox(page, "Bottom task");
      await page.mouse.click(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2);
      const checkedMarkdown = SCROLL_MARKDOWN.replace("- [ ] Bottom task", "- [x] Bottom task");
      await waitForMarkdown(page, checkedMarkdown);
      const afterClick = await rendererDiagnostics(page);
      expect(afterClick.focused).toBe(true);
      expect(await page.evaluate(() => document.activeElement?.className ?? "")).toContain(
        "cm-content",
      );
      expect(afterClick.scrollTop).toBeCloseTo(before.scrollTop, 0);
      expect(afterClick.selectionAnchor).toBe(topHead);
      expect(afterClick.selectionHead).toBe(topHead);
      expect(afterClick.documentTransactionCount).toBe(before.documentTransactionCount + 1);
      expect(afterClick.undoDepth).toBe(before.undoDepth + 1);
      expect(afterClick.wysiwyg.dirtyBlockRebuildCount).toBe(
        before.wysiwyg.dirtyBlockRebuildCount + 1,
      );

      await page.keyboard.press(UNDO_KEY);
      await waitForMarkdown(page, SCROLL_MARKDOWN);
      const afterUndo = await rendererDiagnostics(page);
      expect(afterUndo.scrollTop).toBeCloseTo(before.scrollTop, 0);
      expect(afterUndo.selectionAnchor).toBe(topHead);
      expect(afterUndo.selectionHead).toBe(topHead);
      expect(afterUndo.documentTransactionCount).toBe(afterClick.documentTransactionCount + 1);
      expect(afterUndo.undoDepth).toBe(before.undoDepth);
      expect(afterUndo.redoDepth).toBe(before.redoDepth + 1);
      expect(afterUndo.wysiwyg.dirtyBlockRebuildCount).toBe(
        afterClick.wysiwyg.dirtyBlockRebuildCount + 1,
      );
      expect(afterUndo.wysiwyg.fullIndexBuildCount).toBe(afterClick.wysiwyg.fullIndexBuildCount);

      await page.keyboard.press(REDO_KEY);
      await waitForMarkdown(page, checkedMarkdown);
      const afterRedo = await rendererDiagnostics(page);
      expect(afterRedo.scrollTop).toBeCloseTo(before.scrollTop, 0);
      expect(afterRedo.selectionAnchor).toBe(topHead);
      expect(afterRedo.selectionHead).toBe(topHead);
      expect(afterRedo.documentTransactionCount).toBe(afterUndo.documentTransactionCount + 1);
      expect(afterRedo.undoDepth).toBe(before.undoDepth + 1);
      expect(afterRedo.redoDepth).toBe(before.redoDepth);
      expect(afterRedo.wysiwyg.dirtyBlockRebuildCount).toBe(
        afterUndo.wysiwyg.dirtyBlockRebuildCount + 1,
      );
      expect(afterRedo.wysiwyg.fullIndexBuildCount).toBe(afterUndo.wysiwyg.fullIndexBuildCount);

      // A subsequent ordinary programmatic scroll must not be swallowed by the
      // one-shot task-history suppression consumed for the redo state.
      const suppressedScrollTop = afterRedo.scrollTop;
      await page.evaluate(() => {
        if (!window.__MD_EDITOR_E2E__!.scrollToLine(1, { select: true, focus: true })) {
          throw new Error("scrollToLine failed.");
        }
      });
      await expect
        .poll(async () => (await rendererDiagnostics(page)).scrollTop)
        .toBeLessThan(suppressedScrollTop - 500);

      // Normal editing undo/redo remains functional alongside task-toggle history.
      const endPosition = checkedMarkdown.length - 1;
      await page.evaluate(
        (position) => window.__MD_EDITOR_E2E__!.setSelection(position, position),
        endPosition,
      );
      await page.keyboard.type("!");
      const editedMarkdown = checkedMarkdown.replace("Bottom task\n", "Bottom task!\n");
      await waitForMarkdown(page, editedMarkdown);
      await page.keyboard.press(UNDO_KEY);
      await waitForMarkdown(page, checkedMarkdown);
      await page.keyboard.press(REDO_KEY);
      await waitForMarkdown(page, editedMarkdown);
    });

    test("selection history, beforeinput history, and controller undo keep the remote task viewport stable", async ({
      page,
    }) => {
      await openTaskPage(page, colorScheme, SCROLL_MARKDOWN);
      const topHead = SCROLL_MARKDOWN.indexOf("Top task");
      await page.evaluate(
        (position) => window.__MD_EDITOR_E2E__!.setSelection(position, position),
        topHead,
      );
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await scrollEditorToBottom(page);
      await expect(page.locator(".cm-line", { hasText: "Bottom task" })).toHaveCount(1);

      const before = await rendererDiagnostics(page);
      const bottomBox = await checkboxBox(page, "Bottom task");
      await page.mouse.click(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2);
      const checkedMarkdown = SCROLL_MARKDOWN.replace("- [ ] Bottom task", "- [x] Bottom task");
      await waitForMarkdown(page, checkedMarkdown);
      const afterClick = await rendererDiagnostics(page);
      expect(afterClick.scrollTop).toBeCloseTo(before.scrollTop, 0);
      expect(afterClick.selectionAnchor).toBe(topHead);
      expect(afterClick.selectionHead).toBe(topHead);
      expect(afterClick.documentTransactionCount).toBe(before.documentTransactionCount + 1);
      expect(afterClick.undoDepth).toBe(before.undoDepth + 1);
      expect(afterClick.wysiwyg.dirtyBlockRebuildCount).toBe(
        before.wysiwyg.dirtyBlockRebuildCount + 1,
      );
      const scrollTop = before.scrollTop;

      let previous = await expectProtectedHistoryStep(
        page,
        async () => {
          await page.keyboard.press(UNDO_SELECTION_KEY);
        },
        {
          markdown: SCROLL_MARKDOWN,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth,
          redoDepth: before.redoDepth + 1,
        },
        afterClick,
      );

      previous = await expectProtectedHistoryStep(
        page,
        async () => {
          await page.keyboard.press(REDO_KEY);
        },
        {
          markdown: checkedMarkdown,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth + 1,
          redoDepth: before.redoDepth,
        },
        previous,
      );

      // Linux additionally exercises the redoSelection shortcut (Alt-u).
      for (const redoSelectionKey of LINUX_REDO_SELECTION_KEYS) {
        previous = await expectProtectedHistoryStep(
          page,
          async () => {
            await page.keyboard.press(UNDO_SELECTION_KEY);
          },
          {
            markdown: SCROLL_MARKDOWN,
            scrollTop,
            selection: topHead,
            undoDepth: before.undoDepth,
            redoDepth: before.redoDepth + 1,
          },
          previous,
        );
        previous = await expectProtectedHistoryStep(
          page,
          async () => {
            await page.keyboard.press(redoSelectionKey);
          },
          {
            markdown: checkedMarkdown,
            scrollTop,
            selection: topHead,
            undoDepth: before.undoDepth + 1,
            redoDepth: before.redoDepth,
          },
          previous,
        );
      }

      const dispatchBeforeInput = async (inputType: "historyUndo" | "historyRedo") => {
        const defaultPrevented = await page.evaluate((type) => {
          const content = document.querySelector<HTMLElement>(".cm-content");
          if (!content) throw new Error("Editor contentDOM is unavailable.");
          const event = new InputEvent("beforeinput", {
            inputType: type,
            bubbles: true,
            cancelable: true,
          });
          content.dispatchEvent(event);
          return event.defaultPrevented;
        }, inputType);
        expect(defaultPrevented).toBe(true);
      };

      previous = await expectProtectedHistoryStep(
        page,
        async () => {
          await dispatchBeforeInput("historyUndo");
        },
        {
          markdown: SCROLL_MARKDOWN,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth,
          redoDepth: before.redoDepth + 1,
        },
        previous,
      );

      previous = await expectProtectedHistoryStep(
        page,
        async () => {
          await dispatchBeforeInput("historyRedo");
        },
        {
          markdown: checkedMarkdown,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth + 1,
          redoDepth: before.redoDepth,
        },
        previous,
      );

      // renderer.undo() → controller → executeViewHistory path.
      previous = await expectProtectedHistoryStep(
        page,
        async () => {
          const undone = await page.evaluate(() => window.__MD_EDITOR_E2E__!.undo());
          expect(undone).toBe(true);
        },
        {
          markdown: SCROLL_MARKDOWN,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth,
          redoDepth: before.redoDepth + 1,
        },
        previous,
      );

      previous = await expectProtectedHistoryStep(
        page,
        async () => {
          await dispatchBeforeInput("historyRedo");
        },
        {
          markdown: checkedMarkdown,
          scrollTop,
          selection: topHead,
          undoDepth: before.undoDepth + 1,
          redoDepth: before.redoDepth,
        },
        previous,
      );

      // Ordinary edit undo must still use default scrollIntoView (cursor at the
      // bottom, viewport manually moved to top) and redo must still restore it.
      const endPosition = checkedMarkdown.length - 1;
      await page.evaluate(
        (position) => window.__MD_EDITOR_E2E__!.setSelection(position, position),
        endPosition,
      );
      await page.keyboard.type("!");
      const editedMarkdown = checkedMarkdown.replace("Bottom task\n", "Bottom task!\n");
      await waitForMarkdown(page, editedMarkdown);
      const beforeNormalUndo = await rendererDiagnostics(page);
      await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".cm-scroller");
        if (!scroller) throw new Error("Editor scroller is unavailable.");
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll"));
      });
      await expect.poll(async () => (await rendererDiagnostics(page)).scrollTop).toBeLessThan(100);
      await page.keyboard.press(UNDO_KEY);
      await waitForMarkdown(page, checkedMarkdown);
      await expect
        .poll(async () => (await rendererDiagnostics(page)).scrollTop)
        .toBeGreaterThan(1000);
      const afterNormalUndo = await rendererDiagnostics(page);
      expect(afterNormalUndo.documentTransactionCount).toBe(
        beforeNormalUndo.documentTransactionCount + 1,
      );
      expect(afterNormalUndo.undoDepth).toBe(beforeNormalUndo.undoDepth - 1);
      expect(afterNormalUndo.redoDepth).toBe(beforeNormalUndo.redoDepth + 1);
      expect(afterNormalUndo.wysiwyg.dirtyBlockRebuildCount).toBe(
        beforeNormalUndo.wysiwyg.dirtyBlockRebuildCount + 1,
      );

      await dispatchBeforeInput("historyRedo");
      await waitForMarkdown(page, editedMarkdown);
      const afterNormalRedo = await rendererDiagnostics(page);
      expect(afterNormalRedo.documentTransactionCount).toBe(
        afterNormalUndo.documentTransactionCount + 1,
      );
      expect(afterNormalRedo.undoDepth).toBe(afterNormalUndo.undoDepth + 1);
      expect(afterNormalRedo.redoDepth).toBe(afterNormalUndo.redoDepth - 1);
      expect(afterNormalRedo.wysiwyg.dirtyBlockRebuildCount).toBe(
        afterNormalUndo.wysiwyg.dirtyBlockRebuildCount + 1,
      );
    });

    test("edge holds, rapid double clicks, nested mixed tasks, and mode switches only toggle the target once", async ({
      page,
    }) => {
      await openTaskPage(page, colorScheme, TASK_MARKDOWN);
      let expected = TASK_MARKDOWN;

      // Four inner-edge presses with a hold must each toggle exactly once.
      const edgeOffsets = [
        { dx: 0.5, dy: 1 - 1 / 16 },
        { dx: 1 - 1 / 16, dy: 0.5 },
        { dx: 0.5, dy: 1 / 16 },
        { dx: 1 / 16, dy: 0.5 },
      ];
      let expectedTransactions = (await rendererDiagnostics(page)).documentTransactionCount;
      for (let index = 0; index < edgeOffsets.length; index += 1) {
        const box = await checkboxBox(page, "Alpha task");
        const offset = edgeOffsets[index]!;
        const x = box.x + box.width * offset.dx;
        const y = box.y + box.height * offset.dy;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.waitForTimeout(50);
        await page.mouse.up();
        const checked = index % 2 === 0;
        expected = expected.replace(
          `- [${checked ? " " : "x"}] Alpha task`,
          `- [${checked ? "x" : " "}] Alpha task`,
        );
        await waitForMarkdown(page, expected);
        expectedTransactions += 1;
        expect((await rendererDiagnostics(page)).documentTransactionCount).toBe(
          expectedTransactions,
        );
      }
      await expect
        .poll(async () => (await measureCheckbox(page, "Alpha task")).checked)
        .toBe("false");

      // Rapid double press on the top inner edge must hit the checkbox twice.
      const rapidBox = await checkboxBox(page, "Nested task");
      const rapidX = rapidBox.x + rapidBox.width / 2;
      const rapidY = rapidBox.y + 1;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await page.mouse.move(rapidX, rapidY);
        await page.mouse.down();
        await page.waitForTimeout(10);
        await page.mouse.up();
      }
      await expect
        .poll(async () => (await rendererDiagnostics(page)).documentTransactionCount)
        .toBe(expectedTransactions + 2);
      expect((await rendererDiagnostics(page)).markdown).toBe(expected);
      expectedTransactions += 2;

      // Nested mixed list: clicking a nested task only changes its own line and
      // keeps indentation plus normal list markers untouched.
      const nestedBoxBefore = await checkboxBox(page, "Nested task");
      const alphaBox = await checkboxBox(page, "Alpha task");
      expect(nestedBoxBefore.x).toBeGreaterThan(alphaBox.x + 4);
      await clickTaskCenter(page, "Nested task");
      expected = expected.replace("  - [ ] Nested task", "  - [x] Nested task");
      await waitForMarkdown(page, expected);
      expectedTransactions += 1;
      expect((await rendererDiagnostics(page)).documentTransactionCount).toBe(expectedTransactions);
      const nestedBoxAfter = await checkboxBox(page, "Nested task");
      expect(nestedBoxAfter.x).toBeCloseTo(nestedBoxBefore.x, 3);
      await expect(page.locator(".cm-md-block-marker--list-item-unordered")).toHaveCount(2);

      // Ordered / star / quoted task variants keep their own list syntax.
      await clickTaskCenter(page, "Ordered task");
      expected = expected.replace("1. [ ] Ordered task", "1. [x] Ordered task");
      await waitForMarkdown(page, expected);
      await expect(page.locator(".cm-md-block-marker--list-item-ordered")).toHaveText("1.");
      await clickTaskCenter(page, "Star done");
      expected = expected.replace("* [x] Star done", "* [ ] Star done");
      await waitForMarkdown(page, expected);
      await clickTaskCenter(page, "Quoted task");
      expected = expected.replace("> - [ ] Quoted task", "> - [x] Quoted task");
      await waitForMarkdown(page, expected);

      // Mode round trip: source view reflects the toggle, undo restores it,
      // and WYSIWYG state stays consistent when returning.
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
      await expect.poll(async () => (await rendererDiagnostics(page)).mode).toBe("source");
      expect((await rendererDiagnostics(page)).markdown).toBe(expected);
      await expect(page.locator(".cm-content")).toContainText("- [ ] Alpha task");
      await page.keyboard.press(UNDO_KEY);
      expected = expected.replace("> - [x] Quoted task", "> - [ ] Quoted task");
      await waitForMarkdown(page, expected);
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
      await expect.poll(async () => (await rendererDiagnostics(page)).mode).toBe("wysiwyg");
      await expect
        .poll(async () => (await measureCheckbox(page, "Quoted task")).checked)
        .toBe("false");
      await expect(page.locator(".cm-md-block-marker--list-item-unordered")).toHaveCount(2);
      await clickTaskCenter(page, "Quoted task");
      expected = expected.replace("> - [ ] Quoted task", "> - [x] Quoted task");
      await waitForMarkdown(page, expected);
      expect((await rendererDiagnostics(page)).markdown).toBe(expected);
    });

    test("platform Mod-Shift+U keeps the existing bulletList formatting shortcut", async ({
      page,
    }) => {
      await openTaskPage(page, colorScheme, "Plain line\n");
      const end = "Plain line".length;
      await page.evaluate(
        (position) => window.__MD_EDITOR_E2E__!.setSelection(position, position),
        end,
      );
      const bulletListKey = process.platform === "darwin" ? "Meta+Shift+u" : "Control+Shift+u";
      await page.keyboard.press(bulletListKey);
      await waitForMarkdown(page, "- Plain line\n");
    });
  });
}
