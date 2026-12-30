import { expect, test, type Page } from "@playwright/test";
import { openSyntheticApp } from "./workspace-search-e2e-helpers";

test.setTimeout(120_000);

const savedPath = "/fixtures/a-saved-draft.md";
const targetPath = "/fixtures/needle-target.md";
const draftMarkdown = "original draft before\n\nneedle in draft";
const targetMarkdown = "target before\n\nneedle in target";
const draftNeedle = [draftMarkdown.indexOf("needle"), draftMarkdown.indexOf("needle") + 6] as const;
const targetNeedle = [
  targetMarkdown.indexOf("needle"),
  targetMarkdown.indexOf("needle") + 6,
] as const;

const snapshot = (page: Page) =>
  page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot);
const selection = (page: Page) =>
  page.evaluate(() => {
    const { renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return [renderer?.selectionAnchor, renderer?.selectionHead];
  });
const activeSearchRowIndex = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button[data-search-row]")).indexOf(
      document.activeElement as HTMLButtonElement,
    ),
  );

test("retained first-save rows keep keyboard focus and block stale activation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(
    async ({ platformPath, target, targetMarkdown: targetText, draftMarkdown: draftText }) => {
      const platform = await import(platformPath);
      platform.setE2eWorkspaceSearchStamps(false);
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({ [target]: targetText });
      await app.openFolder();
      await app.createNewDocument();
      await app.setMode("source");
      app.applyExternalEdit(draftText);
      app.setSelection(2, 5);
    },
    {
      platformPath: "/src/testing/e2e-platform.ts",
      target: targetPath,
      targetMarkdown,
      draftMarkdown,
    },
  );
  const searchInput = page.getByRole("searchbox", { name: "搜索工作区" });
  const searchAnnouncement = page.locator('[data-sidebar-panel-content] [aria-live="polite"]');
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  await searchInput.fill("needle");
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*2 处/ })).toBeVisible();
  await page.getByRole("button", { name: "needle-target.md · 1" }).click();
  const draftRow = page.getByRole("button", { name: /needle in draft/ });
  const targetRow = page.getByRole("button", { name: /needle in target/ });
  const fileNameRow = page.locator('button[data-search-path="/fixtures/needle-target.md"]');
  await expect(targetRow).toBeVisible();
  await expect(fileNameRow).toBeVisible();

  await page.evaluate(
    async ({ adapterPath, fixturePath, saved, target }) => {
      const { setWorkspaceSearchReaderOverride } = await import(adapterPath);
      const { readE2eWorkspaceSearchFile } = await import(fixturePath);
      const holder = window as unknown as {
        focusReverifyProbe?: {
          reads: string[];
          releaseSaved: () => void;
          releaseTarget: () => void;
        };
      };
      const probe = {
        reads: [] as string[],
        releaseSaved: () => {},
        releaseTarget: () => {},
      };
      const savedGate = new Promise<void>((resolve) => {
        probe.releaseSaved = resolve;
      });
      const targetGate = new Promise<void>((resolve) => {
        probe.releaseTarget = resolve;
      });
      holder.focusReverifyProbe = probe;
      setWorkspaceSearchReaderOverride(async (root, path, metadataOnly, livePath) => {
        probe.reads.push(path);
        if (path === saved) await savedGate;
        else if (path === target) await targetGate;
        return readE2eWorkspaceSearchFile(root, path, metadataOnly, livePath);
      });
    },
    {
      adapterPath: "/src/desktop/file-adapter.ts",
      fixturePath: "/src/testing/e2e-platform.ts",
      saved: savedPath,
      target: targetPath,
    },
  );
  const saveDelay = 1200;
  await page.evaluate(
    ({ path, delayMs }) =>
      window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({
        status: "success",
        actualPath: path,
        delayMs,
      }),
    { path: savedPath, delayMs: saveDelay },
  );

  await targetRow.click();
  const save = page.getByRole("button", { name: "保存并继续", exact: true });
  await expect(save).toBeVisible();
  // Keep browser test overhead out of the production two-second retention window.
  const clockStart = new Date();
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 60_000));
  await save.click();
  await expect(save).toHaveCount(0);
  await draftRow.focus();
  expect(await draftRow.evaluate((row) => row === document.activeElement)).toBe(true);
  await page.clock.runFor(saveDelay);
  await expect(draftRow).toHaveAttribute("aria-disabled", "true", { timeout: 5_000 });
  expect(await searchAnnouncement.getAttribute("aria-busy")).toBe("true");
  expect(await searchAnnouncement.textContent()).not.toContain("2 个文件 · 2 处");
  expect(await draftRow.getAttribute("disabled")).toBeNull();
  expect(await draftRow.evaluate((row) => row === document.activeElement)).toBe(true);

  const expectSavedDocument = async () => {
    expect((await snapshot(page)).filePath).toBe(savedPath);
    expect(await selection(page)).toEqual([2, 5]);
  };
  await expectSavedDocument();

  await page.evaluate(() => {
    (
      window as unknown as { focusReverifyProbe: { releaseTarget: () => void } }
    ).focusReverifyProbe.releaseTarget();
  });
  await page.clock.runFor(150);
  await expect.poll(async () => (await snapshot(page)).filePath).toBe(targetPath);
  await expect.poll(() => selection(page)).toEqual([targetNeedle[0], targetNeedle[1]]);
  await expect(page.locator(".cm-content")).toBeFocused();
  const expectTargetDocument = async () => {
    expect((await snapshot(page)).filePath).toBe(targetPath);
    expect(await selection(page)).toEqual([targetNeedle[0], targetNeedle[1]]);
  };
  await expectTargetDocument();
  await expect(draftRow).toHaveAttribute("aria-disabled", "true");

  await draftRow.click({ force: true });
  await fileNameRow.click({ force: true });
  await fileNameRow.click({ button: "right", force: true });
  await draftRow.click({ button: "right", force: true });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  await expectTargetDocument();

  await draftRow.focus();
  expect(await draftRow.evaluate((row) => row === document.activeElement)).toBe(true);
  const activeIndex = await activeSearchRowIndex(page);
  expect(activeIndex).toBeGreaterThan(0);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => activeSearchRowIndex(page)).toBe(activeIndex - 1);
  const headerExpanded = await page.evaluate(() =>
    document.activeElement?.getAttribute("aria-expanded"),
  );
  expect(headerExpanded).toBe("true");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-expanded"))).toBe(
    headerExpanded,
  );
  await expectTargetDocument();
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-search-anchor")))
    .toBe(await draftRow.getAttribute("data-search-anchor"));

  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expectTargetDocument();
  expect(await draftRow.evaluate((row) => row === document.activeElement)).toBe(true);

  await draftRow.click({ force: true });
  await fileNameRow.click({ force: true });
  await fileNameRow.click({ button: "right", force: true });
  await draftRow.click({ button: "right", force: true });
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await draftRow.evaluate((row) => row === document.activeElement)).toBe(true);
  await expectTargetDocument();

  await page.keyboard.press("Escape");
  await expect(searchInput).toBeFocused();
  await expectTargetDocument();
  await expect(draftRow).toHaveAttribute("aria-disabled", "true");

  await page.locator(".cm-content").click();
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.evaluate(
    ([from, to]) => window.__MD_EDITOR_E2E__!.setSelection(from, to),
    [targetNeedle[0], targetNeedle[1]],
  );
  await expect(page.locator(".cm-content")).toBeFocused();
  await draftRow.click({ force: true });
  await fileNameRow.click({ force: true });
  await expect(page.locator(".cm-content")).toBeFocused();
  await expectTargetDocument();

  await page.evaluate(() => {
    (
      window as unknown as { focusReverifyProbe: { releaseSaved: () => void } }
    ).focusReverifyProbe.releaseSaved();
  });
  await page.clock.resume();
  await expect(page.getByRole("button", { name: "a-saved-draft.md · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: /未命名文档/ })).toHaveCount(0);
  await expect(page.locator('button[data-search-row][aria-disabled="true"]')).toHaveCount(0);
  await expect(searchAnnouncement).not.toHaveAttribute("aria-busy", "true");
  await expect(searchAnnouncement).toContainText("2 个文件 · 2 处");
  await expect(page.locator("button[data-search-row]:disabled")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();

  const restoredDraftRow = page.getByRole("button", { name: /needle in draft/ });
  await expect(restoredDraftRow).toBeVisible();
  await expect(restoredDraftRow).not.toHaveAttribute("aria-disabled", "true");
  await restoredDraftRow.focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await snapshot(page)).filePath).toBe(savedPath);
  await expect.poll(() => selection(page)).toEqual([draftNeedle[0], draftNeedle[1]]);
  await expect(page.locator(".cm-content")).toBeFocused();
});
