import { expect, test, type Locator, type Page } from "@playwright/test";
import { loadDoc, readDoc } from "./editor-e2e-helpers";

const atom = '.cm-md-default-atom[data-syntax-kind="footnote"]';
const reference = `${atom}:not(.cm-md-default-atom--block)`;
const definition = `${atom}.cm-md-default-atom--block`;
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

async function expectKeyboardRing(button: Locator) {
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS("outline-style", "solid");
  expect(await button.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
}

async function expectClearance(page: Page) {
  const gap = await page.locator(layer).evaluate((card, selector) => {
    const anchor = document.querySelector(`${selector}[aria-selected="true"]`)!;
    const rect = anchor.getBoundingClientRect();
    const style = getComputedStyle(anchor);
    const outline = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    const bounds = card.getBoundingClientRect();
    return card.getAttribute("data-side") === "above"
      ? rect.top - outline - bounds.bottom
      : bounds.top - rect.bottom - outline;
  }, atom);
  expect(gap).toBeGreaterThanOrEqual(4 - 0.1);
}

async function expectMonospaceHint(button: Locator) {
  const metrics = await button.locator("kbd").evaluate((element) => {
    const style = getComputedStyle(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    const glyphs = range.getBoundingClientRect();
    const kbd = element.getBoundingClientRect();
    return {
      family: style.fontFamily,
      figures: style.fontVariantNumeric,
      lines: range.getClientRects().length,
      bottom:
        glyphs.bottom - Math.min(kbd.bottom, element.parentElement!.getBoundingClientRect().bottom),
      wraps: style.whiteSpace !== "nowrap" || element.scrollWidth > element.clientWidth,
    };
  });
  expect(metrics.family).toMatch(/mono|menlo|consolas/iu);
  expect(metrics).toMatchObject({ figures: "tabular-nums", lines: 1, wraps: false });
  expect(metrics.bottom).toBeLessThanOrEqual(1);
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

test("copies selected preview text and dismisses after an outside click", async ({
  page,
}, info) => {
  const text = "Selectable footnote text";
  const previous = "Previous clipboard contents";
  const source = `First ${marker}\n\n${marker}: ${text}`;
  await openDocument(page, source);
  await page.evaluate(() => {
    // A real paste works through the browser's clipboard even where WebKit denies the async API.
    const destination = document.createElement("textarea");
    destination.setAttribute("aria-label", "Clipboard check");
    destination.style.cssText = "position: fixed; top: 0; left: 0; z-index: 9999";
    document.body.append(destination);

    // Keep routing evidence independent of the selected text and the native clipboard contents.
    const route: object[] = [];
    function describe(target: EventTarget | null | undefined) {
      if (target === document) return "document";
      if (target === window) return "window";
      const element = target instanceof Element ? target : (target as Node | null)?.parentElement;
      if (!element) return null;
      if (element === destination) return "clipboard-check";
      if (element.closest(".cm-md-footnote-layer__body")) return "preview-body";
      if (element.closest(".cm-md-footnote-layer")) return "preview";
      if (element.closest(".cm-content")) return "editor-content";
      return element.tagName;
    }
    function record(phase: string, event: Event) {
      const selection = document.getSelection();
      route.push({
        phase,
        target: describe(event.target),
        active: describe(document.activeElement),
        anchor: describe(selection?.anchorNode),
        focus: describe(selection?.focusNode),
        collapsed: selection?.isCollapsed,
        trusted: event.isTrusted,
        defaultPrevented: event.defaultPrevented,
      });
      destination.dataset.copyRoute = JSON.stringify(route);
    }
    window.addEventListener(
      "keydown",
      (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
          record("copy-keydown", event);
        }
      },
      true,
    );
    window.addEventListener(
      "copy",
      (event) => {
        record("copy-capture", event);
        setTimeout(() => record("copy-after-dispatch", event), 0);
      },
      true,
    );
    window.addEventListener("copy", (event) => record("copy-bubble", event));
  });
  const destination = page.getByRole("textbox", { name: "Clipboard check" });
  const pasted = (expected: string) =>
    destination.evaluate(
      (field, value) => (field as HTMLTextAreaElement).value === value,
      expected,
    );
  await destination.fill(previous);
  await destination.selectText();
  await page.keyboard.press("ControlOrMeta+c");
  await destination.clear();
  await page.keyboard.press("ControlOrMeta+v");
  await expect
    .poll(() => pasted(previous), { message: "Native text field control copies and pastes" })
    .toBe(true);
  await destination.clear();
  const from = source.indexOf(marker);
  await select(page, from, from + marker.length);
  const preview = page.locator(layer);
  const body = preview.locator(".cm-md-footnote-layer__body");
  await expect(body).toBeVisible();
  const textRect = await body.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(textRect.left - 1, textRect.y);
  await page.mouse.down();
  await page.mouse.move(textRect.right + 1, textRect.y, { steps: 5 });
  await expect(preview).toBeVisible();
  await page.mouse.up();
  await expect(preview).toBeVisible();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(text);
  await page.keyboard.press("ControlOrMeta+c");
  await destination.click();
  await expect(preview).toBeHidden();
  await page.keyboard.press("ControlOrMeta+v");
  try {
    await expect
      .poll(() => pasted(text), { message: "Clipboard has the selected preview text" })
      .toBe(true);
  } finally {
    const route = (await destination.getAttribute("data-copy-route")) ?? "[]";
    await info.attach("footnote copy routing", { body: route, contentType: "application/json" });
    if (!(await pasted(text))) console.log("Footnote copy routing:", route);
  }
  expect(await readDoc(page)).toBe(source);
});

for (const [container, prefix] of [
  ["quote", "> "],
  ["list", "- "],
]) {
  test(`Escape then Tab returns from a footnote definition in a ${container}`, async ({ page }) => {
    const source = `First ${marker}\n\nSecond ${marker}\n\n${prefix}${def}`;
    await openDocument(page, source);
    const origin = source.indexOf(marker, source.indexOf("Second"));
    await select(page, origin + marker.length, origin);
    await page.keyboard.press("ControlOrMeta+Enter");
    const action = page.locator(layer).getByRole("button");
    await expect(action.locator("kbd")).toContainText("Esc → Tab");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await expectKeyboardRing(action);
    await page.keyboard.press("Enter");
    expect(await position(page)).toEqual([origin + marker.length, origin]);
    expect(await readDoc(page)).toBe(source);
  });
}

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

test("the first Escape cancels a table edit while the pointer previews a footnote", async ({
  page,
}) => {
  const source = `Note ${marker}\n\n${def}\n\n| Heading |\n| --- |\n| Original |`;
  await openDocument(page, source);
  const cell = page.locator("tbody .cm-md-table-widget__cell-editor");
  await cell.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" draft");
  await expect(cell).toHaveText("Original draft");
  await page.locator(reference).hover();
  await expect(page.locator(layer)).toBeVisible();
  await expect(cell).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cell).toHaveText("Original");
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect.poll(() => readDoc(page)).toBe(source);
});

