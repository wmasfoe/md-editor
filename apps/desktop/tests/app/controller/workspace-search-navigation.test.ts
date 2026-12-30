// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DocumentState } from "@md-editor/core";
import type {
  WorkspaceSearchGroup,
  WorkspaceTextMatch,
} from "../../../src/app/search/workspace-search-types";

const mocks = vi.hoisted(() => ({
  document: null as unknown as DocumentState,
  version: "a-version",
  userNavigationVersion: 1,
  userNavigationPending: false,
  invalidQuery: false,
  rendererReady: true,
  positions: [] as [number, number][],
  release: vi.fn(),
  closeAsset: vi.fn(),
  folder: {
    rootPath: "/notes",
    tree: {
      kind: "directory",
      path: "/notes",
      children: ["a", "b", "c"].map((name) => ({ kind: "markdown", path: `/notes/${name}.md` })),
    },
  },
  service: {
    isCurrent: vi.fn(() => !mocks.invalidQuery),
    resolve: vi.fn(),
    resolveTreeMember: vi.fn(),
    captureOrigin: vi.fn(() => ({})),
    captureOriginFromSource: vi.fn(),
    resolveOrigin: vi.fn(),
    releaseOrigin: vi.fn(),
  },
}));
vi.mock("../../../src/app/runtime/editor-runtime", async () => {
  const { createDocumentState } = await import("@md-editor/core");
  mocks.document = createDocumentState({
    filePath: "/notes/a.md",
    markdown: "origin",
    savedMarkdown: "origin",
  });
  return { runtime: { document: mocks.document } };
});
vi.mock("../../../src/app/controller/document-disk-sync", () => ({
  expectedVersionFor: () => mocks.version,
}));
vi.mock("../../../src/app/stores/file-tree-store", () => ({
  getWorkspaceUserNavigationVersion: () => mocks.userNavigationVersion,
  isWorkspaceUserNavigationCurrent: (session: number, version: number) =>
    session === 1 && version === mocks.userNavigationVersion,
  canCommitWorkspaceSearch: (session: number, version: number) =>
    session === 1 && version === mocks.userNavigationVersion && !mocks.userNavigationPending,
  useFileTreeStore: {
    getState: () => ({ workspaceSession: 1, folder: mocks.folder }),
    subscribe: () => () => {},
  },
}));
vi.mock("../../../src/app/stores/document-ui-store", () => ({
  useDocumentUiStore: { getState: () => ({ closeAssetPreview: mocks.closeAsset }) },
}));
vi.mock("../../../src/app/controller/workspace-search-viewport", () => ({
  captureSearchViewport: () => ({
    anchor: 2,
    head: 1,
    top: 50,
    firstVisible: 0,
    offset: 0,
    width: 500,
    line: 1,
    visibleLine: 1,
    mode: "source",
  }),
  currentSearchEditorView: () => ({
    state: {
      doc: {
        toString: () =>
          mocks.rendererReady ? mocks.document.getSnapshot().markdown : "old renderer",
      },
    },
  }),
  restoreSearchViewport: async (
    _viewport: unknown,
    current: () => boolean,
    ready: (anchor: number, head: number) => boolean,
  ) => {
    if (!current()) return false;
    return ready(2, 1);
  },
}));
import { useWorkspaceSearchNavigation } from "../../../src/app/controller/use-workspace-search-navigation";
import { useWorkspaceSearchUiStore } from "../../../src/app/stores/workspace-search-ui-store";

const match: WorkspaceTextMatch = {
  from: 0,
  to: 3,
  line: 1,
  context: { text: "hit", from: 0, leadingClipped: false, trailingClipped: false },
};
function group(name: string): WorkspaceSearchGroup {
  return {
    id: `file:/notes/${name}.md`,
    path: `/notes/${name}.md`,
    source: { kind: "disk", filePath: `/notes/${name}.md`, version: `${name}-version` },
    matches: [match],
    totalMatches: 1,
  };
}

