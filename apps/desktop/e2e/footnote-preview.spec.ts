import { expect, test, type Page } from "@playwright/test";
import { loadDoc, readDoc } from "./editor-e2e-helpers";

const atom = '.cm-md-default-atom[data-syntax-kind="footnote"]';
const reference = `${atom}:not(.cm-md-default-atom--block)`;
const layer = ".cm-md-footnote-layer";
const marker = "[^Ref]";
const def = "[^Ref]: **Raw** <em>words</em>";
const documentText = `First ${marker}\n\nSecond ${marker}[link](#end)\n\n${def}\n\n[^ref]: Lower case\n\n# End`;
const position = (page: Page) =>
  page.evaluate(() => {
    const view = window.__MD_EDITOR_E2E__!.getDiagnostics().renderer!;
    return [view.selectionAnchor, view.selectionHead];
  });

async function openDocument(page: Page, markdown: string) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__MD_EDITOR_E2E__?.openFixture));
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFixture("/fixtures/s1-scroll.md"));
  await expect(page.locator(".cm-editor")).toHaveCount(1);
  await loadDoc(page, markdown);
}

function select(page: Page, anchor: number, head = anchor) {
  return page.evaluate(
    ([from, to]) => window.__MD_EDITOR_E2E__!.setSelection(from, to),
    [anchor, head],
  );
}

test("keeps the pointer preview open across the gap and returns to the exact clicked reference", async ({
  page,
}) => {
  await openDocument(page, documentText);
  const refs = page.locator(reference);
  const preview = page.locator(layer);
  await refs.nth(1).hover();
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("role", "dialog");
  await expect(preview.locator("em, strong")).toHaveCount(0);
  await expect(preview.locator(".cm-md-footnote-layer__body")).toHaveText("**Raw** <em>words</em>");
  const jump = preview.getByRole("button");
  await jump.hover();
  // Keep the pointer on the button longer than the reference exit timer.
  await expect
    .poll(async () => {
      await jump.evaluate(
        (button) =>
          new Promise((resolve) => setTimeout(() => resolve(button.matches(":hover")), 220)),
      );
      return jump.isVisible();
    })
    .toBe(true);
  await jump.click();
  const target = documentText.indexOf(def);
  await expect.poll(() => position(page)).toEqual([target, target + def.length]);
  await expect(preview).toHaveAttribute("role", "group");
  await preview.getByRole("button").click();
  const origin = documentText.lastIndexOf(marker, target - 1);
  await expect.poll(() => position(page)).toEqual([origin, origin + marker.length]);
  expect(await readDoc(page)).toBe(documentText);
  expect(await page.evaluate(() => window.__MD_EDITOR_E2E__!.undo())).toBe(false);
});

test("keyboard navigation keeps direction, Esc restores focus, holds do not jump twice", async ({
  page,
}) => {
  await openDocument(page, documentText);
  const origin = documentText.indexOf(marker, documentText.indexOf("Second"));
  await select(page, origin + marker.length);
  await page.keyboard.press("ArrowLeft");
  expect(await position(page)).toEqual([origin + marker.length, origin]);
  const button = page.locator(layer).getByRole("button");
  await expect(button).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(layer)).toBeHidden();
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(await position(page)).toEqual([origin + marker.length, origin]);

  const mod = await page.evaluate(() => (/Mac/u.test(navigator.platform) ? "Meta" : "Control"));
  await page.keyboard.down(mod);
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up(mod);
  const target = documentText.indexOf(def);
  await expect.poll(() => position(page)).toEqual([target, target + def.length]);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => position(page)).toEqual([origin + marker.length, origin]);
  expect(await readDoc(page)).toBe(documentText);

  // Escape from the focused return button closes the return bar and restores editor focus.
  await page.keyboard.press("ControlOrMeta+Enter");
  const backButton = page.locator(layer).getByRole("button");
  await expect(backButton).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(backButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(layer)).toBeHidden();
  await expect(page.locator(".cm-content")).toBeFocused();

  // Normal Mod-Enter paragraph insertion still works on a prose line that contains [^Ref].
  const proseCaret = documentText.indexOf("Second ");
  await select(page, proseCaret + 2);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => readDoc(page)).toContain("Second [^Ref][link](#end)\n\n\n\n[^Ref]:");
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.undo());
  await expect.poll(() => readDoc(page)).toBe(documentText);

  // The adjacent link continues to own its own shortcut.
  const linkStart = documentText.indexOf("[link]");
  const linkEnd = linkStart + "[link](#end)".length;
  for (const [anchor, head] of [
    [linkStart, linkEnd],
    [linkEnd, linkStart],
  ]) {
    await select(page, anchor, head);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect
      .poll(async () => (await position(page))[0])
      .toBeGreaterThanOrEqual(documentText.indexOf("# End"));
  }

  // An actual composition event takes precedence over the footnote shortcut.
  await select(page, origin, origin + marker.length);
  const content = page.locator(".cm-content");
  await content.dispatchEvent("compositionstart", { data: "" });
  await page.keyboard.press("ControlOrMeta+Enter");
  await content.dispatchEvent("compositionend", { data: "" });
  expect(await position(page)).toEqual([origin, origin + marker.length]);
  expect(await readDoc(page)).toBe(documentText);
});

