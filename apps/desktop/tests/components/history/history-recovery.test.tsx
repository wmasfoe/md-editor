// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { t } from "@md-editor/i18n";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: native.invoke }));
vi.mock(import("@md-editor/app-ui"), async (original) => ({
  ...(await original()),
  useEditorUiActions: () => ({ getRendererPorts: () => ({ status: "unavailable" }) }),
}));

import { HistoryDrawer } from "../../../src/components/history/HistoryDrawer";
import { RECOVERY_REFRESH_EVENT } from "../../../src/app/controller/document-recovery";

it("shows the recovery entry for unreadable history and still reads other indexes", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const refresh = vi.fn();
  const close = vi.fn();
  window.addEventListener(RECOVERY_REFRESH_EVENT, refresh);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.invoke.mockImplementation(async (_command: string, args: { documentPath: string }) => {
    if (args.documentPath === "/corrupt.md") throw "history-index-unreadable: native parse detail";
    return { index: null, version: "0" };
  });
  try {
    await act(async () =>
      root.render(<HistoryDrawer open filePath="/corrupt.md" onClose={close} />),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      t("draftRecovery.historyUnreadable"),
    );
    expect(container.textContent).not.toContain("native parse detail");
    expect(refresh).toHaveBeenCalledOnce();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(<HistoryDrawer open filePath="/healthy.md" onClose={close} />),
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(native.invoke.mock.calls).toEqual([
      ["load_history_index_versioned", { documentPath: "/corrupt.md" }],
      ["load_history_index_versioned", { documentPath: "/healthy.md" }],
    ]);
  } finally {
    act(() => root.unmount());
    container.remove();
    window.removeEventListener(RECOVERY_REFRESH_EVENT, refresh);
    vi.unstubAllGlobals();
  }
});
