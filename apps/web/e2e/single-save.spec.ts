// WEB_SAVE_URL=http://127.0.0.1:5174/playground/ pnpm --dir apps/web exec playwright test --config e2e single-save.spec.ts --workers=1
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { installSaveFixture } from "./save-file-system";
import { instrumentSinglePicker, type Stage } from "./single-save-stream";

test.use({ browserName: "chromium", locale: "en-US", acceptDownloads: true });

const body = (page: Page) => page.locator("main .cm-content");
const marker = (page: Page, dirty: boolean) =>
  page.locator("header").getByText(dirty ? "note.md*" : "note.md", { exact: true });
const first = "Checkpoint 一";
const later = "Next revision 二";
const bytes = (text: string, id = "single") => ({
  id,
  name: "note.md",
  bytes: Array.from(Buffer.from(text, "utf8")),
});

async function disk(page: Page) {
  return page.evaluate(() => {
    const { files, events, writes, commits } = window.saveFixture;
    return { files, events, writes, commits };
  });
}

async function snapshot(page: Page, label: string) {
  return page.evaluate((step) => {
    const editor = document.querySelector("main .cm-content");
    const selection = window.getSelection();
    const { events, writes, commits } = window.saveFixture;
    return {
      step,
      body: editor?.textContent,
      header: document.querySelector("header")?.innerText,
      selection: selection?.toString(),
      anchor: selection?.anchorOffset,
      head: selection?.focusOffset,
      draft: localStorage.getItem("md-editor:web:draft"),
      error: document.body.innerText.split("\n").find((line) => line.startsWith("Save failed:")),
      eventCount: events.length,
      writes: writes.length,
      commits: commits.length,
    };
  }, label);
}

type Trace = {
  steps: Awaited<ReturnType<typeof snapshot>>[];
  downloads: string[];
  exported?: number[];
};
const traces = new WeakMap<Page, Trace>();

async function record(page: Page, label: string) {
  const state = await snapshot(page, label);
  traces.get(page)!.steps.push(state);
  return state;
}

test.beforeEach(async ({ page }) => {
  const trace: Trace = { steps: [], downloads: [] };
  traces.set(page, trace);
  page.on("download", (download) => trace.downloads.push(download.suggestedFilename()));
  await page.addInitScript(installSaveFixture);
  await page.goto(process.env.WEB_SAVE_URL ?? "http://127.0.0.1:5174/playground/");
  await expect(body(page)).toHaveText("Initial draft", { timeout: 30000 });
  await page.evaluate(instrumentSinglePicker);
});

