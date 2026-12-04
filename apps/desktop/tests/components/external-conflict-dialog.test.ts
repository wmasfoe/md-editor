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
