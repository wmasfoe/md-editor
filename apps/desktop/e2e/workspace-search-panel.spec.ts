import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { MOD_KEY } from "./editor-e2e-helpers";
import { openSyntheticApp } from "./workspace-search-e2e-helpers";

test.setTimeout(120_000);

test("search without a workspace does not open a dialog and Escape restores the search button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  expect(new URL(page.url()).origin).toBe(new URL("/", test.info().project.use.baseURL).origin);
  await expect(page.getByRole("heading", { name: "Inkpoint" })).toBeVisible({ timeout: 60_000 });
  const searchButton = page.getByRole("button", { name: "搜索文件", exact: true });
  await searchButton.click();
  await expect(page.getByText("尚未打开文件夹")).toBeVisible();
  await expect(page.getByRole("button", { name: "打开文件夹…", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchButton).toBeFocused();
  await expect(page.getByText("尚未打开文件夹")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`synthetic search at 760×520 in ${theme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(
      (mode) => localStorage.setItem("md-editor-settings", JSON.stringify({ theme: { mode } })),
      theme,
    );
    await openSyntheticApp(page);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/needle.md": "中😀 needle\r\nneedle",
        "/fixtures/needle.png": "image",
        "/fixtures/other.md": "needle",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
    });
    const resizer = page.getByRole("separator", { name: "调整侧栏宽度" });
    const bounds = await resizer.boundingBox();
    if (!bounds) throw new Error("Sidebar resizer unavailable");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(220, bounds.y + bounds.height / 2);
    await page.mouse.up();
    await expect(page.locator("[data-sidebar-surface]")).toHaveAttribute(
      "data-sidebar-width",
      "220",
    );
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    const input = page.getByRole("searchbox", { name: "搜索工作区" });
    await expect(input).toBeFocused();
    await input.fill("needle");
    await expect(page.getByRole("button", { name: /正文.*2 个文件.*3 处/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /文件名 2/ })).toBeVisible();
    const sidebar = page.locator("[data-sidebar-surface]");
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-1280-${theme}.png`) });
    await page.setViewportSize({ width: 760, height: 520 });
    await expect(sidebar).toHaveAttribute("aria-hidden", "true");
    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("needle");
    expect(await sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    expect(await sidebar.evaluate((element) => element.getBoundingClientRect().width)).toBe(220);
    const contrast = await sidebar
      .locator('button[data-search-row][aria-current="page"]')
      .first()
      .evaluate((element) => {
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
        const parse = (value: string) => {
          const parts = value.match(/[\d.]+/g)?.map(Number) ?? [];
          return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
        };
        const foreground = parse(getComputedStyle(element).color);
        let background = [0, 0, 0, 0];
        for (let node: Element | null = element; node; node = node.parentElement) {
          const under = parse(getComputedStyle(node).backgroundColor);
          const opacity = background[3]! + under[3]! * (1 - background[3]!);
          if (opacity > 0)
            background = [0, 1, 2]
              .map(
                (i) =>
                  (background[i]! * background[3]! + under[i]! * under[3]! * (1 - background[3]!)) /
                  opacity,
              )
              .concat(opacity);
          if (opacity >= 1) break;
        }
        // oxlint-disable-next-line unicorn/consistent-function-scoping -- Playwright serializes only the evaluate callback.
        const luminance = (color: number[]) =>
          [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
            const channel = color[index]! / 255;
            return (
              sum +
              weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        const a = luminance(foreground);
        const b = luminance(background);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: testInfo.outputPath(`workspace-search-${theme}.png`) });
    await page.keyboard.press("ArrowDown");
    await expect(sidebar.locator("button[data-search-row]").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "搜索文件", exact: true })).toBeFocused();
    await expect(sidebar).toHaveAttribute("aria-hidden", "false");
  });
}

test("keyboard search keeps valid selections and preserves an existing query for invalid ones", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const text = `${"😀".repeat(64)} x \nend`;
  await page.evaluate(async (markdown) => {
    window.__MD_EDITOR_E2E__!.setWorkspaceFiles({ "/fixtures/selected.md": markdown });
    await window.__MD_EDITOR_E2E__!.openFolder();
    await window.__MD_EDITOR_E2E__!.setMode("source");
  }, text);
  const selectInEditor = async (anchor: number, head: number) => {
    // A selection seeds the query only when the shortcut is pressed from the editor.
    await page.locator(".cm-content").focus();
    await page.evaluate(
      ([from, to]) => window.__MD_EDITOR_E2E__!.setSelection(from, to),
      [anchor, head],
    );
  };
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await selectInEditor(128, 0);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("😀".repeat(64));
  await input.fill("manual");
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await selectInEditor(0, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await selectInEditor(128, 129);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await selectInEditor(128, 132);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue("manual");
  await selectInEditor(131, 128);
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await expect(input).toHaveValue(" x ");
});

type SearchReadRace = Window & {
  searchReadRace: { releaseOld: () => void; releaseNext: () => void; oldReadFinished: boolean };
};