it("keeps the first origin through A→B→C and returns after the query generation expires", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.invalidQuery = false;
  mocks.rendererReady = true;
  mocks.positions = [];
  const ports = {
    isComposing: () => false,
    flushPendingEdits: () => true,
    getSelectionSnapshot: () => ({
      clientId: "one",
      documentGeneration: mocks.document.getSnapshot().documentGeneration,
      contentRevision: mocks.document.getSnapshot().contentRevision,
    }),
    setSelection: (anchor: number, head: number) => mocks.positions.push([anchor, head]),
    scrollToLine: () => true,
    focus: () => {},
  };
  const replace = (document: { filePath: string; markdown: string; version: string }) => {
    mocks.version = document.version;
    const result = mocks.document.replaceDocument(
      {
        filePath: document.filePath,
        markdown: document.markdown,
        savedMarkdown: document.markdown,
      },
      { kind: "command", commandId: "test" },
    );
    mocks.invalidQuery = true;
    return result;
  };
  mocks.service.resolve.mockImplementation(
    async (_generation: number, target: WorkspaceSearchGroup) => ({
      kind: "disk",
      isCurrent: () => !mocks.invalidQuery,
      document: {
        filePath: target.path,
        markdown: "hit",
        version: target.source.kind === "disk" ? target.source.version : "",
      },
    }),
  );
  const originResult = {
    kind: "disk",
    document: { filePath: "/notes/a.md", markdown: "origin", version: "a-version" },
  };
  mocks.service.resolveOrigin
    .mockReset()
    .mockImplementationOnce(async () => {
      // Simulate an ordinary refresh finishing while the origin read is in flight.
      mocks.folder = { ...mocks.folder };
      return originResult;
    })
    .mockResolvedValue(originResult);
  let allowCommit = true;
  let navigation: ReturnType<typeof useWorkspaceSearchNavigation>;
  function Probe() {
    navigation = useWorkspaceSearchNavigation({
      search: mocks.service as never,
      getRendererPorts: () => ({ status: "available", ports }) as never,
      decideDiscard: async () => ({ kind: "clean", document: mocks.document.getSnapshot() }),
      replaceDocument: replace as never,
      getOpenedSource: () => "/notes/a.md",
      showToast: vi.fn(),
      unavailableMessage: "unavailable",
      commitNavigation: (action) => {
        if (!allowCommit) return false;
        try {
          return action();
        } finally {
          mocks.release();
        }
      },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => {
    expect(await navigation!.navigate(1, group("b"), match)).toBe(true);
  });
  expect(navigation!.origin?.filePath).toBe("/notes/a.md");
  expect(mocks.positions).toEqual([[0, 3]]);
  mocks.invalidQuery = false;
  await act(async () => {
    expect(await navigation!.navigate(2, group("c"), match)).toBe(true);
  });
  expect(navigation!.origin?.filePath).toBe("/notes/a.md");
  allowCommit = false;
  await act(async () => {
    expect(await navigation!.returnToOrigin()).toBe(false);
  });
  expect(mocks.document.getSnapshot().filePath).toBe("/notes/c.md");
  expect(navigation!.origin?.filePath).toBe("/notes/a.md");
  allowCommit = true;
  await act(async () => {
    expect(await navigation!.returnToOrigin()).toBe(true);
  });
  expect(mocks.document.getSnapshot().filePath).toBe("/notes/a.md");
  expect(navigation!.origin).toBeNull();
  expect(mocks.positions.at(-1)).toEqual([2, 1]);
  expect(mocks.service.releaseOrigin).toHaveBeenCalledOnce();
  expect(mocks.service.resolveOrigin).toHaveBeenCalledTimes(3);
  useWorkspaceSearchUiStore.getState().cancelNavigation();
  act(() => root.unmount());
});

it("opens a filename alias of the current document without confirmation or selection changes", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.invalidQuery = false;
  mocks.closeAsset.mockClear();
  mocks.document.replaceDocument(
    { filePath: "/notes/a.md", markdown: "origin", savedMarkdown: "origin" },
    { kind: "command", commandId: "test" },
  );
  const snapshot = mocks.document.getSnapshot();
  mocks.service.resolveTreeMember.mockResolvedValue({
    kind: "live",
    path: snapshot.filePath,
    revision: {
      documentGeneration: snapshot.documentGeneration,
      contentRevision: snapshot.contentRevision,
    },
    isCurrent: () => true,
  });
  const decide = vi.fn();
  const replace = vi.fn();
  const selection = vi.fn();
  const ports = {
    isComposing: () => false,
    flushPendingEdits: () => true,
    setSelection: selection,
  };
  let navigation: ReturnType<typeof useWorkspaceSearchNavigation>;
  function Probe() {
    navigation = useWorkspaceSearchNavigation({
      search: mocks.service as never,
      getRendererPorts: () => ({ status: "available", ports }) as never,
      decideDiscard: decide as never,
      replaceDocument: replace as never,
      getOpenedSource: () => null,
      showToast: vi.fn(),
      unavailableMessage: "unavailable",
      commitNavigation: (action) => {
        try {
          return action();
        } finally {
          mocks.release();
        }
      },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => {
    expect(await navigation!.openFile("/notes/b.md")).toBe(true);
  });
  expect(decide).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(selection).not.toHaveBeenCalled();
  expect(mocks.closeAsset).toHaveBeenCalledOnce();
  expect(navigation!.origin).toBeNull();
  act(() => root.unmount());
});

it("refuses a filename target that changes during confirmation", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.invalidQuery = false;
  mocks.document.replaceDocument(
    { filePath: "/notes/a.md", markdown: "origin", savedMarkdown: "origin" },
    { kind: "command", commandId: "test" },
  );
  mocks.service.resolveTreeMember
    .mockReset()
    .mockResolvedValueOnce({
      kind: "disk",
      document: { filePath: "/notes/b.md", markdown: "old", version: "v1" },
      isCurrent: () => true,
    })
    .mockResolvedValueOnce({
      kind: "disk",
      document: { filePath: "/notes/b.md", markdown: "new", version: "v2" },
      isCurrent: () => true,
    });
  const replace = vi.fn();
  const ports = { isComposing: () => false, flushPendingEdits: () => true };
  let navigation: ReturnType<typeof useWorkspaceSearchNavigation>;
  function Probe() {
    navigation = useWorkspaceSearchNavigation({
      search: mocks.service as never,
      getRendererPorts: () => ({ status: "available", ports }) as never,
      decideDiscard: async () => ({ kind: "clean", document: mocks.document.getSnapshot() }),
      replaceDocument: replace as never,
      getOpenedSource: () => null,
      showToast: vi.fn(),
      unavailableMessage: "unavailable",
      commitNavigation: (action) => {
        try {
          return action();
        } finally {
          mocks.release();
        }
      },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  await act(async () => {
    expect(await navigation!.openFile("/notes/b.md")).toBe(false);
  });
  expect(replace).not.toHaveBeenCalled();
  expect(mocks.document.getSnapshot().filePath).toBe("/notes/a.md");
  expect(navigation!.origin).toBeNull();
  act(() => root.unmount());
});

it("does not land a delayed hit after a later user navigation starts and cancels", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.invalidQuery = false;
  mocks.userNavigationVersion = 1;
  mocks.userNavigationPending = false;
  mocks.document.replaceDocument(
    { filePath: "/notes/a.md", markdown: "origin", savedMarkdown: "origin" },
    { kind: "command", commandId: "test" },
  );
  let finish!: (value: unknown) => void;
  mocks.service.resolve.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const replace = vi.fn();
  const ports = { isComposing: () => false, flushPendingEdits: () => true };
  let navigation: ReturnType<typeof useWorkspaceSearchNavigation>;
  function Probe() {
    navigation = useWorkspaceSearchNavigation({
      search: mocks.service as never,
      getRendererPorts: () => ({ status: "available", ports }) as never,
      decideDiscard: async () => ({ kind: "clean", document: mocks.document.getSnapshot() }),
      replaceDocument: replace as never,
      getOpenedSource: () => null,
      showToast: vi.fn(),
      unavailableMessage: "unavailable",
      commitNavigation: (action) => action(),
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = navigation!.navigate(1, group("b"), match);
  });
  expect(mocks.service.resolve).toHaveBeenCalled();
  mocks.userNavigationVersion++;
  mocks.userNavigationPending = false;
  await act(async () => {
    finish({
      kind: "disk",
      document: { filePath: "/notes/b.md", markdown: "hit", version: "b-version" },
    });
    expect(await pending).toBe(false);
  });
  expect(replace).not.toHaveBeenCalled();
  expect(navigation!.origin).toBeNull();
  expect(mocks.document.getSnapshot().filePath).toBe("/notes/a.md");
  act(() => root.unmount());
});
