// WEB_SAVE_URL=http://127.0.0.1:5174/playground/ pnpm --dir apps/web exec playwright test --config e2e save-races.spec.ts --workers=1
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type * as ParentProbe from "./save-race-parent";
import { installRaceDisk } from "./save-race-disk";

test.use({ browserName: "chromium", locale: "en-US", acceptDownloads: false });

const app = process.env.WEB_SAVE_URL ?? "http://127.0.0.1:5174/playground/";
const editor = (page: Page) => page.locator("main .cm-content");
const tree = (page: Page, name: string) => page.locator("aside").getByText(name, { exact: true });
const v1 = "Saved 一";
const v2 = "Latest 二";
const a = "a.md";
const b = "b.md";
const moved = "moved.md";
const traces = new WeakMap<Page, { steps: unknown[]; downloads: string[] }>();

async function observe(page: Page, step: string) {
  // Flush the UI after the virtual I/O promise chain. Never await completion of
  // a competing action here: it may legitimately depend on a still-held gate.
  const result = await page.evaluate(async (label) => {
    function snapshot() {
      const disk = window.raceDisk.inspect();
      const header = document.querySelector("header")?.innerText ?? "";
      const selection = window.getSelection();
      return {
        label,
        ...disk,
        header,
        dirty: header.includes(".md*"),
        text: document.querySelector("main .cm-content")?.textContent,
        selection: [selection?.anchorOffset, selection?.focusOffset],
        draft: localStorage.getItem("md-editor:web:draft"),
      };
    }
    let last = JSON.stringify(snapshot());
    let stable = 0;
    for (;;) {
      await new Promise(requestAnimationFrame);
      const current = snapshot();
      const next = JSON.stringify(current);
      stable = next === last ? stable + 1 : 0;
      if (stable === 2) return current;
      last = next;
    }
  }, step);
  traces.get(page)!.steps.push(result);
  return result;
}

test.beforeEach(async ({ page }) => {
  const trace = { steps: [] as unknown[], downloads: [] as string[] };
  traces.set(page, trace);
  page.on("download", (download) => trace.downloads.push(download.suggestedFilename()));
  await page.addInitScript(installRaceDisk);
  await page.goto(app);
  await expect(editor(page)).toHaveText("Preserved draft", { timeout: 30000 });
});

test.afterEach(async ({ page, browser }, info) => {
  // Also drain outstanding gates on failed assertions to avoid leaking operations.
  await page.evaluate(() => window.raceDisk.release());
  const final = await observe(page, "final");
  const trace = traces.get(page)!;
  const path = info.outputPath("evidence.json");
  await writeFile(
    path,
    JSON.stringify({ title: info.title, browser: browser.version(), ...trace }, null, 2),
  );
  await info.attach("race evidence", { path, contentType: "application/json" });
  expect(trace.downloads).toEqual([]);
  expect(final.held).toEqual([]);
  expect(final.events).not.toContain("unexpected-save-picker");
  expect(final.events).not.toContain("unexpected-input");
});

async function open(page: Page, kind: "tree" | "single") {
  if (kind === "tree") await page.getByRole("button", { name: "Open Local Folder" }).click();
  else await page.keyboard.press("ControlOrMeta+o");
  await expect(editor(page)).toHaveText("Original A");
  await expect(page.getByRole("banner").getByText(a, { exact: true })).toBeVisible();
}

async function edit(page: Page, value: string) {
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(value);
  await expect(editor(page)).toHaveText(value);
  await expect(page.getByRole("banner")).toContainText(".md*");
}

async function save(page: Page) {
  await page.keyboard.press("ControlOrMeta+s");
}

async function hold(page: Page, key: string) {
  await page.evaluate((name) => window.raceDisk.hold(name), key);
}

async function release(page: Page, key?: string) {
  await page.evaluate((name) => window.raceDisk.release(name), key);
  return observe(page, "released " + (key ?? "all"));
}

