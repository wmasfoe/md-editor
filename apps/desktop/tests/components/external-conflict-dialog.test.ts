// @vitest-environment jsdom
/**
 * @file external-conflict-dialog.test.ts
 * @description 外部变更审阅窗口的**文案契约**：三种原因必须给出三份不同的说明。
 *
 * 尤其 `disk-unknown`（原生守卫拒绝了写入、但磁盘状态读不出来）：不能复用
 * 「被其他程序改动」或「文件已不在原位置」的说法，否则会把「不知道」说成一件具体的假事实。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";
import { ExternalConflictDialog } from "../../src/components/ExternalConflictDialog";
import type { ExternalConflictReview } from "../../src/app/controller/document-disk-sync";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FILE = "/notes/中文 文档.md";
const NAME = "中文 文档.md";

let root: Root;

beforeEach(() => {
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

// HeadlessUI 的 Dialog 走 portal 渲染到 document.body。
async function render(review: ExternalConflictReview | null) {
  await act(async () =>
    root.render(createElement(ExternalConflictDialog, { review, onChoose: vi.fn() })),
  );
}

/** 预览是异步算的（原生 diff 在别处线程，浏览器回退也在 effect 里）：等它落地再断言。 */
async function renderSettled(review: ExternalConflictReview | null) {
  await render(review);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function panel(): HTMLElement {
  const dialog = document.body.querySelector<HTMLElement>("[role=dialog]");
  if (!dialog) throw new Error("dialog panel was not rendered");
  return dialog;
}

describe("ExternalConflictDialog copy", () => {
  it("explains an overlapping conflict with the changed-on-disk wording", async () => {
    await render({
      filePath: FILE,
      reason: "overlapping-edits",
      disk: { markdown: "disk\n", version: "sha256:disk" },
      draftMarkdown: "draft\n",
      documentGeneration: 1,
    });

    expect(panel().textContent).toContain(
      t("externalConflict.description", { name: NAME }).slice(0, 20),
    );
    expect(panel().textContent).not.toContain(
      t("externalConflict.unknownDescription", { name: NAME }).slice(0, 20),
    );
  });

  it("says the file is gone when the review reason is disk-missing", async () => {
    await render({
      filePath: FILE,
      reason: "disk-missing",
      disk: null,
      draftMarkdown: "draft\n",
      documentGeneration: 1,
    });

    expect(panel().textContent).toContain(
      t("externalConflict.missingDescription", { name: NAME }).slice(0, 20),
    );
  });

  it("admits the disk state is unknown and still offers keep-draft and save-as", async () => {
    await render({
      filePath: FILE,
      reason: "disk-unknown",
      disk: null,
      draftMarkdown: "draft\n",
      documentGeneration: 1,
    });

    expect(panel().textContent).toContain(
      t("externalConflict.unknownDescription", { name: NAME }).slice(0, 20),
    );
    const buttons = [...panel().querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      t("externalConflict.loadDisk"),
      t("externalConflict.keepDraft"),
      t("externalConflict.saveAs"),
    ]);
    // 没有磁盘内容就不知道该载入什么：「载入磁盘版本」按钮仍然在，但是被禁用。
    expect(buttons[0]!.hasAttribute("disabled")).toBe(true);
  });
});

describe("ExternalConflictDialog diff preview", () => {
  function previewRows(): HTMLElement[] {
    return [...panel().querySelectorAll<HTMLElement>("[data-diff-kind]")];
  }

  it("renders both sides of the conflict once the async preview settles", async () => {
    await renderSettled({
      filePath: FILE,
      reason: "overlapping-edits",
      disk: { markdown: "disk line\nshared\n", version: "sha256:disk" },
      draftMarkdown: "draft line\nshared\n",
      documentGeneration: 1,
    });

    const kinds = previewRows().map((row) => row.getAttribute("data-diff-kind"));
    expect(kinds).toContain("removed");
    expect(kinds).toContain("added");
    expect(panel().textContent).toContain("disk line");
    expect(panel().textContent).toContain("draft line");
  });

  it("shows a change that sits far past the first 200 diff lines", async () => {
    const lines = Array.from({ length: 260 }, (_, index) => `line-${index}`);
    const draftLines = [...lines];
    lines[240] = "disk-only";
    draftLines[240] = "draft-only";

    await renderSettled({
      filePath: FILE,
      reason: "merge-unavailable",
      disk: { markdown: lines.join("\n"), version: "sha256:disk" },
      draftMarkdown: draftLines.join("\n"),
      documentGeneration: 1,
    });

    // 老行为只截前 200 行 diff：第 241 行的真实改动一个字也看不到。
    expect(panel().textContent).toContain("draft-only");
    expect(panel().textContent).toContain("line-239");
    expect(panel().textContent).not.toContain("line-0");
  });

  it("states the size honestly instead of blocking on an unbounded matrix", async () => {
    const disk = Array.from({ length: 1500 }, (_, index) => `disk-${index}`).join("\n");
    const draft = Array.from({ length: 1500 }, (_, index) => `draft-${index}`).join("\n");

    await renderSettled({
      filePath: FILE,
      reason: "merge-unavailable",
      disk: { markdown: disk, version: "sha256:disk" },
      draftMarkdown: draft,
      documentGeneration: 1,
    });

    expect(panel().textContent).toContain(
      t("externalConflict.previewTooLarge", { diskLines: 1500, draftLines: 1500 }),
    );
    // 三个安全动作不受预览影响。
    const buttons = [...panel().querySelectorAll("button")];
    expect(buttons.map((button) => button.hasAttribute("disabled"))).toEqual([false, false, false]);
  });
});
