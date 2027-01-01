import { expect, test, type Page } from "@playwright/test";

const A = "/fixtures/a.md";
const B = "/fixtures/b.md";

async function openFixtures(page: Page) {
  await page.goto("/?e2ePlatform=mac");
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__MD_EDITOR_E2E__)), { timeout: 20_000 })
    .toBe(true);
  await page.evaluate(
    async ({ a, b }) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles({ [a]: "v0\n", [b]: "protected\n" });
      await bridge.openFolder();
    },
    { a: A, b: B },
  );
  await expect(page.locator(".cm-content")).toContainText("v0");
}

test("ordinary queued saves keep each checkpoint and exclude navigation and new locks", async ({
  page,
}) => {
  await openFixtures(page);
  const result = await page.evaluate(
    async ({ a, b }) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.applyExternalEdit("v1\n");
      bridge.enqueueSaveBehavior({ status: "success", delayMs: 175 });
      const first = bridge.save();
      bridge.applyExternalEdit("v2\n");
      bridge.enqueueSaveBehavior({ status: "success" });
      const second = bridge.save();
      await bridge.openFixture(b);
      await bridge.dispatchCommand("file.lockEditing");
      bridge.applyExternalEdit("v3 typed after enqueue\n");
      await Promise.all([first, second]);
      return { ...bridge.getDiagnostics(), persisted: bridge.readPersistedMarkdown(a) };
    },
    { a: A, b: B },
  );
  expect(result.platform.saveLog.map((entry) => entry.markdownLf)).toEqual(["v1\n", "v2\n"]);
  expect(result.platform.maxConcurrentNativeJobs).toBe(1);
  expect(result.persisted).toBe("v2\n");
  expect(result.snapshot).toMatchObject({
    filePath: A,
    markdown: "v3 typed after enqueue\n",
    savedMarkdown: "v2\n",
    isDirty: true,
  });
  await expect(page.getByTestId("title-bar-unlock")).toHaveCount(0);
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("file.lockEditing"));
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
});

test("a cancelled later prompt promotes the earlier checkpoint and keeps newer typing dirty", async ({
  page,
}) => {
  await openFixtures(page);
  const copyPath = "/fixtures/copy.md";
  const result = await page.evaluate(async (destination) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.applyExternalEdit("earlier\n");
    bridge.enqueueSaveBehavior({ status: "success", actualPath: destination, delayMs: 100 });
    const first = bridge.save(true);
    bridge.applyExternalEdit("cancelled checkpoint\n");
    bridge.enqueueSaveBehavior({ status: "cancel" });
    const second = bridge.save(true);
    bridge.applyExternalEdit("typing after the second request\n");
    await Promise.all([first, second]);
    return { ...bridge.getDiagnostics(), persisted: bridge.readPersistedMarkdown(destination) };
  }, copyPath);
  expect(result.platform.saveLog.map((entry) => entry.status)).toEqual(["success", "cancel"]);
  expect(result.persisted).toBe("earlier\n");
  expect(result.snapshot).toMatchObject({
    filePath: copyPath,
    markdown: "typing after the second request\n",
    savedMarkdown: "earlier\n",
    isDirty: true,
  });
});

for (const status of ["cancel", "failure"] as const) {
  test(`an initial ${status} does not change the next queued checkpoint`, async ({ page }) => {
    await openFixtures(page);
    const destination = "/fixtures/accepted.md";
    const result = await page.evaluate(
      async ({ firstOutcome, target }) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        bridge.applyExternalEdit("first request\n");
        bridge.enqueueSaveBehavior({ status: firstOutcome, delayMs: 75 });
        const first = bridge.save(true);
        bridge.applyExternalEdit("second request\n");
        bridge.enqueueSaveBehavior({ status: "success", actualPath: target });
        const second = bridge.save(true);
        bridge.applyExternalEdit("typing after both requests\n");
        await Promise.all([first, second]);
        return { ...bridge.getDiagnostics(), persisted: bridge.readPersistedMarkdown(target) };
      },
      { firstOutcome: status, target: destination },
    );
    expect(result.platform.saveLog.map((entry) => [entry.status, entry.markdownLf])).toEqual([
      [status, "first request\n"],
      ["success", "second request\n"],
    ]);
    expect(result.platform.maxConcurrentNativeJobs).toBe(1);
    expect(result.persisted).toBe("second request\n");
    expect(result.snapshot).toMatchObject({
      filePath: destination,
      markdown: "typing after both requests\n",
      savedMarkdown: "second request\n",
      isDirty: true,
    });
  });
}

