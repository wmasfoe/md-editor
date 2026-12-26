// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WebRecoveryCopies } from "../../src/components/WebRecoveryCopies";
import { exportMarkdown } from "../../src/lib/export-helper";

vi.mock("@md-editor/i18n", () => ({ getCurrentLocale: () => "en" }));
vi.mock("../../src/lib/export-helper", () => ({ exportMarkdown: vi.fn() }));

it("keeps namesake exports in creation order and distinguishes the original roots", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    const copies = [
      {
        sequence: 2,
        origin: "/Other/a.md",
        name: "a.md",
        markdown: "second 草稿 二",
        conflict: true,
      },
      {
        sequence: 1,
        origin: "/Root/a.md",
        name: "a.md",
        markdown: "first 草稿 一",
        conflict: true,
      },
    ];
    await act(async () => root.render(<WebRecoveryCopies copies={copies} />));
    expect(exportMarkdown).not.toHaveBeenCalled();
    host.querySelector("summary")!.click();
    const groups = Array.from(host.querySelectorAll('[role="group"]'));
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Root/a.md #1",
      "Other/a.md #2",
    ]);
    for (const group of groups) group.querySelector("button")!.click();
    expect(vi.mocked(exportMarkdown).mock.calls).toEqual([
      ["first 草稿 一", "a.md-recovery-1.md"],
      ["second 草稿 二", "a.md-recovery-2.md"],
    ]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