for (const change of ["query", "case sensitivity"] as const) {
  test(`changing ${change} discards clickable search results before delayed reads settle`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await openSyntheticApp(page);
    await page.evaluate(async () => {
      window.__MD_EDITOR_E2E__!.setWorkspaceFiles({
        "/fixtures/Old.md": "OLD old new new new",
        "/fixtures/active.md": "unrelated",
        "/fixtures/zeta.md": "old",
      });
      await window.__MD_EDITOR_E2E__!.openFolder();
      await window.__MD_EDITOR_E2E__!.openFixture("/fixtures/active.md");
    });
    await page.evaluate(async (modulePath) => {
      const adapter = await import(modulePath);
      const old = Promise.withResolvers<void>();
      const next = Promise.withResolvers<void>();
      const race = { releaseOld: old.resolve, releaseNext: next.resolve, oldReadFinished: false };
      (window as SearchReadRace).searchReadRace = race;
      let prefixReads = 0;
      let tailReads = 0;
      adapter.setWorkspaceSearchReaderOverride(
        async (_root: string, path: string, metadataOnly: boolean) => {
          if (metadataOnly) return { kind: "eligible", filePath: path };
          const prefix = path.endsWith("/Old.md");
          const delayedOldRead = path.endsWith("/zeta.md") && ++tailReads === 1;
          if (delayedOldRead) {
            await old.promise;
            race.oldReadFinished = true;
          }
          if (prefix && ++prefixReads === 2) await next.promise;
          const markdown = prefix ? "OLD old new new new" : delayedOldRead ? "old" : "unrelated";
          return {
            kind: "read",
            document: { filePath: path, markdown, version: "synthetic-version" },
          };
        },
      );
    }, "/src/desktop/file-adapter.ts");

    await page.keyboard.press(`${MOD_KEY}+Shift+F`);
    const input = page.getByRole("searchbox", { name: "搜索工作区" });
    const matchCase = page.getByRole("button", { name: "区分大小写" });
    await expect(input).toBeFocused();
    await input.fill("old");
    const oldCount = page.getByRole("button", { name: /正文.*1 个文件.*2 处/ });
    const oldRows = page.locator("button[data-search-row]");
    await expect(oldCount).toBeVisible();
    await expect(
      page.locator('[aria-live="polite"]').filter({ hasText: /正在搜索…$/u }),
    ).toBeVisible();
    const visibleRows = await oldRows.elementHandles();
    const beforePath = await page.evaluate(
      () => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath,
    );
    expect(beforePath).toBe("/fixtures/active.md");

    if (change === "query") {
      await input.fill("new");
    } else {
      // WebKit may keep focus on the search input after a mouse click on the button.
      await matchCase.focus();
      await page.keyboard.press("Space");
    }
    await expect(oldRows).toHaveCount(0);
    for (const row of visibleRows) {
      expect(
        await row.evaluate((element) => {
          element.click();
          return element.isConnected;
        }),
      ).toBe(false);
    }
    const expectedCount = change === "query" ? /正文.*1 个文件.*3 处/ : /正文.*1 个文件.*1 处/;
    const count = page.getByRole("button", { name: expectedCount });
    await page.evaluate(() => (window as SearchReadRace).searchReadRace.releaseNext());
    await expect(count).toBeVisible();
    const scroller = page.locator(".file-tree-scrollbar");
    const beforeScroll = await scroller.evaluate((element) => element.scrollTop);

    await page.evaluate(async () => {
      const race = (window as SearchReadRace).searchReadRace;
      race.releaseOld();
      await new Promise(requestAnimationFrame);
      if (!race.oldReadFinished) throw new Error("The old read did not settle");
    });
    await expect(input).toHaveValue(change === "query" ? "new" : "old");
    await expect(change === "query" ? input : matchCase).toBeFocused();
    await expect(count).toBeVisible();
    await expect(oldCount).toHaveCount(0);
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(beforeScroll);
    expect(
      await page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath),
    ).toBe(beforePath);
  });
}

