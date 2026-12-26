import { expect, test, type Page } from "@playwright/test";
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

async function refuseRename(page: Page, name: string) {
  const before = await disk(page);
  await tree(page, name).click({ button: "right" });
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: "system file manager" });
  await expect(notice).toContainText(/original.*unchanged.*export.*rename.*reopen/i);
  await expect(page.locator("aside input")).toHaveCount(0);
  const after = await disk(page);
  expect(after.events).toEqual(before.events);
  expect(after.files).toEqual(before.files);
  expect(after.writes).toEqual(before.writes);
  expect(after.commits).toEqual(before.commits);
  expect(await page.locator("body").getAttribute("data-exported")).toBeNull();
}

test("refuses a file rename before copying, preserves the selection and only exports on request", async ({
  page,
}) => {
  await edit(page, "本地稿");
  await page.keyboard.press("Shift+ArrowLeft");
  const selection = async () => {
    await editor(page).focus();
    return page.evaluate(() => window.getSelection()?.toString());
  };
  expect(await selection()).toBe("稿");
  await refuseRename(page, "a.md");
  expect(await selection()).toBe("稿");
  await expect(page.getByRole("banner")).toContainText("/Root/a.md");
  await expect(page.getByRole("banner")).toContainText("a.md*");
  await edit(page, "更新稿");
  await page.getByTitle("Export Markdown").click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-exported",
    JSON.stringify(["a.md", "更新稿"]),
  );
  await expect(editor(page)).toHaveText("更新稿");
  await expect(page.getByRole("banner")).toContainText("a.md*");
  const before = await disk(page);
  expect(before.commits).toEqual([]);
  expect(before.writes).toEqual([]);
  expect(before.files["a.md"].text).toBe("Original A");
  expect(before.files["c.md"]).toBeUndefined();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("banner")).not.toContainText(".md*");
  expect((await disk(page)).commits).toMatchObject([
    { entry: "A", path: "a.md", bytes: [...Buffer.from("更新稿")] },
  ]);
});