test("the first Escape dismisses a replacement suggestion before the footnote preview", async ({
  page,
}) => {
  const source = `Revise ${marker}\n\n${def}`;
  await openDocument(page, source);
  const from = source.indexOf(marker);
  await select(page, from, from + marker.length);
  const preview = page.locator(layer);
  const action = preview.getByRole("button");
  await expect(action).toHaveAttribute("aria-keyshortcuts", /Enter/u);
  await page.evaluate(() =>
    window.__MD_EDITOR_E2E__!.showSuggestion({
      items: [{ id: "escape-owner", from: 0, to: 6, text: "Changed", originalText: "Revise" }],
    }),
  );
  const replacement = page.locator(".cm-md-ai-diff-added");
  await expect(replacement).toContainText("Changed");
  await expect(replacement).toBeVisible();
  await expect(action).not.toHaveAttribute("aria-keyshortcuts", /Enter/u);
  await page.keyboard.press("Escape");
  await expect(replacement).toHaveCount(0);
  await expect(action).toBeVisible();
  await expect(action).toHaveAttribute("aria-keyshortcuts", /Enter/u);
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  expect(await position(page)).toEqual([from, from + marker.length]);
  expect(await readDoc(page)).toBe(source);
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

  for (const transparency of ["default", "reduce"] as const) {
    test(`opaque ${theme} preview over different text (${transparency})`, async ({
      page,
      browserName,
    }, info) => {
      const source = [
        `Top ${marker}`,
        ...Array.from({ length: 4 }, () => "UNDERLAY Words different from the card foreground"),
        "",
        `[^Ref]: Foreground sample, with completely different text in the footnote card.`,
      ].join("\n");
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({ colorScheme: theme });
      await openDocument(page, source);
      if (transparency === "reduce") {
        if (browserName === "chromium") {
          const session = await page.context().newCDPSession(page);
          await session.send("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-color-scheme", value: theme },
              { name: "prefers-reduced-transparency", value: "reduce" },
            ],
          });
          expect(
            await page.evaluate(() => matchMedia("(prefers-reduced-transparency: reduce)").matches),
          ).toBe(true);
        } else {
          // Playwright exposes no WebKit setting for this OS preference. Activate the actual CSS rule.
          const activated = await page.evaluate(() => {
            for (const sheet of document.styleSheets) {
              let rules: CSSRuleList;
              try {
                rules = sheet.cssRules;
              } catch {
                continue;
              }
              for (const rule of rules) {
                if (
                  rule instanceof CSSMediaRule &&
                  rule.conditionText.includes("prefers-reduced-transparency: reduce") &&
                  rule.cssText.includes(".cm-md-footnote-layer")
                ) {
                  rule.media.mediaText = "all";
                  return true;
                }
              }
            }
            return false;
          });
          expect(activated).toBe(true);
        }
      }
      await expect(page.locator("html")).toHaveAttribute(
        "data-theme-builtin",
        theme === "light" ? "paper-light" : "charcoal-dark",
      );
      await page.locator(reference).hover();
      const preview = page.locator(layer);
      await expect(preview).toBeVisible();
      // Wait for the natural end of the entrance animation before sampling pixels.
      await preview.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
        await document.fonts.ready;
      });
      const box = (await preview.boundingBox())!;
      const clip = { x: box.x + 8, y: box.y + 8, width: box.width - 16, height: box.height - 16 };
      await page.screenshot({ path: info.outputPath(`${theme}-${transparency}-preview.png`) });
      const before = await page.screenshot({ clip, caret: "hide" });
      const covered = await page.getByText(/^UNDERLAY/u).evaluateAll((lines, bounds) => {
        let count = 0;
        for (const line of lines) {
          const glyphs = document.createRange();
          glyphs.selectNodeContents(line);
          const text = glyphs.getBoundingClientRect();
          if (
            text.left < bounds.x + bounds.width &&
            text.right > bounds.x &&
            text.top < bounds.y + bounds.height &&
            text.bottom > bounds.y
          ) {
            (line as HTMLElement).style.color = "transparent";
            count++;
          }
        }
        return count;
      }, clip);
      expect(covered).toBeGreaterThan(0);
      const after = await page.screenshot({ clip, caret: "hide" });
      expect(after.equals(before)).toBe(true);
    });
  }
}