test("editing and result navigation keep the current search generation and list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const documents = {
    "/fixtures/first.md": "needle first",
    "/fixtures/second-needle.md": "needle second",
    "/fixtures/tail.md": "unrelated",
  };
  await page.evaluate(async (files) => {
    const app = window.__MD_EDITOR_E2E__!;
    app.setWorkspaceFiles(files);
    await app.openFolder();
    await app.openFixture("/fixtures/first.md");
    await app.setMode("source");
  }, documents);
  await page.evaluate(
    async ({ modulePath, files }) => {
      const adapter = await import(modulePath);
      const probe = window as unknown as {
        refreshReads: string[];
        refreshStates: string[];
      };
      probe.refreshReads = [];
      probe.refreshStates = [];
      adapter.setWorkspaceSearchReaderOverride(
        async (_root: string, path: keyof typeof files, _metadata: boolean, livePath: string) => {
          probe.refreshReads.push(path);
          if (path === livePath) return { kind: "eligible", filePath: path };
          const markdown = files[path];
          let hash = 0x811c9dc5;
          for (let index = 0; index < markdown.length; index += 1) {
            hash = Math.imul(hash ^ markdown.charCodeAt(index), 0x01000193) >>> 0;
          }
          return {
            kind: "read",
            document: {
              filePath: path,
              markdown,
              version: `e2e:${markdown.length}:${hash.toString(16)}`,
            },
          };
        },
      );
    },
    { modulePath: "/src/desktop/file-adapter.ts", files: documents },
  );
  await page.keyboard.press(`${MOD_KEY}+Shift+F`);
  await page.getByRole("searchbox", { name: "搜索工作区" }).fill("needle");
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*2 处/ })).toBeVisible();
  await page.evaluate(() => {
    const root = document.querySelector(".file-tree-scrollbar")!;
    const probe = window as unknown as { refreshStates: string[]; refreshReads: string[] };
    probe.refreshReads.length = 0;
    new MutationObserver(() => {
      const state = root.textContent ?? "";
      const next = state.includes("正在搜索…")
        ? "loading"
        : state.includes("正文")
          ? "results"
          : "empty";
      if (probe.refreshStates.at(-1) !== next) probe.refreshStates.push(next);
    }).observe(root, { childList: true, subtree: true, characterData: true });
  });
  const sample = () =>
    page.evaluate(() => {
      const probe = window as unknown as { refreshStates: string[]; refreshReads: string[] };
      return { states: probe.refreshStates.splice(0), reads: probe.refreshReads.splice(0) };
    });

  await page.getByRole("button", { name: /needle first/ }).click();
  await expect(page.locator(".cm-content")).toBeFocused();
  const sameFile = await sample();
  await page.getByRole("button", { name: "second-needle.md · 1" }).click();
  await page.getByRole("button", { name: /needle second/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot.filePath))
    .toBe("/fixtures/second-needle.md");
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.waitForTimeout(350);
  const crossFile = await sample();
  await page.keyboard.insertText("gone");
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*1 处/ })).toBeVisible();
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect(page.locator('[data-search-path="/fixtures/second-needle.md"]')).toBeVisible();
  await expect.poll(() => searchSelection(page)).toEqual([4, 4]);
  const edit = await sample();
  expect(sameFile.reads).toEqual([]);
  expect(crossFile.reads).toEqual(["/fixtures/second-needle.md"]);
  expect(edit.reads).toEqual([]);
  const states = [...sameFile.states, ...crossFile.states, ...edit.states];
  expect(states).not.toContain("empty");
  expect(states).not.toContain("loading");
});

const savedSearchDraft = "/fixtures/saved-search-draft.md";
const searchTarget = "/fixtures/target.md";
const draftWithHit = "original draft before\n\nneedle in draft";
const targetWithHit = "target before\n\nneedle in target";

async function openSearchOnUntitled(page: Page, includeUnrelatedFiles = false, stamps = true) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(
    async ({ target, draft, markdown, withUnrelated, stamps: searchStamps, platformPath }) => {
      const platform = await import(platformPath);
      platform.setE2eWorkspaceSearchStamps(searchStamps);
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({
        [target]: markdown,
        ...(withUnrelated
          ? { "/fixtures/unrelated-a.md": "Other A", "/fixtures/unrelated-b.md": "Other B" }
          : {}),
      });
      await app.openFolder();
      await app.createNewDocument();
      await app.setMode("source");
      app.applyExternalEdit(draft);
      app.setSelection(2, 5);
    },
    {
      target: searchTarget,
      draft: draftWithHit,
      markdown: targetWithHit,
      withUnrelated: includeUnrelatedFiles,
      stamps,
      platformPath: "/src/testing/e2e-platform.ts",
    },
  );
  const input = page.getByRole("searchbox", { name: "搜索工作区" });
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  await input.fill("needle");
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*2 处/ })).toBeVisible();
  return input;
}

async function clickSavedSearchTarget(page: Page) {
  await page.getByRole("button", { name: "target.md · 1" }).click();
  await page.getByRole("button", { name: /needle in target/ }).click();
  return page.getByRole("button", { name: "保存并继续", exact: true });
}

const searchSnapshot = (page: Page) =>
  page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().snapshot);
const searchSelection = (page: Page) =>
  page.evaluate(() => {
    const { renderer } = window.__MD_EDITOR_E2E__!.getDiagnostics();
    return [renderer?.selectionAnchor, renderer?.selectionHead];
  });

