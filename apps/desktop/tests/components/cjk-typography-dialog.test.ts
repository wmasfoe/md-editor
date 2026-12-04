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
    const text = portal().textContent ?? "";
    expect(text).toContain("2");
    expect(text).toContain("0");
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