async function closing(page: Page) {
  await edit(page, v1);
  await hold(page, "close:a.md");
  await save(page);
  await page.waitForFunction(() => window.raceDisk.inspect().held.includes("close:a.md"));
  const state = await observe(page, "first save pending");
  expect(state.dirty).toBe(true);
  expect(state.writes).toMatchObject([{ entry: "A", bytes: [...Buffer.from(v1)] }]);
  expect(state.commits).toEqual([]);
}

async function rename(page: Page, from: string, to: string) {
  await tree(page, from).click({ button: "right" });
  await page.getByText("Rename", { exact: true }).click();
  const input = page.locator("aside input");
  await input.fill(to);
  // Submit exactly once via blur. Enter followed by a click could submit twice.
  await input.press("Tab");
  return observe(page, "rename submitted");
}

type Observation = Awaited<ReturnType<typeof observe>>;
const io = (operations: Observation["writes"]) =>
  operations.map(({ entry, bytes }) => [entry, Buffer.from(bytes).toString()]);
const committed = (state: Observation) => io(state.commits);
const warned = (state: Observation) =>
  state.messages.some((message) =>
    /fail|error|cannot|unable|busy|pending|progress|wait|cancel|conflict|already|exist|reject|unsaved|verify/i.test(
      message,
    ),
  );

for (const kind of ["tree", "single"] as const) {
  test("R1 reopen the same " + kind + " entry before close resolves", async ({ page }) => {
    await open(page, kind);
    await closing(page);
    if (kind === "tree") await tree(page, a).click();
    else await page.keyboard.press("ControlOrMeta+o");
    await observe(page, "reopen during close");
    const result = await release(page);
    expect(committed(result)).toEqual([["A", v1]]);
    expect(result.files[a].text).toBe(v1);
    expect(result.text).toBe(v1);
    expect(result.dirty).toBe(false);
    expect(result.header).toContain(kind === "tree" ? "/Root/a.md" : "(a.md)");
  });
}

test("R1 a read snapshot taken before save cannot replace the committed bytes", async ({
  page,
}) => {
  await open(page, "single");
  await edit(page, v1);
  await hold(page, "read:a.md");
  await page.keyboard.press("ControlOrMeta+o");
  const pending = await observe(page, "reopen started");
  expect(pending.held.includes("read:a.md") || warned(pending)).toBe(true);
  await save(page);
  await observe(page, "save requested during read");
  const result = await release(page);
  expect(result.text).toBe(v1);
  expect(result.header).toContain("(a.md)");
  if (result.dirty && warned(result)) {
    expect(result.commits).toHaveLength(0);
  } else {
    expect(result.dirty).toBe(false);
    expect(committed(result)).toEqual([["A", v1]]);
    expect(result.files[a].text).toBe(v1);
  }
});

test("C6 an unconfirmed close followed by reopen cannot leave a stale clean editor", async ({
  page,
}) => {
  await open(page, "single");
  await page.evaluate(() => {
    window.raceDisk.fault = "lost-ack";
  });
  await closing(page);
  await page.keyboard.press("ControlOrMeta+o");
  await observe(page, "reopen before lost acknowledgement");
  const result = await release(page);
  expect(committed(result)).toEqual([["A", v1]]);
  expect.soft(result.text).toBe(v1);
  expect(result.files[a]).toEqual({ id: "A", text: v1 });
  // A fresh disk read after the lost acknowledgement can verify the bytes.
  const lost = result.events.findIndex((event) => event.startsWith("unconfirmed:"));
  expect(lost).toBeGreaterThanOrEqual(0);
  const verified = result.events
    .slice(lost + 1)
    .some((event) => event.startsWith("snapshot:") && event.endsWith(":" + v1));
  expect(result.dirty || verified).toBe(true);
});