test("first save continues the requested hit and binds the untitled return viewport to the saved file", async ({
  page,
}) => {
  await openSearchOnUntitled(page, true);
  await expect(page.getByText("正在搜索…", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /needle in draft/ }).click();
  await expect
    .poll(() => searchSelection(page))
    .toEqual([draftWithHit.indexOf("needle"), draftWithHit.indexOf("needle") + 6]);
  const session = await page.evaluate(
    () => window.__MD_EDITOR_E2E__!.getDiagnostics().workspaceSession,
  );
  await page.evaluate(
    (path) =>
      window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({ status: "success", actualPath: path }),
    savedSearchDraft,
  );
  await page.evaluate(
    async ({ adapterPath, fixturePath }) => {
      const { setWorkspaceSearchReaderOverride } = await import(adapterPath);
      const { readE2eWorkspaceSearchFile } = await import(fixturePath);
      const probe = { reads: [] as string[], flash: [] as string[] };
      Object.assign(window, { firstSaveSearchProbe: probe });
      setWorkspaceSearchReaderOverride(
        async (root: string, path: string, metadataOnly: boolean, livePath: string | null) => {
          if (!metadataOnly && path !== livePath) probe.reads.push(path);
          return readE2eWorkspaceSearchFile(root, path, metadataOnly, livePath);
        },
      );
      const list = document.querySelector(".file-tree-scrollbar")!;
      new MutationObserver(() => {
        const contents = list.textContent ?? "";
        if (!list.isConnected || !contents.includes("正文")) probe.flash.push("empty");
        if (contents.includes("正在搜索…")) probe.flash.push("loading");
      }).observe(document.querySelector("[data-sidebar-surface]")!, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    },
    { adapterPath: "/src/desktop/file-adapter.ts", fixturePath: "/src/testing/e2e-platform.ts" },
  );
  const save = await clickSavedSearchTarget(page);
  await expect(save).toBeVisible();
  await expect(page.locator("[data-search-row][aria-busy=true]")).toHaveCount(0);
  await save.click();
  await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(searchTarget);
  await expect
    .poll(() => searchSelection(page))
    .toEqual([targetWithHit.indexOf("needle"), targetWithHit.indexOf("needle") + 6]);
  await expect(page.locator(".cm-content")).toBeFocused();
  expect(
    await page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().workspaceSession),
  ).toBe(session);
  const probe = await page.evaluate(
    () =>
      (window as unknown as { firstSaveSearchProbe: { reads: string[]; flash: string[] } })
        .firstSaveSearchProbe,
  );
  expect(probe).toEqual({ reads: [savedSearchDraft, searchTarget], flash: [] });
  await page.getByRole("button", { name: /返回原文，saved-search-draft.md/ }).click();
  await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(savedSearchDraft);
  await expect.poll(() => searchSelection(page)).toEqual([2, 5]);
  await expect(page.locator(".cm-content")).toBeFocused();
});

const scrollableDraft = `${Array.from(
  { length: 26 },
  (_, index) => `draft needle ${String(index + 1).padStart(2, "0")}`,
).join("\n")}\n\norigin tail`;

const readSearchScrollAnchor = (row: Locator) =>
  row.evaluate((anchorRow) => {
    const list = anchorRow.closest(".file-tree-scrollbar")!;
    const bounds = list.getBoundingClientRect();
    const firstVisible = Array.from(
      list.querySelectorAll<HTMLElement>("[data-search-anchor]"),
    ).find((element) => element.getBoundingClientRect().bottom > bounds.top);
    return {
      firstVisible: firstVisible?.dataset.searchAnchor ?? null,
      offset: anchorRow.getBoundingClientRect().top - bounds.top,
      scrollTop: list.scrollTop,
    };
  });

async function openScrollableFirstSaveSearch(page: Page, stamps: boolean) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  await page.evaluate(
    async ({ target, draft, markdown, stamps: searchStamps, platformPath }) => {
      const platform = await import(platformPath);
      platform.setE2eWorkspaceSearchStamps(searchStamps);
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({ [target]: markdown });
      await app.openFolder();
      await app.createNewDocument();
      await app.setMode("source");
      app.applyExternalEdit(draft);
      app.setSelection(2, 5);
    },
    {
      target: searchTarget,
      draft: scrollableDraft,
      markdown: targetWithHit,
      stamps,
      platformPath: "/src/testing/e2e-platform.ts",
    },
  );
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索工作区" }).fill("needle");
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*27 处/ })).toBeVisible();
}