for (const scenario of ["cancel", "failure", "external change", "different target"] as const) {
  test(`three queued saves preserve the verified version across ${scenario}`, async ({ page }) => {
    await openFixtures(page);
    const result = await page.evaluate(
      async ({ a, b, middle }) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        bridge.applyExternalEdit("first revision\n");
        bridge.enqueueSaveBehavior({ status: "success", delayMs: 100 });
        const first = bridge.save();
        bridge.applyExternalEdit("middle revision\n");
        if (middle === "different target") {
          bridge.enqueueSaveBehavior({
            status: "success",
            actualPath: "/fixtures/other-target.md",
            delayMs: 120,
          });
        } else {
          bridge.enqueueSaveBehavior({
            status: middle === "cancel" ? "cancel" : "failure",
            delayMs: 120,
          });
        }
        const second = bridge.save(middle === "cancel" || middle === "different target");
        bridge.applyExternalEdit("third revision\n");
        bridge.enqueueSaveBehavior({ status: "success" });
        const third = bridge.save();
        bridge.applyExternalEdit("typing after the queue\n");
        await first;
        const firstPersisted = bridge.readPersistedMarkdown(a);
        if (middle === "external change") {
          bridge.setWorkspaceFiles({ [a]: "external change\n", [b]: "protected\n" });
        }
        await Promise.all([second, third]);
        return {
          ...bridge.getDiagnostics(),
          firstPersisted,
          original: bridge.readPersistedMarkdown(a),
          other: bridge.readPersistedMarkdown("/fixtures/other-target.md"),
        };
      },
      { a: A, b: B, middle: scenario },
    );

    const savedThird = scenario === "cancel" || scenario === "failure";
    const savedPath = scenario === "different target" ? "/fixtures/other-target.md" : A;
    const savedText =
      scenario === "different target"
        ? "middle revision\n"
        : savedThird
          ? "third revision\n"
          : "first revision\n";
    expect(result.platform.saveLog.map(({ markdownLf }) => markdownLf)).toEqual([
      "first revision\n",
      "middle revision\n",
      "third revision\n",
    ]);
    expect(result.platform.maxConcurrentNativeJobs).toBe(1);
    expect(result.firstPersisted).toBe("first revision\n");
    expect(result.original).toBe(
      scenario === "external change"
        ? "external change\n"
        : savedThird
          ? "third revision\n"
          : "first revision\n",
    );
    expect(result.other).toBe(scenario === "different target" ? "middle revision\n" : null);
    expect(result.snapshot).toMatchObject({
      filePath: savedPath,
      savedMarkdown: savedText,
      markdown: "typing after the queue\n",
      isDirty: true,
    });
    expect(result.diskBaseline).toMatchObject({ filePath: savedPath, markdown: savedText });
    await expect
      .poll(() => page.evaluate((path) => window.__MD_EDITOR_E2E__!.readManualSaveHistory(path), A))
      .toEqual(savedThird ? ["first revision\n", "third revision\n"] : ["first revision\n"]);
  });
}

test("a locked final Save As target cannot be overwritten, including after suffix completion", async ({
  page,
}) => {
  await openFixtures(page);
  await page.evaluate(async (path) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    await bridge.openFixture(path);
    await bridge.dispatchCommand("file.lockEditing");
  }, B);
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  await page.evaluate(async (path) => window.__MD_EDITOR_E2E__!.openFixture(path), A);

  for (const path of [B, B.slice(0, -3)]) {
    const result = await page.evaluate(
      async ({ destination, protectedPath }) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        bridge.enqueueSaveBehavior({ status: "success", actualPath: destination });
        await bridge.save(true);
        return {
          snapshot: bridge.getDiagnostics().snapshot,
          persisted: bridge.readPersistedMarkdown(protectedPath),
        };
      },
      { destination: path, protectedPath: B },
    );
    expect(result.persisted).toBe("protected\n");
    expect(result.snapshot.filePath).toBe(A);
    await expect(page.getByRole("alert")).toContainText("已锁定编辑");
  }

  const untitled = await page.evaluate(async (path) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    await bridge.createNewDocument();
    bridge.applyExternalEdit("untitled draft\n");
    bridge.enqueueSaveBehavior({ status: "success", actualPath: path });
    await bridge.save();
    return {
      snapshot: bridge.getDiagnostics().snapshot,
      persisted: bridge.readPersistedMarkdown(path),
    };
  }, B);
  expect(untitled.persisted).toBe("protected\n");
  expect(untitled.snapshot).toMatchObject({
    filePath: null,
    markdown: "untitled draft\n",
    isDirty: true,
  });
  await expect(page.getByRole("alert")).toContainText("已锁定编辑");
});

