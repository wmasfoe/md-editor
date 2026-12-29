// @vitest-environment jsdom
import { act, createElement, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  WorkspaceSearchBatch,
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
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.session = 1;
  mocks.service.start.mockClear();
  mocks.service.cancel.mockClear();
  root = createRoot(document.createElement("div"));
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

it("cancels active text search on a blank query and drops its late batch and result", async () => {
  const generation = 20;
  const done = Promise.withResolvers<WorkspaceSearchResult>();
  mocks.service.start.mockReturnValueOnce({ generation, done: done.promise });
  await act(async () => root.render(createElement(Probe)));
  const query = " match with spaces ";
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledWith(
    { query, caseSensitive: false },
    expect.any(Function),
  );
  const onBatch = mocks.service.start.mock.lastCall![1]!;
  const batch: WorkspaceSearchBatch = {
    generation,
    rootPath: "/synthetic",
    groups: [
      {
        id: "a",
        path: "/synthetic/a.md",
        source: { kind: "disk", version: "a", filePath: "/synthetic/a.md" },
        matches: [],
        totalMatches: 1,
      },
    ],
    issues: [],
    progress: {
      scannedFiles: 1,
      matchedFiles: 1,
      totalMatches: 1,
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
    },
  };
  await act(async () => onBatch(batch));
  expect(result.view.groups).toEqual(batch.groups);
  mocks.service.cancel.mockClear();
  await act(async () => result.setQuery(" \t\u3000"));
  expect(mocks.service.cancel).toHaveBeenCalled();
  expect(mocks.service.start).toHaveBeenCalledOnce();
  const idle = { status: "idle", generation: null, groups: [], progress: null };
  expect(result.view).toEqual(idle);

  await act(async () => {
    onBatch(batch);
    done.resolve({
      generation,
      rootPath: batch.rootPath,
      progress: batch.progress,
      status: "complete",
    });
  });
  expect(result.view).toEqual(idle);
});