for (const mode of ["unstamped", "stamped"] as const) {
  test(`first save ${mode} path keeps scroll and selection through a controlled recheck`, async ({
    page,
  }) => {
    const stamped = mode === "stamped";
    await openScrollableFirstSaveSearch(page, stamped);
    await expect.poll(() => searchSelection(page)).toEqual([2, 5]);
    await page.getByRole("button", { name: "target.md · 1" }).click();
    const targetRow = page.getByRole("button", { name: /needle in target/ });
    await expect(targetRow).toBeVisible();
    await targetRow.evaluate((row) => {
      const list = row.closest(".file-tree-scrollbar")!;
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 44;
    });
    await expect
      .poll(async () => (await readSearchScrollAnchor(targetRow)).scrollTop)
      .toBeGreaterThan(0);
    const initialAnchor = await readSearchScrollAnchor(targetRow);
    expect(initialAnchor.offset).toBeGreaterThan(20);

    await page.evaluate(
      async ({ adapterPath, fixturePath, saved }) => {
        const { setWorkspaceSearchReaderOverride } = await import(adapterPath);
        const { readE2eWorkspaceSearchFile } = await import(fixturePath);
        const probe = { reads: [] as string[], flash: [] as string[] };
        const holder = window as unknown as {
          releaseFirstSaveRead?: () => void;
          firstSaveDelayProbe?: typeof probe;
        };
        const gate = new Promise<void>((resolve) => {
          holder.releaseFirstSaveRead = resolve;
        });
        holder.firstSaveDelayProbe = probe;
        setWorkspaceSearchReaderOverride(async (root, path, metadataOnly, livePath) => {
          probe.reads.push(path);
          if (path === saved) await gate;
          return readE2eWorkspaceSearchFile(root, path, metadataOnly, livePath);
        });
        const list = document.querySelector(".file-tree-scrollbar")!;
        new MutationObserver(() => {
          const contents = list.textContent ?? "";
          if (!list.isConnected || !contents.includes("正文")) probe.flash.push("empty");
          if (contents.includes("正在搜索…")) probe.flash.push("loading");
        }).observe(document.querySelector("[data-sidebar-surface]")!, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      },
      {
        adapterPath: "/src/desktop/file-adapter.ts",
        fixturePath: "/src/testing/e2e-platform.ts",
        saved: savedSearchDraft,
      },
    );
    await page.evaluate(
      (path) =>
        window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({ status: "success", actualPath: path }),
      savedSearchDraft,
    );
    await targetRow.click();
    const save = page.getByRole("button", { name: "保存并继续", exact: true });
    await expect(save).toBeVisible();
    await save.click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                firstSaveDelayProbe?: { reads: string[] };
              }
            ).firstSaveDelayProbe?.reads.includes("/fixtures/saved-search-draft.md") ?? false,
        ),
      )
      .toBe(true);

    if (stamped) {
      await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(savedSearchDraft);
      await expect(page.locator("button[data-search-row][aria-disabled=true]")).toHaveCount(0);
    } else {
      await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(searchTarget);
      await expect
        .poll(() => searchSelection(page))
        .toEqual([targetWithHit.indexOf("needle"), targetWithHit.indexOf("needle") + 6]);
      await expect(page.locator(".cm-content")).toBeFocused();
      const oldDraftRow = page
        .locator("button[data-search-anchor]")
        .filter({ hasText: "draft needle 01" })
        .first();
      await expect(oldDraftRow).toHaveAttribute("aria-disabled", "true");
      const retainedSelection = await searchSelection(page);
      await oldDraftRow.dispatchEvent("click");
      expect(await searchSelection(page)).toEqual(retainedSelection);
      expect((await searchSnapshot(page)).filePath).toBe(searchTarget);
      expect(
        await page.locator(".cm-content").evaluate((element) => element === document.activeElement),
      ).toBe(true);
    }

    expect(await readSearchScrollAnchor(targetRow)).toEqual(initialAnchor);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { firstSaveDelayProbe: { flash: string[] } }).firstSaveDelayProbe
            .flash,
      ),
    ).toEqual([]);

    await page.evaluate(() =>
      (window as unknown as { releaseFirstSaveRead?: () => void }).releaseFirstSaveRead?.(),
    );
    if (stamped) {
      await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(searchTarget);
      await expect
        .poll(() => searchSelection(page))
        .toEqual([targetWithHit.indexOf("needle"), targetWithHit.indexOf("needle") + 6]);
      await expect(page.locator(".cm-content")).toBeFocused();
    }
    await expect(page.getByRole("button", { name: "saved-search-draft.md · 26" })).toBeVisible();
    await expect(page.getByRole("button", { name: "未命名文档 · 26" })).toHaveCount(0);
    await expect(page.locator("button[data-search-row][aria-disabled=true]")).toHaveCount(0);
    const finalAnchor = await readSearchScrollAnchor(targetRow);
    expect(finalAnchor.scrollTop).toBeGreaterThan(0);
    if (stamped) expect(finalAnchor.firstVisible).toBe(initialAnchor.firstVisible);
    expect(finalAnchor.offset).toBeCloseTo(initialAnchor.offset, 0);
    expect(Math.abs(finalAnchor.scrollTop - initialAnchor.scrollTop)).toBeLessThanOrEqual(2);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { firstSaveDelayProbe: { flash: string[] } }).firstSaveDelayProbe
            .flash,
      ),
    ).toEqual([]);
    await expect(page.locator(".cm-content")).toBeFocused();
    await page.getByRole("button", { name: /返回原文，saved-search-draft\.md/ }).click();
    await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(savedSearchDraft);
    await expect.poll(() => searchSelection(page)).toEqual([2, 5]);
    await expect(page.locator(".cm-content")).toBeFocused();
  });
}