test("narrow consecutive definitions retain the return button and a long label wraps", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 760, height: 520 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const label = "LongUnbrokenLabel".repeat(100);
  const body = "Full definition text without empty neighboring lines. ".repeat(18);
  const source = `First ${marker}\n\n[^before]: ${body}\n[^Ref]: ${body}\n[^after]: ${body}\n\n[^${label}]: Long label`;
  await openDocument(page, source);
  await expect(page.locator("html")).toHaveAttribute("data-theme-builtin", "paper-light");
  const origin = source.indexOf(marker);
  await page.locator(reference).click();
  await page.mouse.move(300, 10);
  await expect(page.locator(reference)).toHaveAttribute("aria-selected", "true");
  const button = page.locator(layer).getByRole("button");
  await expect(button).toBeVisible();
  await page.keyboard.press("Tab");
  await expectKeyboardRing(button);
  await expectMonospaceHint(button);
  await expectClearance(page);
  await page.screenshot({ path: info.outputPath("narrow-light-preview-focus.png") });
  await page.keyboard.press("Enter");
  await expect(page.locator(`${definition}[aria-selected="true"]`)).toHaveCount(1);
  await expect(page.locator(layer)).toHaveAttribute("role", "group");
  await expect(button).toBeVisible();
  await page.keyboard.press("Tab");
  await expectKeyboardRing(button);
  await expectMonospaceHint(button);
  await expectClearance(page);
  await page.screenshot({ path: info.outputPath("narrow-light-return-focus.png") });
  await page.keyboard.press("Enter");
  await expect.poll(() => position(page)).toEqual([origin, origin + marker.length]);

  const primary = page.locator(definition).last().locator(".cm-md-default-atom__primary");
  await primary.scrollIntoViewIfNeeded();
  await expect(primary).toHaveCSS("max-width", "100%");
  expect(
    await primary.evaluate(
      (element) => element.clientHeight > parseFloat(getComputedStyle(element).lineHeight),
    ),
  ).toBe(true);
  const secondary = page.locator(definition).last().locator(".cm-md-default-atom__secondary");
  await secondary.scrollIntoViewIfNeeded();
  expect(
    await secondary.evaluate((element) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, 0);
      range.setEnd(element.firstChild!, 1);
      const glyph = range.getBoundingClientRect();
      const bodyBox = element.getBoundingClientRect();
      const row = element.parentElement!.getBoundingClientRect();
      const viewport = element.closest(".cm-scroller")!.getBoundingClientRect();
      return (
        glyph.width > 0 &&
        glyph.height > 0 &&
        bodyBox.width < row.width &&
        glyph.left >= Math.max(bodyBox.left, row.left, viewport.left) &&
        glyph.right <= Math.min(bodyBox.right, row.right, viewport.right) &&
        glyph.top >= Math.max(row.top, viewport.top) &&
        glyph.bottom <= Math.min(row.bottom, viewport.bottom)
      );
    }),
  ).toBe(true);
  const scroller = page.locator(".cm-scroller");
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0);
});

