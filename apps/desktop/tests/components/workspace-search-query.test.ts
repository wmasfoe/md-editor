// @vitest-environment jsdom
import { act, createElement, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  let generation = 0;
  return {
    session: 1,
    onScopeChange: null as (() => void) | null,
    service: {
      start: vi.fn(() => ({ generation: ++generation, done: new Promise(() => {}) })),
      cancel: vi.fn(),
      isCurrent: vi.fn(() => true),
      dispose: vi.fn(),
      subscribeToScopeChange: vi.fn((callback: () => void) => {
        mocks.onScopeChange = callback;
        return () => {};
      }),
      resolve: vi.fn(),
    },
    folder: {
      rootPath: "/synthetic",
      tree: { kind: "directory", name: "synthetic", path: "/synthetic", children: [] },
    },
  };
});
vi.mock("../../src/app/context/DesktopEditorActionsContext", () => ({
  useDesktopEditorActions: () => ({ workspaceSearch: mocks.service }),
}));
vi.mock("../../src/app/document-store", () => ({
  useDocumentSnapshot: () => ({ documentGeneration: 1, contentRevision: 1 }),
}));
vi.mock("../../src/app/stores/file-tree-store", () => ({
  useFileTreeStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ folder: mocks.folder }),
    {
      getState: () => ({ folder: mocks.folder, workspaceSession: mocks.session }),
    },
  ),
}));
vi.mock("@md-editor/app-ui", () => ({ useEditorUiActions: () => ({ getRendererPorts }) }));
const getRendererPorts = () => ({ status: "unavailable" });
import { useWorkspaceSearch } from "../../src/components/WorkspaceSearch/use-workspace-search";

let result: { query: string; setQuery: (query: string) => void };
function Probe() {
  const [query, setQuery] = useState("");
  const onClearQuery = useCallback(() => setQuery(""), []);
  useWorkspaceSearch(true, { query, caseSensitive: false, onClearQuery });
  result = { query, setQuery };
  return null;
}
const container = document.createElement("div");
const root = createRoot(container);
afterEach(() => {
  act(() => root.unmount());
});

it("starts once for a changed query and never truncates a manually entered long query", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(createElement(Probe)));
  expect(mocks.service.start).not.toHaveBeenCalled();
  const query = "x".repeat(129);
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledTimes(1);
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledTimes(1);
  expect(mocks.service.start).toHaveBeenCalledWith(
    { query, caseSensitive: false },
    expect.any(Function),
  );
  // Ordinary tree changes trigger exactly one fresh query; a new session clears it.
  await act(async () => mocks.onScopeChange?.());
  expect(mocks.service.start).toHaveBeenCalledTimes(2);
  mocks.session = 2;
  await act(async () => mocks.onScopeChange?.());
  expect(result.query).toBe("");
  expect(mocks.service.start).toHaveBeenCalledTimes(2);
});
