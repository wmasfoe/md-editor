// Run against the real Web app with WEB_SAVE_URL pointing to its /playground/ URL.
// pnpm --dir apps/web exec playwright test --config e2e save-browser-contracts --workers=1
import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { installSaveFixture, type Choice } from "./save-file-system";

test.use({ browserName: "chromium", locale: "en-US", acceptDownloads: true });

const editor = (page: Page) => page.locator("main .cm-content");
const treeItem = (page: Page, name: string) =>
  page.locator("aside").getByText(name, { exact: true });
const title = (page: Page, text: string) => page.locator("header").getByText(text, { exact: true });
const expectedWrite = (id: string, text: string, name = "note.md") => ({
  id,
  name,
  bytes: Array.from(Buffer.from(text, "utf8")),
});

type Observation = Awaited<ReturnType<typeof observe>>;
const observations = new WeakMap<Page, Observation[]>();
const downloads = new WeakMap<Page, string[]>();
const exportedBytes = new WeakMap<Page, number[]>();
async function observe(page: Page, label: string) {
  // Use only the visible editor and DOM Selection. All fixture documents are one line.
  await editor(page).focus();
  return editor(page).evaluate((element, step) => {
    const selection = window.getSelection()!;
    function offset(node: Node | null, pos: number) {
      if (!node || !element.contains(node)) return null;
      const range = document.createRange();
      range.selectNodeContents(element);
      range.setEnd(node, pos);
      return range.toString().length;
    }
    return {
      label: step,
      body: element.textContent,
      header: document.querySelector("header")?.innerText,
      saveError: document.body.innerText
        .split("\n")
        .find((line) => line.startsWith("Save failed:")),
      anchor: offset(selection.anchorNode, selection.anchorOffset),
      head: offset(selection.focusNode, selection.focusOffset),
      draft: localStorage.getItem("md-editor:web:draft"),
    };
  }, label);
}

async function record(page: Page, label: string) {
  const state = await observe(page, label);
  observations.get(page)!.push(state);
  return state;
}

test.beforeEach(async ({ page }) => {
  observations.set(page, []);
  downloads.set(page, []);
  page.on("download", (download) => downloads.get(page)!.push(download.suggestedFilename()));
  await page.addInitScript(installSaveFixture);
  await page.goto(process.env.WEB_SAVE_URL ?? "http://127.0.0.1:5174/playground/");
  await expect(editor(page)).toHaveText("Initial draft", { timeout: 30000 });
});

test.afterEach(async ({ page, browser }, info) => {
  const state = await page.evaluate(() => {
    const { files, events, writes, commits } = window.saveFixture;
    return { files, events, writes, commits, screen: document.body.innerText };
  });
  const evidence = {
    browser: browser.version(),
    observations: observations.get(page),
    downloads: downloads.get(page),
    exportedBytes: exportedBytes.get(page),
    ...state,
  };
  const path = info.outputPath("evidence.json");
  await writeFile(path, JSON.stringify(evidence, null, 2));
  await info.attach("save evidence", { path, contentType: "application/json" });
  expect(state.events).not.toContain("unexpected-save-picker");
  expect(downloads.get(page)).toEqual(info.tags.includes("@export") ? ["note.md"] : []);
});

async function pick(page: Page, choice: Choice, folder = true) {
  await page.evaluate((target) => {
    window.saveFixture.next = target;
    if (target === "input") Reflect.deleteProperty(window, "showOpenFilePicker");
  }, choice);
  await page.keyboard.press(folder ? "ControlOrMeta+Alt+o" : "ControlOrMeta+o");
  const event = choice === "input" ? "input" : folder ? "folder" : "file";
  await expect
    .poll(() => page.evaluate(() => window.saveFixture.events))
    .toContain(event + ":" + choice);
}

async function openFolder(page: Page) {
  await page.getByRole("button", { name: "Open Local Folder" }).click();
  await expect(editor(page)).toHaveText("First notebook");
  await expect(title(page, "note.md")).toBeVisible();
  await record(page, "opened A");
}

async function edit(page: Page, text: string, name = "note.md") {
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect(editor(page)).toHaveText(text);
  await expect(title(page, name + "*")).toBeVisible();
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  const state = await record(page, "edited " + text);
  expect(state).toMatchObject({ body: text, anchor: text.length, head: text.length - 2 });
  return { body: text, anchor: state.anchor, head: state.head };
}

async function assertDisk(page: Page, ...expected: ReturnType<typeof expectedWrite>[]) {
  const disk = await page.evaluate(() => {
    const { writes, commits } = window.saveFixture;
    return { writes, commits };
  });
  expect(disk).toEqual({ writes: expected, commits: expected });
}

async function save(page: Page, name = "note.md") {
  const before = await record(page, "before shortcut");
  await page.keyboard.press("ControlOrMeta+s");
  const clean = title(page, name);
  // Capture the transient failure before the toast disappears. Always check the disk too.
  await expect.soft(clean.or(page.getByText(/^Save failed:/)).first()).toBeVisible();
  expect.soft(await clean.isVisible(), "successful save clears dirty marker").toBe(true);
  expect.soft(await record(page, "after shortcut")).toMatchObject({
    body: before.body,
    anchor: before.anchor,
    head: before.head,
  });
}