test("missing and conflicting definitions consume the shortcut without edits; current content replaces old navigation", async ({
  page,
}) => {
  const fixture = "[^missing] and [^conflict]\n\n[^conflict]: first\n\n[^conflict]: second";
  await openDocument(page, fixture);
  for (const source of ["[^missing]", "[^conflict]"]) {
    const from = fixture.indexOf(source);
    await select(page, from, from + source.length);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(layer)).toBeVisible();
    await expect(page.locator(layer).getByRole("button")).toHaveCount(0);
    expect(await position(page)).toEqual([from, from + source.length]);
    expect(await readDoc(page)).toBe(fixture);
  }

  await loadDoc(page, documentText);
  await select(page, documentText.indexOf(marker), documentText.indexOf(marker) + marker.length);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(layer).getByRole("button")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("source"));
  await expect(page.locator(layer)).toBeHidden();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.setMode("wysiwyg"));
  await expect(page.locator(layer)).toBeHidden();
  await select(page, documentText.indexOf(marker), documentText.indexOf(marker) + marker.length);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(layer).getByRole("button")).toBeVisible();
  await page.evaluate(
    (next) => window.__MD_EDITOR_E2E__!.applyExternalEdit(next),
    documentText.replace("**Raw**", "**Revised**"),
  );
  await expect(page.locator(layer)).toBeHidden();
  await loadDoc(page, "# Another document\n\nNew text.");
  await expect(page.locator(layer)).toBeHidden();
});

test("scrolls between distant references and the definition, with no floating preview out of view", async ({
  page,
}) => {
  const filler = Array.from(
    { length: 1800 },
    (_, index) => `Paragraph ${index}. Reading without opening the footnote.`,
  ).join("\n\n");
  const fixture = `First ${marker}\n\n${filler}\n\n${def}\n\n${filler}\n\nSecond ${marker}`;
  await openDocument(page, fixture);
  await page.locator(reference).hover();
  await expect(page.locator(layer)).toBeVisible();
  const scroller = page.locator(".cm-scroller");
  await scroller.evaluate((element) => (element.scrollTop = element.scrollHeight));
  await expect(page.locator(layer)).toBeHidden();
  await page.mouse.move(1, 1);
  const origin = fixture.lastIndexOf(marker);
  await select(page, origin, origin + marker.length);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect
    .poll(() => position(page))
    .toEqual([fixture.indexOf(def), fixture.indexOf(def) + def.length]);
  await expect(page.locator(layer)).toHaveAttribute("role", "group");
  await expect(page.locator(layer)).toBeVisible();
  await scroller.evaluate((element) => (element.scrollTop = 0));
  await expect(page.locator(layer)).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => position(page)).toEqual([origin, origin + marker.length]);
  expect(await readDoc(page)).toBe(fixture);
});

