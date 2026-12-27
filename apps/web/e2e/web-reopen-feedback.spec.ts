import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { installRaceDisk } from "./save-race-disk";

test.use({ locale: "en-US", acceptDownloads: true });
const editor = (page: Page) => page.locator("main .cm-content");
const item = (page: Page, name: string) => page.locator("aside").getByText(name, { exact: true });
const notice = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Reopening was stopped to keep your newer edits" });
const shortcut = (page: Page, key: string) => page.keyboard.press("ControlOrMeta+" + key);
const disk = (page: Page) => page.evaluate(() => window.raceDisk.inspect());
const latest = "Latest edit 文";
type EntryPoint = "tree" | "single";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installRaceDisk);
  await page.goto(process.env.WEB_SAVE_URL ?? "http://127.0.0.1:52763/playground/");
  await expect(editor(page)).toHaveText("Preserved draft", { timeout: 30000 });
});

async function edit(page: Page, text: string) {
  await editor(page).focus();
  await shortcut(page, "a");
  await page.keyboard.insertText(text);
  await expect(editor(page)).toHaveText(text);
}

async function open(page: Page, via: EntryPoint, name = "a.md") {
  if (via === "tree") await item(page, name).click();
  else {
    await page.evaluate((target) => {
      window.raceDisk.pick = target;
    }, name);
    await shortcut(page, "o");
  }
}

async function begin(page: Page, via: EntryPoint) {
  await page.getByRole("button", { name: "Open Local Folder" }).click();
  await expect(editor(page)).toHaveText("Original A");
  if (via === "single") await shortcut(page, "o");
  const path = via === "tree" ? "(/Root/a.md)" : "(a.md)";
  await expect(page.getByRole("banner")).toContainText(path);
  await expect(editor(page)).toHaveText("Original A");
}

async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

async function readCount(page: Page) {
  return (await disk(page)).events.filter((event) => event.startsWith("read:A#")).length;
}

async function failSave(page: Page, fault: "denied" | "lost-ack") {
  await edit(page, "Submitted draft");
  if (fault === "lost-ack")
    await page.evaluate(() => {
      window.raceDisk.fault = "lost-ack";
    });
  await shortcut(page, "s");
  await expect(
    page.getByRole("status").filter({ hasText: /save failed|could not confirm/i }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Unsaved copies/ })).toHaveText(/\(1\)/);
}

async function attach(page: Page, info: TestInfo, label: string) {
  await info.attach(label, {
    contentType: "application/json",
    body: JSON.stringify({
      ...(await disk(page)),
      body: await editor(page).innerText(),
      dirty: (await page.getByRole("banner").innerText()).includes("a.md*"),
      notice: await notice(page).count(),
      selection: await page.evaluate(() => window.getSelection()?.toString()),
    }),
  });
}