test("an unstamped first-save recheck caps the inert view at 2s and keeps valid selection and expansion", async ({
  page,
}) => {
  await openSearchOnUntitled(page, false, false);
  await page.evaluate(
    async ({ adapterPath, fixturePath, saved }) => {
      const { setWorkspaceSearchReaderOverride } = await import(adapterPath);
      const { readE2eWorkspaceSearchFile } = await import(fixturePath);
      const holder = window as unknown as { releaseFirstSaveRead?: () => void };
      const gate = new Promise<void>((resolve) => {
        holder.releaseFirstSaveRead = resolve;
      });
      setWorkspaceSearchReaderOverride(async (root, path, metadataOnly, livePath) => {
        if (path === saved) await gate;
        return readE2eWorkspaceSearchFile(root, path, metadataOnly, livePath);
      });
    },
    {
      adapterPath: "/src/desktop/file-adapter.ts",
      fixturePath: "/src/testing/e2e-platform.ts",
      saved: savedSearchDraft,
    },
  );
  await page.evaluate(
    (path) =>
      window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({ status: "success", actualPath: path }),
    savedSearchDraft,
  );
  const save = await clickSavedSearchTarget(page);
  await expect(save).toBeVisible();
  await save.click();
  await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(searchTarget);
  await expect(page.locator(".cm-content")).toBeFocused();
  const oldDraftRow = page
    .locator("button[data-search-row]")
    .filter({ hasText: /needle in draft/ })
    .first();
  await expect(oldDraftRow).toBeVisible({ timeout: 1500 });
  // The stalled reread must not outlive the 2s retention window.
  await expect(oldDraftRow).toHaveCount(0, { timeout: 6000 });
  await expect(page.getByText("正在搜索…", { exact: true })).toBeVisible();
  await expect(page.locator(".cm-content")).toBeFocused();
  expect((await searchSnapshot(page)).filePath).toBe(searchTarget);
  await expect(page.getByRole("searchbox", { name: "搜索工作区" })).toHaveValue("needle");

  await page.evaluate(() =>
    (window as unknown as { releaseFirstSaveRead?: () => void }).releaseFirstSaveRead?.(),
  );
  await expect(page.getByRole("button", { name: "saved-search-draft.md · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "未命名文档 · 1" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "target.md · 1" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.getByRole("button", { name: /needle in target/ })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(page.locator(".cm-content")).toBeFocused();
  expect((await searchSnapshot(page)).filePath).toBe(searchTarget);
});

test("a late recheck error releases the retained first-save view without moving editor focus", async ({
  page,
}) => {
  const input = await openSearchOnUntitled(page, false, false);
  await page.evaluate(
    async ({ adapterPath, fixturePath, saved }) => {
      const { setWorkspaceSearchReaderOverride } = await import(adapterPath);
      const { readE2eWorkspaceSearchFile } = await import(fixturePath);
      const holder = window as unknown as {
        lateRecheckError?: {
          reads: string[];
          held: boolean;
          pending: boolean;
          release?: () => void;
        };
      };
      const probe = {
        reads: [] as string[],
        held: false,
        pending: true,
        release: undefined as (() => void) | undefined,
      };
      holder.lateRecheckError = probe;
      const gate = new Promise<void>((resolve) => {
        probe.release = resolve;
      });
      setWorkspaceSearchReaderOverride(async (root, path, metadataOnly, livePath) => {
        probe.reads.push(path);
        if (path === saved && probe.pending && !metadataOnly) {
          probe.held = true;
          await gate;
          probe.pending = false;
          return {
            kind: "read" as const,
            document: {
              filePath: path,
              markdown: null as unknown as string,
              version: "late-error",
            },
          };
        }
        return readE2eWorkspaceSearchFile(root, path, metadataOnly, livePath);
      });
    },
    {
      adapterPath: "/src/desktop/file-adapter.ts",
      fixturePath: "/src/testing/e2e-platform.ts",
      saved: savedSearchDraft,
    },
  );
  await page.evaluate(
    (path) =>
      window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({ status: "success", actualPath: path }),
    savedSearchDraft,
  );
  const save = await clickSavedSearchTarget(page);
  await expect(save).toBeVisible();
  await save.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { lateRecheckError?: { held: boolean } }).lateRecheckError?.held ??
          false,
      ),
    )
    .toBe(true);
  await expect.poll(async () => (await searchSnapshot(page)).filePath).toBe(searchTarget);
  await expect
    .poll(() => searchSelection(page))
    .toEqual([targetWithHit.indexOf("needle"), targetWithHit.indexOf("needle") + 6]);
  await expect(page.locator(".cm-content")).toBeFocused();
  const oldDraftRow = page
    .locator("button[data-search-anchor]")
    .filter({ hasText: "needle in draft" })
    .first();
  await expect(oldDraftRow).toHaveAttribute("aria-disabled", "true");
  const retainedSelection = await searchSelection(page);
  await oldDraftRow.dispatchEvent("click");
  expect(await searchSelection(page)).toEqual(retainedSelection);

  await page.evaluate(() =>
    (
      window as unknown as { lateRecheckError?: { release?: () => void } }
    ).lateRecheckError?.release?.(),
  );
  await expect(page.locator(".file-tree-scrollbar")).toContainText("搜索失败");
  await expect(page.getByRole("button", { name: /needle in draft/ })).toHaveCount(0);
  await expect(page.locator("button[data-search-row][aria-disabled=true]")).toHaveCount(0);
  await expect(page.locator(".cm-content")).toBeFocused();
  expect((await searchSnapshot(page)).filePath).toBe(searchTarget);

  await input.fill("other-files");
  await input.fill("needle");
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*2 处/ })).toBeVisible();
  await page.waitForTimeout(2200);
  await expect(page.getByRole("button", { name: /正文.*2 个文件.*2 处/ })).toBeVisible();
  await expect(page.locator(".file-tree-scrollbar")).not.toContainText("搜索失败");
});