async function held(page: Page, operation: string) {
  await expect
    .poll(() => page.evaluate(() => window.saveFixture.events))
    .toContain("held:" + operation);
}

test("different roots with identical paths reset selection and only write B", async ({ page }) => {
  await openFolder(page);
  await edit(page, "unrelated A");
  await pick(page, "B");
  await expect(editor(page)).toHaveText("Other notebook");
  expect.soft(await record(page, "opened B")).toMatchObject({ anchor: 0, head: 0 });
  await edit(page, "saved B 文字");
  await save(page);
  await assertDisk(page, expectedWrite("B", "saved B 文字"));
});

test("a namesake picked outside the folder cannot overwrite its tree entry", async ({ page }) => {
  await openFolder(page);
  await edit(page, "selected A");
  await pick(page, "single", false);
  await expect(editor(page)).toHaveText("Loose document");
  expect.soft(await record(page, "opened standalone")).toMatchObject({ anchor: 0, head: 0 });
  const selection = await edit(page, "independent 稿");
  await page.keyboard.press("ControlOrMeta+s");
  expect
    .soft(await record(page, "standalone shortcut"))
    .toMatchObject({ ...selection, saveError: undefined });
  const disk = await page.evaluate(() => {
    const { files, writes, commits } = window.saveFixture;
    return { original: files.A.text, writes, commits };
  });
  expect(disk.original).toBe("First notebook");
  for (const write of [...disk.writes, ...disk.commits]) {
    expect(write).toEqual(expectedWrite("single", "independent 稿"));
  }
});

for (const refresh of [false, true]) {
  test(
    "reloading the same tree entry preserves selection " +
      (refresh ? "after rescan" : "without rescan"),
    async ({ page }) => {
      await openFolder(page);
      const selection = await edit(page, "selected A");
      await page.evaluate(() => {
        window.saveFixture.files.A.text = "Externally changed";
      });
      if (refresh) {
        await page.getByTitle("Rescan and Refresh").click();
        await expect
          .poll(() =>
            page.evaluate(
              () => window.saveFixture.events.filter((event) => event === "scan:A").length,
            ),
          )
          .toBe(2);
      }
      await treeItem(page, "note.md").click();
      await expect(editor(page)).toHaveText("Externally changed");
      expect
        .soft(await record(page, "trusted reload"))
        .toMatchObject({ ...selection, body: "Externally changed" });
      await edit(page, "after reload");
      await save(page);
      await assertDisk(page, expectedWrite("A", "after reload"));
    },
  );
}

for (const move of ["native", "copy", "reject"] as const) {
  test(
    "active file rename via " + move + " retains edits and saves to the surviving entry",
    async ({ page }) => {
      await page.evaluate((mode) => {
        window.saveFixture.move = mode;
      }, move);
      await openFolder(page);
      const selection = await edit(page, "before rename");
      await treeItem(page, "note.md").click({ button: "right" });
      await page.getByText("Rename", { exact: true }).click();
      const input = page.locator("aside input");
      await input.fill("changed.md");
      await input.press("Enter");
      await expect(input).toHaveCount(0);
      const name = move === "reject" ? "note.md" : "changed.md";
      if (move === "reject") await expect(page.getByText(/move denied/)).toBeVisible();
      await expect(treeItem(page, name)).toBeVisible();
      await expect(title(page, name + "*")).toBeVisible();
      expect.soft(await record(page, "rename " + move)).toMatchObject(selection);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.insertText(" + 文");
      const updated = "before rename + 文";
      await expect(editor(page)).toHaveText(updated);
      await save(page, name);
      const id = move === "copy" ? "A/changed.md" : "A";
      const migration = move === "copy" ? [expectedWrite(id, "First notebook", name)] : [];
      await assertDisk(page, ...migration, expectedWrite(id, updated, name));
    },
  );
}

test("cancelled folder and file pickers preserve the dirty entry", async ({ page }) => {
  await openFolder(page);
  const selection = await edit(page, "keep A");
  for (const folder of [true, false]) {
    await pick(page, "cancel", folder);
    expect(await record(page, "cancel " + (folder ? "folder" : "file"))).toMatchObject(selection);
    await expect(title(page, "note.md*")).toBeVisible();
  }
  await save(page);
  await assertDisk(page, expectedWrite("A", "keep A"));
});

test("a pending root read cannot redirect a save of the still visible entry", async ({ page }) => {
  await openFolder(page);
  const selection = await edit(page, "visible A");
  await page.evaluate(() => window.saveFixture.hold("read", "B"));
  await pick(page, "B");
  await held(page, "read:B");
  expect(await record(page, "B is loading")).toMatchObject(selection);
  await save(page);
  const first = expectedWrite("A", "visible A");
  expect.soft(await page.evaluate(() => window.saveFixture.commits)).toEqual([first]);
  await page.evaluate(() => window.saveFixture.release());
  await expect(editor(page)).toHaveText("Other notebook");
  await edit(page, "visible B");
  await save(page);
  await assertDisk(page, first, expectedWrite("B", "visible B"));
});