for (const via of ["tree", "single"] as const) {
  for (const fault of ["denied", "lost-ack"] as const) {
    test(`a protected ${via} reopen explains why the ${fault} draft stays open`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: via === "tree" ? "light" : "dark" });
      if (fault === "denied") {
        await page.evaluate(() => {
          const host = window as Window & {
            showDirectoryPicker: () => Promise<
              FileSystemDirectoryHandle & {
                entries(): AsyncIterable<[string, FileSystemHandle]>;
              }
            >;
            showOpenFilePicker: () => Promise<FileSystemFileHandle[]>;
          };
          let denied = false;
          const install = (handle: FileSystemFileHandle) => {
            const write = handle.createWritable.bind(handle);
            handle.createWritable = async (options) => {
              if (denied) return write(options);
              denied = true;
              throw new DOMException("createWritable denied", "NotAllowedError");
            };
          };
          const pickDirectory = host.showDirectoryPicker.bind(host);
          host.showDirectoryPicker = async () => {
            const directory = await pickDirectory();
            const entries = directory.entries.bind(directory);
            directory.entries = async function* () {
              for await (const [name, handle] of entries()) {
                if (name === "a.md") install(handle as FileSystemFileHandle);
                yield [name, handle];
              }
            };
            return directory;
          };
          const pick = host.showOpenFilePicker.bind(host);
          host.showOpenFilePicker = async () => {
            const handles = await pick();
            for (const handle of handles) install(handle);
            return handles;
          };
        });
      }
      await begin(page, via);
      const downloads: string[] = [];
      page.on("download", (download) => downloads.push(download.suggestedFilename()));
      await failSave(page, fault);
      await edit(page, latest);
      await page.keyboard.press("Shift+ArrowLeft");
      const before = await disk(page);
      const reads = await readCount(page);
      expect(before.commits.map(({ entry, bytes }) => ({ entry, bytes }))).toEqual(
        fault === "denied" ? [] : [{ entry: "A", bytes: [...Buffer.from("Submitted draft")] }],
      );
      expect(before.files["a.md"].text).toBe(fault === "denied" ? "Original A" : "Submitted draft");
      await open(page, via);
      await expect.poll(() => readCount(page)).toBe(reads + 1);
      await settle(page);
      await editor(page).focus();
      await attach(page, info, "reopen");
      expect
        .soft(await notice(page).allTextContents())
        .toEqual([expect.stringContaining("Try saving again or export the current document")]);
      await expect(editor(page)).toHaveText(latest);
      await expect(page.getByRole("banner")).toContainText("a.md*");
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("文");
      expect((await disk(page)).files).toEqual(before.files);
      expect((await disk(page)).writes).toEqual(before.writes);
      expect((await disk(page)).commits).toEqual(before.commits);
      await expect(page.getByRole("button", { name: /Unsaved copies/ })).toHaveText(/\(1\)/);
      expect(downloads).toEqual([]);

      const downloading = page.waitForEvent("download");
      await page.getByTitle("Export Markdown").click();
      const download = await downloading;
      const chunks: Buffer[] = [];
      for await (const chunk of await download.createReadStream()) chunks.push(chunk);
      const exportedBytes = Array.from(Buffer.concat(chunks));
      expect(exportedBytes).toEqual([...Buffer.from(latest)]);
      await info.attach("explicit export", {
        contentType: "application/json",
        body: JSON.stringify({ name: download.suggestedFilename(), bytes: exportedBytes }),
      });
      expect(downloads).toEqual(["a.md"]);
      expect((await disk(page)).commits).toEqual(before.commits);
      await shortcut(page, "s");
      await expect(page.getByRole("banner")).not.toContainText("a.md*");
      expect((await disk(page)).commits.map(({ entry, bytes }) => ({ entry, bytes }))).toEqual([
        ...before.commits.map(({ entry, bytes }) => ({ entry, bytes })),
        { entry: "A", bytes: [...Buffer.from(latest)] },
      ]);
    });
  }
}

for (const via of ["tree", "single"] as const) {
  test(`${via} reopen protects an edit made during the read`, async ({ page }, info) => {
    await begin(page, via);
    await page.evaluate(() => window.raceDisk.hold("read:a.md"));
    await open(page, via);
    await expect.poll(async () => (await disk(page)).held).toContain("read:a.md");
    await edit(page, latest);
    await page.evaluate(() => window.raceDisk.release("read:a.md"));
    await settle(page);
    await attach(page, info, "edit during reopen");
    expect.soft(await notice(page).count()).toBe(1);
    await expect(editor(page)).toHaveText(latest);
    await expect(page.getByRole("banner")).toContainText("a.md*");
    expect((await disk(page)).commits).toEqual([]);
  });
}

test("a superseded reopen and a cancelled picker stay quiet", async ({ page }, info) => {
  await begin(page, "tree");
  await failSave(page, "lost-ack");
  await edit(page, latest);
  await page.evaluate(() => window.raceDisk.hold("read:a.md"));
  await open(page, "tree");
  await expect.poll(async () => (await disk(page)).held).toContain("read:a.md");
  await open(page, "tree", "b.md");
  await expect(editor(page)).toHaveText("Original B");
  await page.evaluate(() => window.raceDisk.release("read:a.md"));
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await page.evaluate(() => {
    Object.assign(window, {
      showOpenFilePicker: async () => {
        window.raceDisk.inspect().events.push("cancel-open");
        throw new DOMException("cancelled", "AbortError");
      },
    });
  });
  await shortcut(page, "o");
  await expect.poll(async () => (await disk(page)).events).toContain("cancel-open");
  await settle(page);
  await expect(notice(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText("Original B");
  await attach(page, info, "cancelled and superseded open");
});

test("conflict recovery still opens disk text and preserves the manual copy", async ({ page }) => {
  await begin(page, "tree");
  await edit(page, latest);
  await item(page, "a.md").click({ button: "right" });
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "system file manager" })).toBeVisible();
  await page.evaluate(() => {
    window.raceDisk.inspect().files["a.md"].text = "External A";
  });
  await shortcut(page, "s");
  await expect(page.getByRole("status").filter({ hasText: "Saving is blocked" })).toBeVisible();
  await open(page, "tree");
  await expect(editor(page)).toHaveText("External A");
  await expect(page.getByRole("banner")).not.toContainText("a.md*");
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Unsaved copies/ })).toHaveText(/\(1\)/);
  expect((await disk(page)).commits).toEqual([]);
});
