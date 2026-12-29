// @vitest-environment jsdom
import { act, createElement, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
  WorkspaceTextSearch,
} from "../../src/app/search/workspace-search-types";

const mocks = vi.hoisted(() => {
  let generation = 0;
  return {
    session: 1,
    onScopeChange: null as (() => void) | null,
    service: {
      start: vi.fn<WorkspaceTextSearch["start"]>(() => ({
        generation: ++generation,
        done: new Promise(() => {}),
      })),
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

let result: {
  query: string;
  setQuery: (query: string) => void;
  view: ReturnType<typeof useWorkspaceSearch>;
};
function Probe() {
  const [query, setQuery] = useState("");
  const onClearQuery = useCallback(() => setQuery(""), []);
  const view = useWorkspaceSearch(true, { query, caseSensitive: false, onClearQuery });
  result = { query, setQuery, view };
  return null;
}
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  root = createRoot(document.createElement("div"));
  mocks.session = 1;
  mocks.service.start.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
});

it("starts once for a changed query and never truncates a manually entered long query", async () => {
  await act(async () => root.render(createElement(Probe)));
  expect(mocks.service.start).not.toHaveBeenCalled();
  const query = "x".repeat(129);
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledTimes(1);
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledTimes(1);
  expect(mocks.service.start).toHaveBeenCalledWith(
    { query, caseSensitive: false, isComposing: expect.any(Function) },
    expect.any(Function),
    expect.any(Function),
  );
  // Changed membership starts one new query. Reopening the workspace clears the input.
  await act(async () => mocks.onScopeChange?.());
  expect(mocks.service.start).toHaveBeenCalledTimes(2);
  mocks.session = 2;
  await act(async () => mocks.onScopeChange?.());
  expect(result.query).toBe("");
  expect(mocks.service.start).toHaveBeenCalledTimes(2);
});

it("retains newer incremental progress when the initial scan settles", async () => {
  const progress: WorkspaceSearchProgress = {
    scannedFiles: 1,
    matchedFiles: 0,
    totalMatches: 0,
    returnedMatches: 0,
    truncated: false,
    issuesTruncated: false,
    issueCounts: {
      "too-large": 0,
      missing: 0,
      "outside-workspace": 0,
      unsupported: 0,
      changed: 0,
      "invalid-utf8": 0,
      "read-failed": 0,
    },
  };
  const base = { generation: 100, rootPath: "/synthetic" };
  let deliver: Parameters<WorkspaceTextSearch["start"]>[1];
  let settle!: (result: WorkspaceSearchResult) => void;
  mocks.service.start.mockImplementationOnce((_request, onBatch) => {
    deliver = onBatch;
    return {
      generation: base.generation,
      done: new Promise((resolve) => {
        settle = resolve;
      }),
    };
  });
  await act(async () => root.render(createElement(Probe)));
  await act(async () => result.setQuery("needle"));
  await act(async () => {
    deliver?.({ ...base, revision: 2, replace: true, groups: [], issues: [], progress });
    settle({
      ...base,
      revision: 1,
      status: "complete",
      progress: { ...progress, totalMatches: 2 },
    });
  });
  expect(result.view).toMatchObject({ status: "complete", progress: { totalMatches: 0 } });
});
