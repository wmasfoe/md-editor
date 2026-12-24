import { expect, test } from "@playwright/test";

interface Probe {
  documentState: {
    getSnapshot(): { markdown: string; mode: string };
    replaceDocument(value: object, origin: object): unknown;
  };
  exports: number;
  set(overrides: Record<string, string | null>): void;
}

for (const platform of ["MacIntel", "Linux x86_64", "Win32"]) {
  test(`editor shortcuts and web export on ${platform}`, async ({ page }) => {
    await page.addInitScript(
      (value) => Object.defineProperty(navigator, "platform", { get: () => value }),
      platform,
    );
    await page.goto("/playground/tests/lib/keyboard-browser/fixture.html");
    await page.waitForFunction(() => "probe" in window);
    const mod = await page.evaluate(() => (/Mac/.test(navigator.platform) ? "Meta" : "Control"));
    const content = page.locator(".cm-content");
    await content.focus();
    await page.evaluate(() => {
      const contentElement = document.querySelector(".cm-content")!;
      const range = document.createRange();
      range.selectNodeContents(contentElement);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.press(`${mod}+Shift+s`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().markdown,
      ),
    ).toBe("~~alpha~~");
    expect(await page.evaluate(() => (window as unknown as { probe: Probe }).probe.exports)).toBe(
      0,
    );

    await page.evaluate(() => {
      const probe = (window as unknown as { probe: Probe }).probe;
      probe.set({ "view.toggleSource": null });
      probe.documentState.replaceDocument(
        { markdown: "beta", savedMarkdown: "beta", mode: "wysiwyg" },
        { kind: "command", commandId: "file.open" },
      );
    });
    await content.focus();
    await page.keyboard.press(`${mod}+/`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("wysiwyg");
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().markdown,
      ),
    ).toBe("beta");
    await page.evaluate(() =>
      (window as unknown as { probe: Probe }).probe.set({
        "view.toggleSource": "Mod-G",
        "editor.find": "Mod-Shift-Y",
      }),
    );
    await page.keyboard.press(`${mod}+/`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("wysiwyg");
    await page.keyboard.press(`${mod}+g`);
    expect(
      await page.evaluate(
        () => (window as unknown as { probe: Probe }).probe.documentState.getSnapshot().mode,
      ),
    ).toBe("source");
    await page.keyboard.press(`${mod}+f`);
    await expect(page.locator(".cm-search-liquid-panel")).toHaveCount(0);
    await page.keyboard.press(`${mod}+Shift+y`);
    await expect(page.locator(".cm-search-liquid-panel")).toHaveCount(1);
    await page.locator("#outside").focus();
    await page.keyboard.press(`${mod}+Shift+s`);
    expect(await page.evaluate(() => (window as unknown as { probe: Probe }).probe.exports)).toBe(
      1,
    );
  });
}