for (const key of ["Enter", "Space"] as const) {
  for (const available of [true, false]) {
    test(`focused preview activates A with ${key} while hovering ${available ? "resolved" : "missing"} B`, async ({
      page,
    }) => {
      const source = "First [^a] then [^b]\n\n[^a]: Body A" + (available ? "\n\n[^b]: Body B" : "");
      await openDocument(page, source);
      const refs = page.locator(reference);
      await refs.first().click();
      const preview = page.locator(layer);
      const action = preview.getByRole("button");
      await expect(action).toBeVisible();
      await page.keyboard.press("Tab");
      await expectKeyboardRing(action);
      await refs.nth(1).hover();
      await expect(action).toBeFocused();
      await expect(action).toHaveAccessibleDescription("Body A");
      await page.keyboard.press(key);
      await expect(page.locator(definition).first()).toHaveAttribute("aria-selected", "true");
      await expect(preview).toHaveAttribute("role", "group");
    });
  }
}

test("an outer ShadowRoot scroll container clips the footnote preview", async ({ page }) => {
  await page.goto("/e2e/fixtures/footnote-shadow.html");
  await page.locator(reference).click();
  const preview = page.locator(layer);
  await expect(preview.getByRole("button")).toBeVisible();
  await page.locator("#clip").evaluate((clip) => {
    clip.scrollTop = 160;
  });
  await expect
    .poll(() =>
      page.locator(reference).evaluate((ref) => {
        const bottom = ref.getBoundingClientRect().bottom;
        return bottom > 0 && bottom < ref.closest("#clip")!.getBoundingClientRect().top;
      }),
    )
    .toBe(true);
  await expect(preview).toBeHidden();
});

test("a font change remeasures the return bar at a fixed editor width", async ({ page }) => {
  await openDocument(page, `First ${marker}\n\n${def}`);
  await page.locator(reference).click();
  const popup = page.locator(layer);
  await popup.getByRole("button").click();
  await expect(popup).toHaveAttribute("role", "group");
  await expect(popup).toBeVisible();
  const width = await popup.evaluate((element) =>
    parseFloat((element as HTMLElement).style.maxWidth),
  );
  await popup
    .getByRole("button")
    .locator("span")
    .evaluate((label) => {
      label.style.fontSize = "26px";
    });
  await expect
    .poll(() => popup.evaluate((element) => parseFloat((element as HTMLElement).style.maxWidth)))
    .toBeGreaterThan(width);
});