for (const mode of ["known", "throws", "missing"] as const) {
  test("R2 wrapper identity " + mode + " cannot reverse saves", async ({ page }) => {
    await page.evaluate((identity) => {
      window.raceDisk.identity = identity;
    }, mode);
    await open(page, "single");
    await closing(page);
    await page.keyboard.press("ControlOrMeta+o");
    await observe(page, "second wrapper requested");
    await edit(page, v2);
    await save(page);
    await observe(page, "second save requested");
    const result = await release(page);
    expect(
      result.events.filter((event) => event === "pick:a.md").length >= 2 || warned(result),
    ).toBe(true);
    expect(result.text).toBe(v2);
    expect(result.header).toContain("(a.md)");
    if (result.dirty && warned(result)) {
      expect(committed(result)).toEqual([["A", v1]]);
    } else {
      expect(result.dirty).toBe(false);
      expect.soft(result.files[a].text).toBe(v2);
      expect(io(result.writes)).toEqual([
        ["A", v1],
        ["A", v2],
      ]);
      expect(committed(result)).toEqual([
        ["A", v1],
        ["A", v2],
      ]);
    }
  });
}

test("R3 a copy rename cannot discard a closing standalone alias", async ({ page }) => {
  await open(page, "tree");
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("banner")).toContainText("(a.md)");
  await closing(page);
  await hold(page, "close:" + moved);
  await rename(page, a, moved);
  await release(page, "close:a.md");
  await release(page);
  await expect(page.locator("aside input")).toHaveCount(0);
  const result = await observe(page, "surviving entry");
  const name = result.files[a] ? a : moved;
  if (name === a) expect(warned(result)).toBe(true);
  expect(result.files[b]).toEqual({ id: "B", text: "Original B" });
  expect(result.writes.some((write) => write.entry === "B")).toBe(false);
  expect.soft(result.files[name].text).toBe(v1);
  expect.soft(result.dirty).toBe(false);
  expect.soft(result.header).toContain(name);
  expect.soft(result.text).toBe(v1);
  await edit(page, v2);
  await save(page);
  const saved = await observe(page, "save after rename");
  expect(saved.files[name].text).toBe(v2);
  expect(saved.dirty).toBe(false);
  expect(committed(saved).at(-1)).toEqual([saved.files[name].id, v2]);
});

test("R3 opening an inactive source mid-copy cannot lose its acknowledged save", async ({
  page,
}) => {
  await open(page, "tree");
  await hold(page, "close:" + moved);
  const pending = await rename(page, b, moved);
  expect(pending.held.includes("close:" + moved) || warned(pending)).toBe(true);
  // The tree label is an input while renaming. Use the real single-file shortcut.
  await page.evaluate(() => {
    window.raceDisk.pick = "b.md";
  });
  await page.keyboard.press("ControlOrMeta+o");
  const opened = await observe(page, "picked source while copying");
  const editing = opened.text === "Original B";
  if (editing) {
    await edit(page, v2);
    await save(page);
    await observe(page, "saved while copying");
  }
  await release(page);
  await expect(page.locator("aside input")).toHaveCount(0);
  const result = await observe(page, "after copy");
  expect(result.files[a]).toEqual({ id: "A", text: "Original A" });
  expect(result.writes.some((write) => write.entry === "A")).toBe(false);
  const name = result.files[b] ? b : moved;
  if (editing) {
    expect(result.text).toBe(v2);
    if (result.dirty) expect(warned(result)).toBe(true);
    else {
      expect.soft(result.files[name].text).toBe(v2);
      expect(committed(result)).toContainEqual([result.files[name].id, v2]);
    }
    expect(result.header).toContain(name);
  } else {
    expect(result.files[name].text).toBe("Original B");
    expect((result.text === "Original B" && result.header.includes(name)) || warned(result)).toBe(
      true,
    );
  }
});

for (const name of [a, b]) {
  test("R4 copy rename to " + name + " preserves both files", async ({ page }) => {
    await open(page, "tree");
    await rename(page, a, name);
    await expect(page.locator("aside input")).toHaveCount(0);
    const result = await observe(page, "collision settled");
    expect.soft(result.files).toEqual({
      [a]: { id: "A", text: "Original A" },
      [b]: { id: "B", text: "Original B" },
    });
    expect.soft(result.writes).toEqual([]);
    expect.soft(result.events.some((event) => event.startsWith("remove:"))).toBe(false);
    expect(result.header).toContain("/Root/a.md");
    expect(result.dirty).toBe(false);
    if (name === b) expect(warned(result)).toBe(true);
  });
}