for (const status of ["cancel", "failure"] as const) {
  test(`an untitled native save ${status} retains the draft and the hit`, async ({ page }) => {
    await openSearchOnUntitled(page);
    await page.evaluate(
      (result) => window.__MD_EDITOR_E2E__!.enqueueSaveBehavior({ status: result }),
      status,
    );
    const save = await clickSavedSearchTarget(page);
    await save.click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.saveLog.at(-1)?.status,
        ),
      )
      .toBe(status);
    await expect(page.getByRole("button", { name: /needle in target/ })).toBeVisible();
    await expect(page.locator("[data-search-row][aria-busy=true]")).toHaveCount(0);
    expect(await searchSnapshot(page)).toMatchObject({
      filePath: null,
      markdown: draftWithHit,
      isDirty: true,
    });
  });
}

for (const invalidate of [
  "query",
  "edit",
  "version",
  "second click",
  "same-root reopen",
] as const) {
  test(`first save does not land an older search hit after ${invalidate}`, async ({ page }) => {
    const input = await openSearchOnUntitled(page);
    await page.evaluate(
      async ({ pathname, saved, target, markdown, mode }) => {
        const app = window.__MD_EDITOR_E2E__!;
        app.enqueueSaveBehavior({ status: "success", actualPath: saved, delayMs: 700 });
        const adapter = await import(pathname);
        const holder = window as unknown as {
          searchReadPending: boolean;
          releaseSearchRead?: () => void;
        };
        adapter.setWorkspaceSearchReaderOverride(
          async (_root: string, path: string, _metadata: boolean, live: string | null) => {
            if (path === live) return { kind: "eligible", filePath: path };
            const text = app.readPersistedMarkdown(path);
            if (text === null) return { kind: "skipped", reason: "missing" };
            let hash = 0x811c9dc5;
            for (let index = 0; index < text.length; index += 1)
              hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
            const savedSource = app.getDiagnostics().snapshot.filePath === saved;
            if (
              savedSource &&
              path === target &&
              (mode === "same-root reopen" || mode === "second click")
            ) {
              holder.searchReadPending = true;
              await new Promise<void>((resolve) => {
                const previous = holder.releaseSearchRead;
                holder.releaseSearchRead = () => {
                  previous?.();
                  resolve();
                };
              });
            }
            return {
              kind: "read",
              document: {
                filePath: path,
                markdown:
                  savedSource && path === target && mode === "version"
                    ? markdown.replace("needle", "gone!!")
                    : text,
                version:
                  savedSource && path === target && mode === "version"
                    ? "new-same-length-version"
                    : `e2e:${text.length}:${hash.toString(16)}`,
              },
            };
          },
        );
      },
      {
        pathname: "/src/desktop/file-adapter.ts",
        saved: savedSearchDraft,
        target: searchTarget,
        markdown: targetWithHit,
        mode: invalidate,
      },
    );
    const save = await clickSavedSearchTarget(page);
    await save.click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().platform.nativeSaveCount),
      )
      .toBe(1);
    if (invalidate === "query") {
      await input.fill("different");
      await input.fill("needle");
    } else if (invalidate === "edit") {
      await page.evaluate(
        (text) => window.__MD_EDITOR_E2E__!.applyExternalEdit(text),
        `${draftWithHit} later`,
      );
    } else if (invalidate === "second click" || invalidate === "same-root reopen") {
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { searchReadPending: boolean }).searchReadPending,
          ),
        )
        .toBe(true);
      if (invalidate === "same-root reopen") {
        const session = await page.evaluate(
          () => window.__MD_EDITOR_E2E__!.getDiagnostics().workspaceSession,
        );
        await page.evaluate(() => window.__MD_EDITOR_E2E__!.openFolder());
        await expect
          .poll(() =>
            page.evaluate(() => window.__MD_EDITOR_E2E__!.getDiagnostics().workspaceSession),
          )
          .toBeGreaterThan(session);
      } else {
        const draftGroup = page.getByRole("button", { name: "saved-search-draft.md · 1" });
        await expect(draftGroup).toBeVisible();
        if ((await draftGroup.getAttribute("aria-expanded")) === "false") await draftGroup.click();
        await page.getByRole("button", { name: /needle in draft/ }).click();
      }
      await page.evaluate(() =>
        (window as unknown as { releaseSearchRead?: () => void }).releaseSearchRead?.(),
      );
    }
    await expect
      .poll(() =>
        page.evaluate(
          (path) => window.__MD_EDITOR_E2E__!.readPersistedMarkdown(path),
          savedSearchDraft,
        ),
      )
      .toBe(draftWithHit);
    if (invalidate === "version")
      await expect(page.getByText("搜索结果已失效，请重新选择")).toBeVisible();
    if (invalidate === "edit") {
      expect((await searchSnapshot(page)).markdown).toBe(`${draftWithHit} later`);
    } else if (invalidate !== "same-root reopen") {
      expect((await searchSnapshot(page)).filePath).toBe(savedSearchDraft);
    }
    expect(await searchSelection(page)).not.toEqual([
      targetWithHit.indexOf("needle"),
      targetWithHit.indexOf("needle") + 6,
    ]);
  });
}