test("a late tree read cannot undo a newer choice in the same folder", async ({ page }) => {
  await openFolder(page);
  await page.evaluate(() => {
    window.saveFixture.hold("read", "sibling");
    window.saveFixture.files.A.text = "Current selection";
  });
  await treeItem(page, "second.md").click();
  await held(page, "read:sibling");
  await treeItem(page, "note.md").click();
  await expect(editor(page)).toHaveText("Current selection");
  const selection = await edit(page, "latest note");
  await page.evaluate(() => window.saveFixture.release());
  expect.soft(await record(page, "sibling read finished")).toMatchObject(selection);
  await save(page);
  await assertDisk(page, expectedWrite("A", "latest note"));
});

test("a late single-file read cannot take over a newer folder selection", async ({ page }) => {
  await page.evaluate(() => window.saveFixture.hold("read", "single"));
  await pick(page, "single", false);
  await held(page, "read:single");
  await pick(page, "B");
  await expect(editor(page)).toHaveText("Other notebook");
  const selection = await edit(page, "keep B");
  await page.evaluate(() => window.saveFixture.release());
  expect.soft(await record(page, "single read finished")).toMatchObject(selection);
  await save(page);
  await assertDisk(page, expectedWrite("B", "keep B"));
});

for (const operation of ["scan", "read"] as const) {
  test("late A " + operation + " cannot replace B or steal its write", async ({ page }) => {
    await page.evaluate((kind) => window.saveFixture.hold(kind, "A"), operation);
    await page.getByRole("button", { name: "Open Local Folder" }).click();
    await held(page, operation + ":A");
    await pick(page, "B");
    await expect(editor(page)).toHaveText("Other notebook");
    const selection = await edit(page, "winner B");
    await page.evaluate(() => window.saveFixture.release());
    expect.soft(await record(page, "late " + operation)).toMatchObject(selection);
    await expect.soft(treeItem(page, "second.md")).toHaveCount(0);
    await save(page);
    await assertDisk(page, expectedWrite("B", "winner B"));
  });
}

test("edits during close stay dirty and require a second save", async ({ page }) => {
  await openFolder(page);
  await edit(page, "snapshot one");
  await page.evaluate(() => window.saveFixture.hold("close", "A"));
  await page.keyboard.press("ControlOrMeta+s");
  await held(page, "close:A");
  const selection = await edit(page, "snapshot two");
  await page.evaluate(() => window.saveFixture.release());
  await expect.poll(() => page.evaluate(() => window.saveFixture.commits.length)).toBe(1);
  await expect(title(page, "note.md*")).toBeVisible();
  expect(await record(page, "old save completed")).toMatchObject(selection);
  await assertDisk(page, expectedWrite("A", "snapshot one"));
  await save(page);
  await assertDisk(page, expectedWrite("A", "snapshot one"), expectedWrite("A", "snapshot two"));
});

test("switching documents during close binds each snapshot to its own handle", async ({ page }) => {
  await openFolder(page);
  await edit(page, "snapshot A");
  await page.evaluate(() => window.saveFixture.hold("close", "A"));
  await page.keyboard.press("ControlOrMeta+s");
  await held(page, "close:A");
  await pick(page, "B");
  await expect(editor(page)).toHaveText("Other notebook");
  const selection = await edit(page, "snapshot B");
  await page.evaluate(() => window.saveFixture.release());
  await expect.poll(() => page.evaluate(() => window.saveFixture.commits.length)).toBe(1);
  await expect(title(page, "note.md*")).toBeVisible();
  expect(await record(page, "A committed while editing B")).toMatchObject(selection);
  await assertDisk(page, expectedWrite("A", "snapshot A"));
  await save(page);
  await assertDisk(page, expectedWrite("A", "snapshot A"), expectedWrite("B", "snapshot B"));
});

test("same-name input import saves a draft and only explicit export downloads a copy @export", async ({
  page,
}) => {
  await openFolder(page);
  await pick(page, "input", false);
  await expect(editor(page)).toHaveText("Imported document");
  const selection = await edit(page, "imported 文本");
  await page.keyboard.press("ControlOrMeta+s");
  expect
    .soft(await record(page, "saved import"))
    .toMatchObject({ ...selection, draft: "imported 文本" });
  await assertDisk(page);
  expect(downloads.get(page)).toEqual([]);
  const download = page.waitForEvent("download");
  await page.getByTitle("Export Markdown").click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  exportedBytes.set(page, Array.from(Buffer.concat(chunks)));
  expect(Buffer.concat(chunks)).toEqual(Buffer.from("imported 文本"));
  await expect(title(page, "note.md*")).toBeVisible();
  expect(await record(page, "exported copy")).toMatchObject(selection);
  await assertDisk(page);
});