test("a locked draft can save itself and move the same lock to a new Save As destination", async ({
  page,
}) => {
  await openFixtures(page);
  const result = await page.evaluate(async (path) => {
    const bridge = window.__MD_EDITOR_E2E__!;
    bridge.applyExternalEdit("locked draft\n");
    await bridge.dispatchCommand("file.lockEditing");
    await bridge.save();
    bridge.enqueueSaveBehavior({ status: "success", actualPath: "/fixtures/own-copy" });
    await bridge.save(true);
    return {
      snapshot: bridge.getDiagnostics().snapshot,
      original: bridge.readPersistedMarkdown(path),
      copy: bridge.readPersistedMarkdown("/fixtures/own-copy.md"),
    };
  }, A);
  expect(result.original).toBe("locked draft\n");
  expect(result.copy).toBe("locked draft\n");
  expect(result.snapshot).toMatchObject({ filePath: "/fixtures/own-copy.md", isDirty: false });
  await expect(page.getByTestId("title-bar-unlock")).toBeVisible();
  await page.evaluate(() => window.__MD_EDITOR_E2E__!.dispatchCommand("file.unlockEditing"));
  await expect(page.getByTestId("title-bar-unlock")).toHaveCount(0);
});

test("suffix completion refuses to overwrite an unconfirmed existing unlocked target", async ({
  page,
}) => {
  await openFixtures(page);
  const existing = "/fixtures/existing.md";
  const result = await page.evaluate(
    async ({ a, target, stem }) => {
      const bridge = window.__MD_EDITOR_E2E__!;
      bridge.setWorkspaceFiles({ [a]: "v0\n", [target]: "existing-body\n" });
      await bridge.openFolder();
      bridge.applyExternalEdit("draft-overwrite\n");
      bridge.enqueueSaveBehavior({ status: "success", actualPath: stem });
      await bridge.save(true);
      const afterCollision = {
        snapshot: bridge.getDiagnostics().snapshot,
        persisted: bridge.readPersistedMarkdown(target),
      };
      bridge.enqueueSaveBehavior({ status: "success", actualPath: target });
      await bridge.save(true);
      return {
        afterCollision,
        afterExplicit: {
          snapshot: bridge.getDiagnostics().snapshot,
          persisted: bridge.readPersistedMarkdown(target),
        },
      };
    },
    { a: A, target: existing, stem: existing.slice(0, -3) },
  );
  expect(result.afterCollision.persisted).toBe("existing-body\n");
  expect(result.afterCollision.snapshot).toMatchObject({ filePath: A, isDirty: true });
  expect(result.afterExplicit.persisted).toBe("draft-overwrite\n");
  expect(result.afterExplicit.snapshot).toMatchObject({ filePath: existing, isDirty: false });
});

test("conflict on requested current-path leaves both requested and simulated receipt paths untouched", async ({
  page,
}) => {
  const receipt = "/fixtures/simulated-receipt.md";

  for (const mode of ["changed", "missing"] as const) {
    await openFixtures(page);
    const result = await page.evaluate(
      async ({ a, receiptPath, scenario }) => {
        const bridge = window.__MD_EDITOR_E2E__!;
        bridge.setWorkspaceFiles({ [a]: "v0\n", [receiptPath]: "receipt-original\n" });
        await bridge.openFolder();
        bridge.applyExternalEdit(`draft-${scenario}\n`);
        // 模拟外部进程改写或删除当前请求路径，同时用例注入了不同的模拟回执路径。
        if (scenario === "changed") {
          bridge.setWorkspaceFiles({
            [a]: "externally-changed\n",
            [receiptPath]: "receipt-original\n",
          });
        } else {
          bridge.setWorkspaceFiles({ [receiptPath]: "receipt-original\n" });
        }
        bridge.enqueueSaveBehavior({ status: "success", actualPath: receiptPath });
        await bridge.save();
        return {
          snapshot: bridge.getDiagnostics().snapshot,
          requestedPersisted: bridge.readPersistedMarkdown(a),
          receiptPersisted: bridge.readPersistedMarkdown(receiptPath),
        };
      },
      { a: A, receiptPath: receipt, scenario: mode },
    );
    expect(result.requestedPersisted).toBe(mode === "changed" ? "externally-changed\n" : null);
    expect(result.receiptPersisted).toBe("receipt-original\n");
    expect(result.snapshot).toMatchObject({
      filePath: A,
      markdown: `draft-${mode}\n`,
      isDirty: true,
    });
  }
});
