import { expect, test, type Page } from "@playwright/test";
import type { FileSystemDirectoryHandleLike } from "../src/lib/web-directory";
import { installRaceDisk } from "./save-race-disk";

test.use({ locale: "en-US", acceptDownloads: false });
const editor = (page: Page) => page.locator("main .cm-content");
const disk = (page: Page) => page.evaluate(() => window.raceDisk.inspect());
const tree = (page: Page, name: string) => page.locator("aside").getByText(name, { exact: true });
async function edit(page: Page, text: string) {
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
  await expect(editor(page)).toHaveText(text);
  await expect(page.getByRole("banner")).toContainText("a.md*");
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(installRaceDisk);
  await page.addInitScript(() => {
    // Read the application's actual Blob without starting a system download.
    HTMLAnchorElement.prototype.click = function () {
      void fetch(this.href)
        .then((response) => response.text())
        .then((text) => {
          document.body.dataset.exported = JSON.stringify([this.download, text]);
        });
    };
  });
  await page.goto(process.env.WEB_SAVE_URL ?? "http://127.0.0.1:52763/playground/");
  await expect(editor(page)).toHaveText("Preserved draft", { timeout: 30000 });
  await page.getByRole("button", { name: "Open Local Folder" }).click();
  await expect(editor(page)).toHaveText("Original A");
});

for (const stage of ["before", "write", "close"] as const) {
  test(
    "protects edits and supports explicit recovery after a source change at " + stage,
    async ({ page }) => {
      await edit(page, "本地稿");
      await page.evaluate(async (phase) => {
        const race = window.raceDisk;
        const change = () => {
          race.inspect().files["a.md"].text = "external-source";
        };
        if (phase === "before") change();
        if (phase === "close") race.hold("close:c.md");
        if (phase !== "write") return;
        const picker = window as unknown as {
          showDirectoryPicker(): Promise<FileSystemDirectoryHandleLike>;
        };
        const folder = await picker.showDirectoryPicker();
        const lookup = folder.getFileHandle.bind(folder);
        folder.getFileHandle = async (name, options) => {
          const handle = await lookup(name, options);
          if (!options?.create) return handle;
          const open = handle.createWritable.bind(handle);
          handle.createWritable = async () => {
            const stream = await open();
            const write = stream.write.bind(stream);
            stream.write = async (data) => {
              await write(data);
              change();
            };
            return stream;
          };
          return handle;
        };
      }, stage);
      await tree(page, "a.md").click({ button: "right" });
      await page.getByText("Rename", { exact: true }).click();
      const field = page.locator("aside input");
      await field.fill("c.md");
      await field.press("Tab");
      if (stage === "close") {
        await page.waitForFunction(() => window.raceDisk.inspect().held.includes("close:c.md"));
        await page.evaluate(() => {
          window.raceDisk.inspect().files["a.md"].text = "external-source";
          window.raceDisk.release();
        });
      }
      const notice = page.getByRole("status").filter({ hasText: "Saving is blocked" });
      await expect(notice).toContainText("reopen");
      await expect(editor(page)).toHaveText("本地稿");
      await edit(page, "更新稿");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(notice).toContainText("Save failed");
      const before = await disk(page);
      expect(before.files["a.md"].text).toBe("external-source");
      expect(before.files["c.md"]?.text).toBe(
        stage === "before" ? undefined : stage === "close" ? "Original A" : "",
      );
      expect(before.commits.map((c) => c.path)).toEqual(stage === "close" ? ["c.md"] : []);
      expect(before.writes.map((c) => c.path)).toEqual(stage === "before" ? [] : ["c.md"]);
      expect(await page.locator("body").getAttribute("data-exported")).toBeNull();
      await page.getByRole("button", { name: /Unsaved copies/ }).press("Enter");
      const copy = page.getByRole("button", { name: /Export copy.*a\.md #2/ });
      await copy.press("Enter");
      await expect(page.locator("body")).toHaveAttribute(
        "data-exported",
        JSON.stringify(["a.md-recovery-2.md", "更新稿"]),
      );
      await expect(page.getByRole("banner")).toContainText("a.md*");
      await copy.press("Escape");
      await page.keyboard.press("ControlOrMeta+o");
      await expect(editor(page)).toHaveText("external-source");
      await expect(page.getByRole("banner")).not.toContainText(".md*");
      await edit(page, "reviewed");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("banner")).not.toContainText(".md*");
      const after = await disk(page);
      expect(after.commits.at(-1)).toMatchObject({
        entry: "A",
        bytes: [...Buffer.from("reviewed")],
      });
      expect(after.writes).toHaveLength(before.writes.length + 1);
    },
  );
}

test("does not report confirmed A after the delayed opening of B", async ({ page }) => {
  await edit(page, "v1");
  await page.evaluate(() => {
    window.raceDisk.fault = "reject";
  });
  await page.keyboard.press("ControlOrMeta+s");
  const copies = page.getByRole("button", { name: /Unsaved copies/ });
  await expect(copies).toBeVisible();
  await edit(page, "v2");
  await page.evaluate(() => window.raceDisk.hold("read:b.md"));
  await tree(page, "b.md").click();
  await page.waitForFunction(() => window.raceDisk.inspect().held.includes("read:b.md"));
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("banner")).not.toContainText("a.md*");
  await page.evaluate(() => window.raceDisk.release());
  await expect(editor(page)).toHaveText("Original B");
  await expect(copies).toHaveCount(0);
  expect((await disk(page)).commits).toMatchObject([{ entry: "A", bytes: [...Buffer.from("v2")] }]);
});
