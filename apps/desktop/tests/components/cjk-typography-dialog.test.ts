// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CjkTypographyPlan } from "@md-editor/editor";
import { CjkTypographyDialog } from "../../src/components/CjkTypographyDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN: CjkTypographyPlan = {
  documentGeneration: 1,
  contentRevision: 1,
  documentLength: 40,
  documentFingerprint: "deadbeef",
  target: { from: 10, to: 22 },
  original: "中文English混排",
  updated: "中文 English 混排",
  edits: [
    { from: 12, to: 12, source: "", insert: " ", kind: "han-latin-space" },
    { from: 19, to: 19, source: "", insert: " ", kind: "han-latin-space" },
  ],
  spacingCount: 2,
  punctuationCount: 0,
};

/**
 * 120 行都改的计划：每行 −/+ 两行 ⇒ 240 行，必然跨页（单页上限 200 行）。
 *
 * 用于锁住「改动落在第一页之后也要看得见」：旧实现切的是前 200 行，第 120 行的改动会被截掉。
 */
function createLongPlan(): CjkTypographyPlan {
  const lines = Array.from({ length: 120 }, (_, index) => `第${index + 1}行中文English`);
  const original = lines.join("\n");
  const targetFrom = PLAN.target.from;
  const edits: CjkTypographyPlan["edits"][number][] = [];
  const updatedLines: string[] = [];
  let lineStart = 0;
  for (const line of lines) {
    const at = lineStart + line.indexOf("E");
    edits.push({
      from: targetFrom + at,
      to: targetFrom + at,
      source: "",
      insert: " ",
      kind: "han-latin-space",
    });
    updatedLines.push(`${line.slice(0, line.indexOf("E"))} ${line.slice(line.indexOf("E"))}`);
    lineStart += line.length + 1;
  }
  return {
    ...PLAN,
    target: { from: targetFrom, to: targetFrom + original.length },
    original,
    updated: updatedLines.join("\n"),
    edits,
    spacingCount: edits.length,
  };
}

const LONG_PLAN = createLongPlan();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// HeadlessUI 的 Dialog 走 portal 渲染到 document.body，因此断言必须查 body 而不是容器。
async function render(plan: CjkTypographyPlan | null, onConfirm = vi.fn(), onCancel = vi.fn()) {
  await act(async () =>
    root.render(createElement(CjkTypographyDialog, { plan, onCancel, onConfirm })),
  );
  return { onConfirm, onCancel };
}

function portal(): HTMLElement {
  const dialog = document.body.querySelector<HTMLElement>("[data-testid=cjk-typography-dialog]");
  if (!dialog) {
    throw new Error("dialog panel was not rendered");
  }
  return dialog;
}

/** 当前页里指定类型的 diff 行文本（HeadlessUI 走 portal，必须查 body）。 */
function pageTexts(kind: "added" | "removed" | "unchanged"): string[] {
  return [...portal().querySelectorAll(`[data-diff-kind=${kind}]`)].map(
    (element) => element.textContent ?? "",
  );
}

describe("CjkTypographyDialog", () => {
  it("previews the selected diff before anything is applied", async () => {
    await render(PLAN);

    const removed = [...portal().querySelectorAll("[data-diff-kind=removed]")].map(
      (element) => element.textContent,
    );
    const added = [...portal().querySelectorAll("[data-diff-kind=added]")].map(
      (element) => element.textContent,
    );
    expect(removed.join("\n")).toContain("中文English混排");
    expect(added.join("\n")).toContain("中文 English 混排");
  });

  it("summarizes how many spacing and punctuation details will change", async () => {
    await render(PLAN);
    // 精确文案，而不是「文里有个 2」：spacing / punctuation 两个数对调了也必须失败。
    expect(portal().querySelector("[data-testid=cjk-typography-summary]")?.textContent).toBe(
      "将在选区内调整 2 处中英文间距、0 处标点符号。",
    );
  });

  it("counts changed lines from the plan instead of the rendered page", async () => {
    await render(LONG_PLAN);
    expect(portal().querySelector("[data-testid=cjk-typography-changed-lines]")?.textContent).toBe(
      "共 120 行改动",
    );
  });

  it("shows changes past the first page and lets the user page through them", async () => {
    await render(LONG_PLAN);
    // 第 120 行的改动不在第一页里；分页后必须能看到，而不是被「只显示前 N 行」截掉。
    expect(pageTexts("removed").some((text) => text.includes("第120行中文English"))).toBe(false);
    expect(portal().querySelector("[data-testid=cjk-typography-page-label]")?.textContent).toBe(
      "第 1 / 2 页",
    );

    act(() =>
      portal().querySelector<HTMLButtonElement>("[data-testid=cjk-typography-next-page]")!.click(),
    );
    expect(pageTexts("removed").some((text) => text.includes("第120行中文English"))).toBe(true);
    expect(pageTexts("added").some((text) => text.includes("第120行中文 English"))).toBe(true);
    expect(portal().querySelector("[data-testid=cjk-typography-page-label]")?.textContent).toBe(
      "第 2 / 2 页",
    );
  });

  it("disables applying when the plan cannot be previewed truthfully", async () => {
    const { onConfirm } = await render({
      ...PLAN,
      edits: [{ from: 12, to: 13, source: "x", insert: " ", kind: "han-latin-space" }],
    });

    expect(
      portal().querySelector("[data-testid=cjk-typography-preview-unavailable]"),
    ).not.toBeNull();
    const applyButton = portal().querySelector<HTMLButtonElement>(
      "[data-testid=cjk-typography-apply]",
    )!;
    expect(applyButton.disabled).toBe(true);
    act(() => applyButton.click());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("applies only after the user confirms", async () => {
    const { onConfirm } = await render(PLAN);
    expect(onConfirm).not.toHaveBeenCalled();

    const applyButton = portal().querySelector("[data-testid=cjk-typography-apply]")!;
    act(() => (applyButton as HTMLButtonElement).click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("cancels without applying", async () => {
    const { onConfirm, onCancel } = await render(PLAN);
    const cancelButton = [...portal().querySelectorAll("button")].find((button) =>
      button.textContent?.includes("取消"),
    )!;
    act(() => cancelButton.click());

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("renders nothing to confirm when there is no plan", async () => {
    await render(null);
    expect(document.body.querySelector("[data-testid=cjk-typography-dialog]")).toBeNull();
  });
});