test("keeps a failed checkpoint and later input on refusal, export and reopen", async ({
  page,
}) => {
  await edit(page, "本地稿");
  await page.evaluate(() => {
    window.raceDisk.fault = "reject";
  });
  await page.keyboard.press("ControlOrMeta+s");
  const copies = page.getByRole("button", { name: /Unsaved copies/ });
  await expect(copies).toBeVisible();
  await edit(page, "更新稿");
  await page.evaluate(() => {
    window.raceDisk.inspect().files["a.md"].text = "external-source";
  });
  await refuseRename(page, "a.md");
  await expect(editor(page)).toHaveText("更新稿");
  await expect(page.getByRole("banner")).toContainText("a.md*");
  await copies.press("Enter");
  const copy = page.getByRole("button", { name: /Export copy.*a\.md #1/ });
  await copy.press("Enter");
  await expect(page.locator("body")).toHaveAttribute(
    "data-exported",
    JSON.stringify(["a.md-recovery-1.md", "本地稿"]),
  );
  await copy.press("Escape");
  await expect(page.getByRole("banner")).toContainText("a.md*");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("status").filter({ hasText: "Save failed" })).toBeVisible();
  const before = await disk(page);
  expect(before.files["a.md"].text).toBe("external-source");
  expect(before.commits).toEqual([]);
  expect(before.writes).toHaveLength(1);
  await page.keyboard.press("ControlOrMeta+o");
  await expect(editor(page)).toHaveText("external-source");
  await expect(page.getByRole("banner")).not.toContainText(".md*");
  await copies.press("Enter");
  const latest = page.getByRole("button", { name: /Export copy.*a\.md #2/ });
  await latest.press("Enter");
  await expect(page.locator("body")).toHaveAttribute(
    "data-exported",
    JSON.stringify(["a.md-recovery-2.md", "更新稿"]),
  );
  await latest.press("Escape");
  await edit(page, "reviewed");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByRole("banner")).not.toContainText(".md*");
  const after = await disk(page);
  expect(after.commits).toMatchObject([{ entry: "A", bytes: [...Buffer.from("reviewed")] }]);
  expect(after.writes).toHaveLength(before.writes.length + 1);
});

test("leaves an explicit save in progress on its original handle and retains newer input", async ({
  page,
}) => {
  await edit(page, "saving");
  await page.evaluate(() => window.raceDisk.hold("close:a.md"));
  await page.keyboard.press("ControlOrMeta+s");
  await page.waitForFunction(() => window.raceDisk.inspect().held.includes("close:a.md"));
  await edit(page, "latest");
  await refuseRename(page, "a.md");
  await page.evaluate(() => window.raceDisk.release());
  await expect
    .poll(async () => (await disk(page)).commits)
    .toMatchObject([{ entry: "A", bytes: [...Buffer.from("saving")] }]);
  await expect(editor(page)).toHaveText("latest");
  await expect(page.getByRole("banner")).toContainText("a.md*");
});

test("gives the same instructions for a folder exposing only move(name)", async ({ page }) => {
  await page.evaluate(() => {
    window.raceDisk.layout = "nested";
  });
  await page.keyboard.press("ControlOrMeta+Alt+o");
  await expect(page.getByRole("banner")).toContainText("/Root/sub/a.md");
  await edit(page, "draft");
  await refuseRename(page, "sub");
  await expect(page.getByRole("banner")).toContainText("/Root/sub/a.md");
  await expect(page.getByRole("banner")).toContainText("a.md*");
  await expect(editor(page)).toHaveText("draft");
  expect((await disk(page)).files["sub/a.md"].text).toBe("Original A");
});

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

for (const dirty of [false, true]) {
  test(
    "protects externally changed bytes on ordinary save after refusal (dirty=" + dirty + ")",
    async ({ page }) => {
      if (dirty) await edit(page, "local");
      await page.evaluate(() => {
        window.raceDisk.inspect().files["a.md"].text = "external";
      });
      await refuseRename(page, "a.md");
      await refuseRename(page, "b.md");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("status").filter({ hasText: "Saving is blocked" })).toContainText(
        "reopen",
      );
      await expect(editor(page)).toHaveText(dirty ? "local" : "Original A");
      expect((await page.getByRole("banner").innerText()).includes("a.md*")).toBe(dirty);
      await edit(page, "latest");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("status").filter({ hasText: "Saving is blocked" })).toBeVisible();
      await page.getByTitle("Export Markdown").click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-exported",
        JSON.stringify(["a.md", "latest"]),
      );
      await expect(page.getByRole("banner")).toContainText("a.md*");
      const before = await disk(page);
      expect(before.files["a.md"].text).toBe("external");
      expect(before.writes).toEqual([]);
      expect(before.commits).toEqual([]);
      await page.keyboard.press("ControlOrMeta+o");
      await expect(editor(page)).toHaveText("external");
      await edit(page, "reviewed");
      await page.keyboard.press("ControlOrMeta+s");
      await expect(page.getByRole("banner")).not.toContainText(".md*");
      expect((await disk(page)).commits).toMatchObject([
        { entry: "A", bytes: [...Buffer.from("reviewed")] },
      ]);
    },
  );
}

test("exports only the latest unsaved draft after switching away from a refused rename", async ({
  page,
}) => {
  await edit(page, "first draft");
  await page.evaluate(() => {
    window.raceDisk.inspect().files["a.md"].text = "external A";
  });
  await refuseRename(page, "a.md");
  await edit(page, "latest draft");
  await tree(page, "b.md").click();
  await expect(editor(page)).toHaveText("Original B");
  const copies = page.getByRole("button", { name: /Unsaved copies/ });
  await copies.press("Enter");
  const exportCopy = page.getByRole("button", { name: /Export copy/ });
  await expect(exportCopy).toHaveCount(1);
  expect(await page.locator("body").getAttribute("data-exported")).toBeNull();
  await exportCopy.press("Enter");
  await expect(page.locator("body")).toHaveAttribute(
    "data-exported",
    JSON.stringify(["a.md-recovery-1.md", "latest draft"]),
  );
  await exportCopy.press("Escape");
  await tree(page, "a.md").click();
  await expect(editor(page)).toHaveText("external A");
  expect((await disk(page)).commits).toEqual([]);
});
