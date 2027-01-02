import { expect, test, type Page } from "@playwright/test";
import { calculateContentHash } from "@md-editor/file-system";
import type { RecoveryDraft } from "../src/desktop/session-adapter";

const LONG: RecoveryDraft = {
  version: 2,
  documentId: "0167efff-621c-495f-9182-756de59c4cc4",
  revision: 1,
  filePath: "/isolated/long-path/" + "markdown-document-".repeat(12) + ".md",
  baselineVersion: null,
  markdown: "Recoverable text\n\n" + "long-line-".repeat(120) + "\n".repeat(20),
  cursorOffset: 0,
  modifiedAt: 0,
  legacy: true,
};
const EMPTY: RecoveryDraft = {
  version: 2,
  documentId: "a167efff-621c-495f-9182-756de59c4cc4",
  revision: 2,
  filePath: "/isolated/notes.md",
  baselineVersion: null,
  markdown: "",
  cursorOffset: 0,
  modifiedAt: 0,
  legacy: false,
  source: "before-history-restore",
};

async function installRecoveryHost(
  page: Page,
  drafts: Map<string, RecoveryDraft>,
  mode: "light" | "dark" = "light",
  history?: { path: string; markdown: string },
) {
  await page.setViewportSize({ width: 760, height: 520 });
  await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
  const retirements: { documentId: string; revision: number }[] = [];
  const owned = new Map<string, RecoveryDraft>();
  await page.exposeFunction(
    "__INKPOINT_RECOVERY_QA_INVOKE__",
    async (
      command: string,
      args: {
        documentId?: string;
        revision?: number;
        markdown?: string;
        draft?: RecoveryDraft;
        documentPath?: string;
      } = {},
    ) => {
      switch (command) {
        case "editor_window_ready":
          return { label: "main", generation: 1 };
        case "plugin:event|listen":
          return 1;
        case "load_app_settings":
          return { language: "en", theme: { mode }, update: { autoCheck: false } };
        case "list_recovery_drafts":
          return { drafts: [...drafts.values()], preservedUnreadable: 1 };
        case "load_history_index_versioned":
          return history && args.documentPath === history.path
            ? {
                version: "1",
                index: {
                  documentPath: history.path,
                  entries: [
                    {
                      id: "saved-version",
                      timestamp: 1,
                      charCount: history.markdown.length,
                      lineCount: 1,
                      contentSha256: calculateContentHash(history.markdown),
                      trigger: "manual-save",
                    },
                  ],
                },
              }
            : { version: "0", index: null };
        case "load_history_snapshot":
          return history?.markdown ?? null;
        case "attach_save_runtime":
          return { status: "attached", epoch: 1, id: 1, sequenceSeed: 0 };
        case "checkpoint_recovery_draft":
          if (args.draft) owned.set(args.draft.documentId, args.draft);
          return true;
        case "verify_recovery_draft": {
          const draft = owned.get(args.documentId ?? "");
          return draft?.revision === args.revision && draft?.markdown === args.markdown;
        }
        case "retire_recovery_draft": {
          const draft = drafts.get(args.documentId ?? "");
          if (!draft || draft.revision !== args.revision) return false;
          retirements.push({ documentId: draft.documentId, revision: draft.revision });
          return drafts.delete(draft.documentId);
        }
        case "release_recovery_draft": {
          const draft = owned.get(args.documentId ?? "");
          if (draft?.source === "before-history-restore") {
            drafts.set(draft.documentId, draft);
            owned.delete(draft.documentId);
          }
          return null;
        }
        case "external_plugins_safe_start":
          return false;
        default:
          return /^list_|_pins$|load_external_plugins/.test(command) ? [] : null;
      }
    },
  );
  await page.addInitScript(() => {
    const host = window as unknown as {
      isTauri: boolean;
      __TAURI_INTERNALS__: unknown;
      __TAURI_EVENT_PLUGIN_INTERNALS__: unknown;
      __INKPOINT_RECOVERY_QA_INVOKE__: (command: string, args: unknown) => unknown;
    };
    host.isTauri = true;
    host.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { windowLabel: "main", label: "main" },
      },
      transformCallback: () => 1,
      unregisterCallback: () => {},
      convertFileSrc: (path: string) => path,
      invoke: (command: string, args: unknown) =>
        host.__INKPOINT_RECOVERY_QA_INVOKE__(command, args),
    };
    host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.goto("/");
  return { retirements, owned };
}

async function openRecovery(
  page: Page,
  drafts: Map<string, RecoveryDraft>,
  mode: "light" | "dark" = "light",
) {
  const host = await installRecoveryHost(page, drafts, mode);
  const entry = page.getByRole("button", { name: "Recover drafts" });
  await entry.click();
  const dialog = page.getByRole("dialog", { name: "Recover drafts" });
  await expect(dialog).toBeVisible();
  return { entry, dialog, ...host };
}