test.afterEach(async ({ page, browser }, info) => {
  const trace = traces.get(page)!;
  await record(page, "final");
  const state = await disk(page);
  const path = info.outputPath("evidence.json");
  await writeFile(
    path,
    JSON.stringify({ title: info.title, browser: browser.version(), ...trace, ...state }, null, 2),
  );
  await info.attach("single-file evidence", { path, contentType: "application/json" });
  expect(trace.downloads).toEqual(info.tags.includes("@export") ? ["note.md"] : []);
  expect(state.events).not.toContain("unexpected-save-picker");
  expect(state.files.A.text).toBe("First notebook");
  expect(state.events.filter((event) => /^writable:(A|sibling)#/.test(event))).toEqual([]);
});

async function openFolder(page: Page) {
  await page.getByRole("button", { name: "Open Local Folder" }).click();
  await expect(body(page)).toHaveText("First notebook");
  await record(page, "folder namesake");
}

async function openFile(page: Page, choice: "single" | "B" | "input" = "single") {
  await page.evaluate((target) => {
    window.saveFixture.next = target;
    if (target === "input") Reflect.deleteProperty(window, "showOpenFilePicker");
  }, choice);
  await page.keyboard.press("ControlOrMeta+o");
  const expected = { single: "Loose document", B: "Other notebook", input: "Imported document" };
  await expect(body(page)).toHaveText(expected[choice]);
  await expect(marker(page, false)).toBeVisible();
  await record(page, "opened " + choice);
}

async function edit(page: Page, value: string) {
  await body(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(value);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(body(page)).toHaveText(value);
  await expect(marker(page, true)).toBeVisible();
  const state = await record(page, "edited");
  expect(state.selection).toBe(value.slice(-1));
}

async function shortcut(page: Page, pauses: Stage[] = []) {
  await page.evaluate((queue) => {
    window.singleSave.pauses = queue;
  }, pauses);
  await page.keyboard.press("ControlOrMeta+s");
  await record(page, "shortcut");
}

async function reached(page: Page, event: string, occurrence = 1) {
  // Fail when the operation was never attempted, even if the dirty marker stayed on.
  await expect
    .poll(
      () =>
        page.evaluate(
          (key) => window.saveFixture.events.filter((value) => value === key).length,
          event,
        ),
      {
        message: "Selected handle must reach " + event + " #" + occurrence,
      },
    )
    .toBeGreaterThanOrEqual(occurrence);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await record(page, event);
}

async function assertEditor(page: Page, text: string, dirty: boolean) {
  await expect(marker(page, dirty)).toBeVisible();
  const state = await record(page, dirty ? "dirty" : "clean");
  expect(state).toMatchObject({ body: text, selection: text.slice(-1) });
  if (!dirty) expect(state.error).toBeUndefined();
}

async function assertWrites(page: Page, writes: ReturnType<typeof bytes>[], commits = writes) {
  const state = await disk(page);
  expect({ writes: state.writes, commits: state.commits }).toEqual({ writes, commits });
}

test("a standalone shortcut waits for create, write and close before clearing dirty", async ({
  page,
}) => {
  await openFile(page);
  await edit(page, first);
  const stages: Stage[] = ["create", "write", "close"];
  await shortcut(page, stages);
  for (const stage of stages) {
    await reached(page, "paused:" + stage + ":single");
    await assertEditor(page, first, true);
    await assertWrites(page, stage === "create" ? [] : [bytes(first)], []);
    expect((await disk(page)).files.single.text).toBe("Loose document");
    await page.evaluate(() => window.singleSave.release());
  }
  await reached(page, "close-resolved:single");
  await assertEditor(page, first, false);
  await assertWrites(page, [bytes(first)]);
  const { files, events } = await disk(page);
  expect(files.single.text).toBe(first);
  expect(
    events.filter((event) => event.startsWith("marker:") || event.includes("-resolved:")),
  ).toEqual([
    "marker:clean",
    "marker:dirty",
    "write-resolved:single",
    "close-resolved:single",
    "marker:clean",
  ]);
});

test("save writes exactly once to the selected namesake even after a cancelled picker", async ({
  page,
}) => {
  await openFolder(page);
  await openFile(page);
  await edit(page, first);
  await page.evaluate(() => {
    window.saveFixture.next = "cancel";
  });
  await page.keyboard.press("ControlOrMeta+o");
  await reached(page, "file:cancel");
  await assertEditor(page, first, true);
  await assertWrites(page, []);
  await shortcut(page);
  await reached(page, "close-resolved:single");
  await assertEditor(page, first, false);
  await assertWrites(page, [bytes(first)]);
  const { events } = await disk(page);
  const selected = events.find((event) => event.startsWith("handle:single#"))!;
  expect(selected).toBeDefined();
  const id = selected.slice("handle:".length);
  expect(events.filter((event) => /^(writable|write|committed):/.test(event))).toEqual([
    "writable:" + id,
    "write:" + id,
    "committed:" + id,
  ]);
});

for (const [stage, change] of [
  ["create", "edit"],
  ["close", "edit"],
  ["close", "switch"],
  ["close", "switch with identical bytes"],
] as const) {
  test("pending " + stage + " cannot clear a later " + change, async ({ page }) => {
    await openFolder(page);
    await openFile(page);
    await edit(page, first);
    await shortcut(page, [stage]);
    await reached(page, "paused:" + stage + ":single");
    await assertEditor(page, first, true);
    await assertWrites(page, stage === "create" ? [] : [bytes(first)], []);
    if (change !== "edit") await openFile(page, "B");
    // A different entry stays dirty even when its text matches the old checkpoint.
    const current = change === "switch with identical bytes" ? first : later;
    await edit(page, current);
    await page.evaluate(() => window.singleSave.release());
    await reached(page, "close-resolved:single");
    await assertEditor(page, current, true);
    await assertWrites(page, [bytes(first)]);
    const target = change === "edit" ? "single" : "B";
    await shortcut(page);
    await reached(page, "close-resolved:" + target, target === "single" ? 2 : 1);
    await assertEditor(page, current, false);
    await assertWrites(page, [bytes(first), bytes(current, target)]);
  });
}

for (const fault of ["denied", "cancel", "write", "close", "unknown"] as const) {
  test("failed standalone save stays dirty without fallback: " + fault, async ({ page }) => {
    await openFolder(page);
    await openFile(page);
    await edit(page, first);
    await page.evaluate((reason) => {
      window.singleSave.failure = reason;
    }, fault);
    await shortcut(page);
    await reached(page, "rejected:" + fault + ":single");
    await assertEditor(page, first, true);
    const attempted = fault === "denied" || fault === "cancel" ? [] : [bytes(first)];
    await assertWrites(page, attempted, fault === "unknown" ? [bytes(first)] : []);
    const { events, files } = await disk(page);
    expect(files.single.text).toBe(fault === "unknown" ? first : "Loose document");
    expect(events.slice(events.indexOf("marker:dirty"))).not.toContain("marker:clean");
    expect(events).not.toContain("close-resolved:single");
    if (fault === "write") expect(events).not.toContain("close-called:single");
  });
}

for (const choice of ["single", "input"] as const) {
  test("explicit export only downloads a copy of " + choice + " @export", async ({ page }) => {
    // Importing via input must detach the previous writable namesake.
    if (choice === "input") await openFile(page);
    await openFile(page, choice);
    await edit(page, first);
    if (choice === "input") {
      await shortcut(page);
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("md-editor:web:draft")))
        .toBe(first);
      await assertEditor(page, first, true);
    }
    await assertWrites(page, []);
    expect(traces.get(page)!.downloads).toEqual([]);
    const pending = page.waitForEvent("download");
    await page.getByTitle("Export Markdown").click();
    const chunks: Buffer[] = [];
    for await (const chunk of await (await pending).createReadStream()) chunks.push(chunk);
    const exported = Array.from(Buffer.concat(chunks));
    traces.get(page)!.exported = exported;
    expect(exported).toEqual(bytes(first).bytes);
    await body(page).focus();
    await assertEditor(page, first, true);
    await assertWrites(page, []);
  });
}