test("Tab still indents prose, lists and quotes, and CodeMirror focus mode keeps native traversal", async ({
  page,
}) => {
  for (const [source, expected] of [
    ["Body text", "  Body text"],
    ["- Item [^Ref]", "  - Item [^Ref]"],
    ["> Quote [^Ref]", "  > Quote [^Ref]"],
  ]) {
    const input = `${source}\n\n${def}`;
    await openDocument(page, input);
    const from = source.indexOf(marker);
    await select(page, Math.max(from, 1), from < 0 ? 1 : from + marker.length);
    await page.keyboard.press("Tab");
    await expect.poll(() => readDoc(page)).toBe(`${expected}\n\n${def}`);
    await expect(page.locator(".cm-content")).toBeFocused();
  }

  const lintCleanDoc = `# Title\n\nFirst ${marker}\n\n[^Ref]: Plain note\n`;
  await openDocument(page, lintCleanDoc);
  const from = lintCleanDoc.indexOf(marker);
  await select(page, from + marker.length, from);
  await expect(page.locator(layer)).toBeVisible();
  await page.keyboard.press("Escape"); // Close the preview only, keeping the footnote selected.
  await expect(page.locator(layer)).toBeHidden();
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(await position(page)).toEqual([from + marker.length, from]);
  await page.keyboard.press("Escape"); // CodeMirror simplifySelection collapses the range.
  await page.keyboard.press("Escape"); // CodeMirror's normal Escape-then-Tab focus mode.
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator(".cm-content")).not.toBeFocused();
  expect(await readDoc(page)).toBe(lintCleanDoc);
});

test("a suggestion and table cell keep their existing Tab behavior", async ({ page }) => {
  const source = `Revise ${marker}\n\n${def}\n\n| First | Next |\n| --- | --- |\n| [^Ref] | body |`;
  await openDocument(page, source);
  const from = source.indexOf(marker);
  await select(page, from, from + marker.length);
  await page.evaluate(() =>
    window.__MD_EDITOR_E2E__!.showSuggestion({
      activeIndex: 0,
      items: [{ id: "b3-tab", from: 0, to: 6, text: "Revised", originalText: "Revise" }],
    }),
  );
  await page.keyboard.press("Tab");
  await expect.poll(() => readDoc(page)).toBe(source.replace("Revise", "Revised"));
  const first = page.getByRole("gridcell", { name: marker, exact: true });
  await first.click();
  await expect(page.locator(layer)).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(page.locator(".cm-md-table-widget__cell--editing")).toContainText("body");
});

test("ordinary links, code and escapes never open the footnote preview", async ({ page }) => {
  const source = [
    "Escaped \\[^Ref] and `[^Ref]`",
    "",
    "[^Ref](https://example.org)",
    "",
    "[Nested [^Ref]](https://example.org)",
    "",
    "```md",
    "[^Ref]",
    "```",
    "",
    def,
  ].join("\n");
  await openDocument(page, source);
  for (const node of await page.locator(reference).all()) {
    await node.hover();
    await expect(page.locator(layer)).toBeHidden();
  }
  await page.locator(".cm-md-inline-code").hover();
  await expect(page.locator(layer)).toBeHidden();
  await expect.poll(() => readDoc(page)).toBe(source);
});

for (const theme of ["light", "dark"] as const) {
  test(`Paper & Ink preview geometry in ${theme}`, async ({ page }, info) => {
    const narrow = theme === "dark";
    await page.setViewportSize(narrow ? { width: 760, height: 520 } : { width: 1280, height: 720 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    const body = "UnbrokenText".repeat(125);
    const fixture = `A compact document. [^note]\n\nVisible paragraph.\n\n[^note]: ${body}\n\nNext paragraph.`;
    await openDocument(page, fixture);
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme-builtin",
      narrow ? "charcoal-dark" : "paper-light",
    );
    await page.locator(reference).hover();
    const preview = page.locator(layer);
    await expect(preview).toBeVisible();
    await expect(preview.locator(".cm-md-footnote-layer__body")).toHaveText(body);
    const geometry = await preview.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const content = element.querySelector(".cm-md-footnote-layer__body")!;
      const scroller = element.closest(".cm-editor")!.querySelector(".cm-scroller")!;
      return {
        x: rect.left,
        y: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        overflow: scroller.scrollWidth - scroller.clientWidth,
        bodyXOverflow: content.scrollWidth - content.clientWidth,
        bodyScroll: content.scrollHeight > content.clientHeight,
      };
    });
    expect(geometry).toMatchObject({ overflow: 0, bodyXOverflow: 0, bodyScroll: true });
    expect(geometry.width).toBeLessThanOrEqual(336);
    expect(geometry.height).toBeLessThanOrEqual(240);
    expect(geometry.x).toBeGreaterThanOrEqual(0);
    expect(geometry.y).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThan(page.viewportSize()!.width);
    expect(geometry.bottom).toBeLessThan(page.viewportSize()!.height);
    await page.screenshot({ path: info.outputPath("preview.png") });
    await preview.getByRole("button").click();
    await expect(preview).toHaveAttribute("role", "group");
    await page.screenshot({ path: info.outputPath("return.png") });
  });
}