for (const mode of ["light", "dark"] as const) {
  test(`recovery dialog fits and keeps the draft when discard is cancelled in ${mode}`, async ({
    page,
  }) => {
    const drafts = new Map([
      [LONG.documentId, LONG],
      [EMPTY.documentId, EMPTY],
    ]);
    const { entry, dialog, retirements } = await openRecovery(page, drafts, mode);
    const preview = dialog.locator("pre");
    const panel = dialog.locator(".ink-glass-surface");
    await expect(preview).toContainText("Recoverable text");
    expect(
      await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const scrollable = element.querySelector("pre")!;
        return (
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= innerWidth &&
          rect.bottom <= innerHeight &&
          element.scrollWidth <= element.clientWidth &&
          scrollable.scrollWidth <= scrollable.clientWidth &&
          scrollable.scrollHeight > scrollable.clientHeight
        );
      }),
    ).toBe(true);

    const selector = dialog.getByRole("combobox");
    await selector.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("region", { name: "Draft preview" })).toBeFocused();
    await page.keyboard.press("End");
    await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Tab");
    const discard = dialog.getByRole("button", { name: "Discard draft", exact: true });
    await expect(discard).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Confirm discard" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(entry).toBeFocused();
    expect(retirements).toEqual([]);
    expect(drafts.size).toBe(2);

    await entry.click();
    await expect(discard).toBeVisible();
    await discard.click();
    await dialog.getByRole("button", { name: "Confirm discard" }).click();
    await expect(
      selector.getByRole("option", { name: "Draft before restoring history" }),
    ).toBeAttached();
    await expect(preview).toHaveText("Empty draft");
    expect(retirements).toEqual([{ documentId: LONG.documentId, revision: LONG.revision }]);
  });
}

test("revalidates the selected revision before restoring and checkpoints the recovered copy", async ({
  page,
}) => {
  const drafts = new Map([[EMPTY.documentId, EMPTY]]);
  const { dialog, retirements, owned } = await openRecovery(page, drafts);
  await expect(
    page.getByText("Some recovery files are unreadable and have been preserved on this device."),
  ).toBeVisible();
  await expect(
    dialog.getByRole("option", { name: "Draft before restoring history" }),
  ).toBeAttached();
  await expect(dialog.locator("pre")).toHaveText("Empty draft");
  const newer = { ...EMPTY, revision: EMPTY.revision + 1, markdown: "Recovered revision" };
  drafts.set(EMPTY.documentId, newer);
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(dialog.locator("pre")).toHaveText(newer.markdown);
  expect(retirements).toEqual([]);
  expect(owned.size).toBe(0);

  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText(newer.markdown);
  expect(retirements).toEqual([{ documentId: EMPTY.documentId, revision: newer.revision }]);
  expect([...owned.values()]).toEqual([
    expect.objectContaining({ markdown: newer.markdown, filePath: null, cursorOffset: 0 }),
  ]);
});

test("restoring history offers a direct recovery entry for the previous edits", async ({
  page,
}) => {
  const path = "/fixtures/history.md";
  const disk = "Saved markdown";
  const unsaved = "Uncommitted markdown";
  const drafts = new Map<string, RecoveryDraft>();
  await installRecoveryHost(page, drafts, "light", { path, markdown: disk });
  await expect.poll(() => page.evaluate(() => !!window.__MD_EDITOR_E2E__)).toBe(true);
  await page.evaluate(
    ({ fixturePath, savedText }) => {
      const editor = window.__MD_EDITOR_E2E__!;
      editor.setWorkspaceFiles({ [fixturePath]: savedText });
      // This mocked host covers history and recovery IPC. Seed the document without a native picker.
      editor.replaceDocument(savedText, fixturePath);
    },
    { fixturePath: path, savedText: disk },
  );
  await expect(page.locator(".cm-content")).toHaveText(disk);
  await page.evaluate(async (draftText) => {
    const editor = window.__MD_EDITOR_E2E__!;
    editor.applyExternalEdit(draftText);
    await editor.dispatchCommand("file.history");
  }, unsaved);
  const history = page.getByRole("dialog", { name: "版本历史" });
  await history.getByRole("button", { name: "恢复此版本" }).click();
  await expect(history).toBeHidden();
  await expect(page.locator(".cm-content")).toHaveText(disk);
  const notice = page
    .getByRole("alert")
    .filter({ hasText: "Your previous edits are in Recover drafts." });
  await notice.getByRole("button", { name: "Recover drafts" }).click();
  const dialog = page.getByRole("dialog", { name: "Recover drafts" });
  await expect(
    dialog.getByRole("option", { name: "Draft before restoring history" }),
  ).toBeAttached();
  await expect(dialog.getByRole("region", { name: "Draft preview" })).toHaveText(unsaved);
});