for (const fault of ["reject", "lost-ack"] as const) {
  test("R5 late " + fault + " names the original file without changing B", async ({ page }) => {
    await open(page, "tree");
    await page.evaluate((mode) => {
      window.raceDisk.fault = mode;
    }, fault);
    await closing(page);
    await tree(page, b).click();
    const current = await observe(page, "switch requested");
    if (current.text === "Original B" && fault === "lost-ack") await edit(page, v2);
    const result = await release(page);
    expect(result.files[a].text).toBe(fault === "reject" ? "Original A" : v1);
    expect(result.files[b].text).toBe("Original B");
    expect(io(result.writes)).toEqual([["A", v1]]);
    expect(committed(result)).toEqual(fault === "reject" ? [] : [["A", v1]]);
    expect
      .soft(
        result.messages
          .slice(current.messages.length)
          .some(
            (message) =>
              message.includes(a) &&
              /fail|error|unconfirm|not confirm|verify|unsaved|reject|not saved|cannot|couldn.t|unknown|uncertain|may not|lost/i.test(
                message,
              ),
          ),
        "failure must identify a.md",
      )
      .toBe(true);
    if (current.text === "Original B") expect(result.header).toContain("/Root/b.md");
    if (result.header.includes("/Root/b.md")) {
      const changed = current.text === "Original B" && fault === "lost-ack";
      expect(result.text).toBe(changed ? v2 : "Original B");
      expect(result.dirty).toBe(changed);
    } else {
      expect(result.text).toBe(v1);
      expect(result.dirty).toBe(true);
    }
  });
}

test("R7 deleting a replacement parent preserves the detached editor and draft", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.raceDisk.layout = "nested";
  });
  await open(page, "tree");
  await edit(page, v2);
  const before = await observe(page, "dirty child before external replacement");
  expect(before.files["sub/a.md"].id).toBe("A");
  expect(before.draft).toBe("Preserved draft");
  await page.evaluate(() => window.raceDisk.replaceParent());
  await page.getByTitle("Rescan and Refresh").click();
  await expect(tree(page, "new.md")).toBeVisible();
  const refreshed = await observe(page, "refreshed replacement");
  expect(refreshed.files["sub/a.md"].id).toBe("replacement");
  await tree(page, "sub").click({ button: "right" });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("Delete", { exact: true }).click();
  const result = await observe(page, "replacement deletion settled");
  expect(result.events.includes("remove:sub") || warned(result)).toBe(true);
  expect.soft(result.text).toBe(v2);
  expect.soft(result.header).toContain("/Root/sub/a.md");
  expect.soft(result.dirty).toBe(true);
  expect.soft(result.draft).toBe("Preserved draft");
  expect(result.writes).toEqual([]);
});

for (const layout of ["path-bound", "nested"] as const) {
  test("R6 parent move with " + layout + " child handles @boundary", async ({ page }) => {
    const url = new URL("e2e/save-race-parent.ts", app).href;
    const response = await page.request.get(url);
    test.skip(
      !response.headers()["content-type"]?.includes("javascript"),
      "Vite module required for session-only probe",
    );
    await page.evaluate((mode) => {
      window.raceDisk.layout = mode;
    }, layout);
    const state = await page.evaluate(async (source) => {
      const probe: typeof ParentProbe = await import(source);
      return probe.moveParent();
    }, url);
    traces.get(page)!.steps.push(state);
    const result = await observe(page, "session boundary");
    expect(state.markdown).toBe("Edited child");
    expect(result.events.includes("move-parent:moved") || state.errors.length > 0).toBe(true);
    expect.soft(result.writes.some((write) => write.entry === "unrelated")).toBe(false);
    if (state.isDirty) expect(state.errors.length).toBeGreaterThan(0);
    if (result.files["moved/a.md"]) {
      expect.soft(result.files["sub/a.md"].text).toBe("Do not touch");
      if (!state.isDirty) {
        expect(state.filePath).toBe("/Root/moved/a.md");
        expect.soft(result.files["moved/a.md"]).toEqual({ id: "A", text: "Edited child" });
        expect(committed(result)).toEqual([["A", "Edited child"]]);
      }
    } else expect(state.isDirty).toBe(true);
  });
}