test("MDX components in the desktop editor cannot supply footnote previews or definitions", async ({
  page,
}) => {
  const source =
    "Outside [^a]\n\n<Callout>\n\nInside [^a]\n\n[^a]: Hidden\n\n</Callout>\n\n[^a]: Visible";
  await openDocument(page, source);
  await page.evaluate(
    (markdown) => window.__MD_EDITOR_E2E__!.replaceDocument(markdown, "/fixtures/footnotes.mdx"),
    source,
  );
  const preview = page.locator(layer);
  await page.locator(reference).first().click();
  await expect(preview.locator(".cm-md-footnote-layer__body")).toHaveText("Visible");
  // Moving the selection programmatically does not move the pointer off the outside reference.
  await page.mouse.move(300, 10);
  await expect(preview).toBeVisible();
  const inside = source.indexOf("[^a]", source.indexOf("Inside"));
  await select(page, inside, inside + 4);
  await expect(preview).toBeHidden();
  await expect.poll(() => position(page)).toEqual([inside, inside + 4]);
  expect(await readDoc(page)).toBe(source);
});

test.describe("125% layout zoom", () => {
  // 760×520 physical pixels at 125%: a 608×416 CSS viewport and 1.25 device scale.
  test.use({ viewport: { width: 608, height: 416 }, deviceScaleFactor: 1.25 });

  test("flips at both viewport edges and leaves the selection outline clear", async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    const filler = "Different prose under a possible footnote card.\n\n".repeat(30);
    const source = `${filler}Middle ${marker}\n\n${filler}${def}`;
    await openDocument(page, source);
    await page.locator(".cm-scroller").evaluate((scroller) => {
      scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2;
    });
    const ref = page.locator(reference);
    await ref.click();
    await page.mouse.move(300, 10);
    await expect(ref).toHaveAttribute("aria-selected", "true");
    const preview = page.locator(layer);
    for (const side of ["below", "above"] as const) {
      await ref.evaluate((element, placement) => {
        const scroller = element.closest(".cm-scroller")!;
        const view = scroller.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const offset =
          placement === "below" ? rect.top - view.top - 24 : rect.bottom - view.bottom + 24;
        scroller.scrollTop += offset;
      }, side);
      await expect(preview).toBeVisible();
      await expect(preview).toHaveAttribute("data-side", side);
      await expectClearance(page);
      await expectMonospaceHint(preview.getByRole("button"));
      await page.screenshot({ path: info.outputPath(`zoom-125-${side}.png`) });
    }
  });
});

for (const [container, prefix] of [
  ["top level", ""],
  ["quote", "> "],
  ["list", "- "],
]) {
  test(`A4 lock preserves source copy and return with a definition in ${container}`, async ({
    page,
  }) => {
    test.skip(process.env.FOOTNOTE_A4 !== "1", "Requires the A4 + B3 integration checkout");
    const source = `First ${marker}\n\n${prefix}${def}`;
    await page.goto("/?e2ePlatform=mac");
    await page.waitForFunction(() => Boolean(window.__MD_EDITOR_E2E__?.replaceDocument));
    await page.evaluate(
      (markdown) =>
        window.__MD_EDITOR_E2E__!.replaceDocument(markdown, "/fixtures/locked-footnote.md"),
      source,
    );
    await page.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "锁定编辑" }).click();
    const content = page.locator(".cm-content");
    await expect(content).toHaveAttribute("aria-readonly", "true");
    await expect(content).toHaveAttribute("contenteditable", "false");
    const origin = source.indexOf(marker);
    await select(page, origin + marker.length, origin);
    const action = page.locator(layer).getByRole("button");
    for (const exit of ["Shift+Tab", "Escape"]) {
      await expect(action).toBeVisible();
      await page.keyboard.press("Tab");
      await expectKeyboardRing(action);
      await page.keyboard.press(exit);
      await expect(content).toBeFocused();
      expect(await position(page)).toEqual([origin + marker.length, origin]);
      await page.evaluate(() => {
        delete document.body.dataset.footnoteCopied;
        document.addEventListener(
          "copy",
          (event) => {
            document.body.dataset.footnoteCopied = event.clipboardData?.getData("text/plain");
          },
          { once: true },
        );
      });
      await page.keyboard.press("ControlOrMeta+c");
      await expect(page.locator("body")).toHaveAttribute("data-footnote-copied", marker);
    }
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.locator(layer)).toHaveAttribute("role", "group");
    await expect(action.locator("kbd")).toContainText("Tab");
    await expect(action.locator("kbd")).not.toContainText("Esc → Tab");
    await page.keyboard.press("Tab");
    await expectKeyboardRing(action);
    await page.keyboard.press("Enter");
    await expect(content).toBeFocused();
    expect(await position(page)).toEqual([origin + marker.length, origin]);
    expect(await readDoc(page)).toBe(source);
  });
}
