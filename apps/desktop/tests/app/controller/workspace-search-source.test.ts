// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: 1,
  snapshot: { filePath: "/notes/canonical.md", documentGeneration: 7 },
  service: { dispose: vi.fn() },
}));
vi.mock("../../../src/app/search/desktop-workspace-search", () => ({
  createDesktopWorkspaceSearch: () => mocks.service,
}));
vi.mock("../../../src/app/runtime/editor-runtime", () => ({
  runtime: { document: { getSnapshot: () => mocks.snapshot } },
}));
vi.mock("../../../src/app/stores/file-tree-store", () => ({
  useFileTreeStore: { getState: () => ({ workspaceSession: mocks.session }) },
}));
import { useWorkspaceSearchWindow } from "../../../src/app/controller/use-workspace-search-window";

it("retains only a source bound to the same session and loaded document identity", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let actions: ReturnType<typeof useWorkspaceSearchWindow>;
  function Probe() {
    actions = useWorkspaceSearchWindow();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  actions!.recordOpenedSource("/notes/alias.md", "/notes/canonical.md", 7);
  expect(actions!.getOpenedSource()).toBe("/notes/alias.md");
  mocks.session++;
  expect(actions!.getOpenedSource()).toBeNull();
  mocks.session--;
  mocks.snapshot = { ...mocks.snapshot, documentGeneration: 8 };
  expect(actions!.getOpenedSource()).toBeNull();
  act(() => root.unmount());
});