test("a slow result shows row-local feedback and lets the editor take focus back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const source = "/fixtures/origin.md";
  await page.evaluate(
    async ({ from, to, markdown }) => {
      const app = window.__MD_EDITOR_E2E__!;
      app.setWorkspaceFiles({ [from]: "origin body", [to]: markdown });
      await app.openFolder();
      await app.openFixture(from);
      await app.setMode("source");
    },
    { from: source, to: searchTarget, markdown: targetWithHit },
  );
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  await page.getByRole("searchbox").fill("needle");
  const row = page.getByRole("button", { name: /needle in target/ });
  await expect(row).toBeVisible();

  await page.evaluate(async (path) => {
    const adapter = await import(path);
    const holder = window as unknown as { releaseSearchRead?: () => void };
    adapter.setWorkspaceSearchReaderOverride(async (_root: string, filePath: string) => {
      await new Promise<void>((resolve) => {
        holder.releaseSearchRead = resolve;
      });
      return {
        kind: "read",
        document: { filePath, markdown: "needle moved", version: "new-version" },
      };
    });
  }, "/src/desktop/file-adapter.ts");
  const height = (await row.boundingBox())?.height;
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-busy", "true");
  expect((await row.boundingBox())?.height).toBe(height);
  await expect(page.getByText("正在搜索…", { exact: true })).toHaveCount(0);

  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.insertText("typed ");
  await page.evaluate(() =>
    (window as unknown as { releaseSearchRead?: () => void }).releaseSearchRead?.(),
  );
  await expect(row).not.toHaveAttribute("aria-busy", "true");
  await expect(editor).toBeFocused();
  expect(await searchSnapshot(page)).toMatchObject({ filePath: source, isDirty: true });
});

test("a removed result above the viewport keeps the first visible match in place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSyntheticApp(page);
  const markdown = Array.from(
    { length: 60 },
    (_, index) => `needle ${String(index + 1).padStart(2, "0")}`,
  ).join("\n");
  await page.evaluate(async (text) => {
    const app = window.__MD_EDITOR_E2E__!;
    app.setWorkspaceFiles({ "/fixtures/source.md": text });
    await app.openFolder();
    await app.setMode("source");
  }, markdown);
  await page.getByRole("button", { name: "搜索文件", exact: true }).click();
  await page.getByRole("searchbox").fill("needle");
  const anchor = page.getByRole("button", { name: /needle 21$/ });
  await expect(anchor).toBeVisible();
  const readAnchor = () =>
    anchor.evaluate((row) => {
      const list = row.closest(".file-tree-scrollbar")!;
      const top = list.getBoundingClientRect().top;
      const firstVisible = Array.from(list.querySelectorAll("[data-search-anchor]")).find(
        (element) => element.getBoundingClientRect().bottom > top,
      );
      return { firstVisible: firstVisible === row, offset: row.getBoundingClientRect().top - top };
    });
  await anchor.evaluate((row) => {
    const list = row.closest(".file-tree-scrollbar")!;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top + 2;
  });
  await expect.poll(readAnchor).toMatchObject({ firstVisible: true });
  // Engines round scrollTop differently. Compare against the position the browser actually applied.
  const { offset: initialOffset } = await readAnchor();

  await page.locator(".cm-content").focus();
  const changed = await page.evaluate(
    (text) => window.__MD_EDITOR_E2E__!.applyExternalEdit(text).status,
    markdown.replace("needle 01", "hidden 01"),
  );
  expect(changed).toBe("applied");
  await expect(page.getByRole("button", { name: /正文.*1 个文件.*59 处/ })).toBeVisible();
  await expect.poll(readAnchor).toMatchObject({ firstVisible: true });
  await expect.poll(async () => (await readAnchor()).offset).toBeCloseTo(initialOffset, 0);
  await expect(page.locator(".cm-content")).toBeFocused();
});
