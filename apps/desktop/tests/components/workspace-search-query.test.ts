// @vitest-environment jsdom
import { act, createElement, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  WorkspaceSearchGroup,
  WorkspaceSearchProgress,
  WorkspaceSearchResult,
  WorkspaceSearchScopeChange,
  WorkspaceTextSearch,
} from "../../src/app/search/workspace-search-types";
import { useWorkspaceSearchUiStore } from "../../src/app/stores/workspace-search-ui-store";

type SearchBatchHandler = NonNullable<Parameters<WorkspaceTextSearch["start"]>[1]>;

const mocks = vi.hoisted(() => {
  let generation = 0;
  return {
    session: 1,
    onScopeChange: null as ((change?: WorkspaceSearchScopeChange) => void) | null,
    service: {
      start: vi.fn<WorkspaceTextSearch["start"]>(() => ({
        generation: ++generation,
        done: new Promise<WorkspaceSearchResult>(() => {}),
      })),
      cancel: vi.fn(),
      isCurrent: vi.fn(() => true),
      dispose: vi.fn(),
      subscribeToScopeChange: vi.fn((callback: (change?: WorkspaceSearchScopeChange) => void) => {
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
import {
  FIRST_SAVE_REVERIFY_TIMEOUT_MS,
  useWorkspaceSearch,
} from "../../src/components/WorkspaceSearch/use-workspace-search";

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
  mocks.service.cancel.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
});

function makeProgress(totalMatches: number): WorkspaceSearchProgress {
  return {
    scannedFiles: totalMatches > 0 ? 1 : 0,
    matchedFiles: totalMatches > 0 ? 1 : 0,
    totalMatches,
    returnedMatches: totalMatches,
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
}

function makeGroup(path: string): WorkspaceSearchGroup {
  return {
    id: `file:${path}`,
    path,
    source: { kind: "disk", filePath: path, version: "v" },
    matches: [
      {
        from: 0,
        to: 6,
        line: 1,
        context: { text: "needle", from: 0, leadingClipped: false, trailingClipped: false },
      },
    ],
    totalMatches: 1,
  };
}

async function openCompletedView(
  group: WorkspaceSearchGroup,
  generation: number,
  progress = makeProgress(1),
) {
  let deliver!: SearchBatchHandler;
  let settle!: (value: WorkspaceSearchResult) => void;
  mocks.service.start.mockImplementationOnce((_request, onBatch) => {
    deliver = onBatch!;
    return {
      generation,
      done: new Promise((resolve) => {
        settle = resolve;
      }),
    };
  });
  await act(async () => root.render(createElement(Probe)));
  await act(async () => result.setQuery("needle"));
  await act(async () => {
    deliver({
      generation,
      rootPath: "/synthetic",
      revision: 1,
      replace: true,
      groups: [group],
      issues: [],
      progress,
    });
    settle({
      generation,
      rootPath: "/synthetic",
      revision: 1,
      status: "complete",
      progress,
    });
  });
}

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
  const progress: WorkspaceSearchProgress = makeProgress(0);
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

it("holds the completed view through a first-save recheck and swaps once when it settles", async () => {
  const oldGroup = makeGroup("/synthetic/old.md");
  const newGroups = [makeGroup("/synthetic/a.md"), makeGroup("/synthetic/b.md")];
  await openCompletedView(oldGroup, 200);
  let deliverSecond!: SearchBatchHandler;
  let settleSecond!: (value: WorkspaceSearchResult) => void;
  mocks.service.start.mockImplementationOnce((_request, onBatch) => {
    deliverSecond = onBatch!;
    return {
      generation: 201,
      done: new Promise((resolve) => {
        settleSecond = resolve;
      }),
    };
  });

  await act(async () =>
    mocks.onScopeChange?.({
      kind: "first-save-reverify",
      generation: 200,
      rootPath: "/synthetic",
      session: 1,
    }),
  );
  expect(mocks.service.start).toHaveBeenCalledTimes(2);
  expect(result.view).toMatchObject({
    generation: 200,
    status: "complete",
    reverifying: true,
    groups: [oldGroup],
  });

  await act(async () => {
    deliverSecond({
      generation: 201,
      rootPath: "/synthetic",
      revision: 1,
      replace: true,
      groups: [newGroups[0]!],
      issues: [],
      progress: makeProgress(1),
    });
  });
  expect(result.view).toMatchObject({
    generation: 200,
    status: "complete",
    reverifying: true,
    groups: [oldGroup],
  });

  await act(async () => {
    deliverSecond({
      generation: 201,
      rootPath: "/synthetic",
      revision: 2,
      replace: true,
      groups: newGroups,
      issues: [],
      progress: makeProgress(2),
    });
  });
  expect(result.view).toMatchObject({
    generation: 200,
    status: "complete",
    reverifying: true,
    groups: [oldGroup],
  });

  await act(async () => {
    settleSecond({
      generation: 201,
      rootPath: "/synthetic",
      revision: 2,
      status: "complete",
      progress: makeProgress(2),
    });
  });
  expect(result.view).toMatchObject({
    generation: 201,
    status: "complete",
    reverifying: false,
    groups: newGroups,
  });
});

it("keeps skipped counts and error progress on the inert first-save view", async () => {
  const oldGroup = makeGroup("/synthetic/old.md");
  const base = makeProgress(1);
  const progress = {
    ...base,
    scannedFiles: 3,
    issueCounts: { ...base.issueCounts, "too-large": 1, missing: 1, "read-failed": 1 },
  };
  await openCompletedView(oldGroup, 350, progress);
  mocks.service.start.mockImplementationOnce(() => ({
    generation: 351,
    done: new Promise<WorkspaceSearchResult>(() => {}),
  }));
  await act(async () =>
    mocks.onScopeChange?.({
      kind: "first-save-reverify",
      generation: 350,
      rootPath: "/synthetic",
      session: 1,
    }),
  );
  expect(result.view).toMatchObject({
    generation: 350,
    status: "complete",
    reverifying: true,
    groups: [oldGroup],
    progress: { issueCounts: { "too-large": 1, missing: 1, "read-failed": 1 } },
  });
});

it("releases the retained view on timeout without cancelling the background recheck", async () => {
  vi.useFakeTimers();
  try {
    const oldGroup = makeGroup("/synthetic/old.md");
    const newGroup = makeGroup("/synthetic/new.md");
    await openCompletedView(oldGroup, 300);
    let deliverSecond!: SearchBatchHandler;
    let settleSecond!: (value: WorkspaceSearchResult) => void;
    mocks.service.start.mockImplementationOnce((_request, onBatch) => {
      deliverSecond = onBatch!;
      return {
        generation: 301,
        done: new Promise((resolve) => {
          settleSecond = resolve;
        }),
      };
    });
    await act(async () =>
      mocks.onScopeChange?.({
        kind: "first-save-reverify",
        generation: 300,
        rootPath: "/synthetic",
        session: 1,
      }),
    );
    expect(result.view).toMatchObject({ reverifying: true, groups: [oldGroup] });
    const cancelCount = mocks.service.cancel.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(FIRST_SAVE_REVERIFY_TIMEOUT_MS);
    });
    expect(mocks.service.cancel).toHaveBeenCalledTimes(cancelCount);
    expect(result.view).toMatchObject({
      generation: 301,
      reverifying: false,
      status: "loading",
      groups: [],
    });
    await act(async () => {
      deliverSecond({
        generation: 301,
        rootPath: "/synthetic",
        revision: 1,
        replace: true,
        groups: [newGroup],
        issues: [],
        progress: makeProgress(1),
      });
      settleSecond({
        generation: 301,
        rootPath: "/synthetic",
        revision: 1,
        status: "complete",
        progress: makeProgress(1),
      });
    });
    expect(result.view).toMatchObject({
      generation: 301,
      reverifying: false,
      status: "complete",
      groups: [newGroup],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("after timeout shows only the latest pending result instead of the retained view", async () => {
  vi.useFakeTimers();
  try {
    const oldGroup = makeGroup("/synthetic/old.md");
    const newGroup = makeGroup("/synthetic/new.md");
    await openCompletedView(oldGroup, 360);
    let deliverSecond!: SearchBatchHandler;
    let settleSecond!: (value: WorkspaceSearchResult) => void;
    mocks.service.start.mockImplementationOnce((_request, onBatch) => {
      deliverSecond = onBatch!;
      return {
        generation: 361,
        done: new Promise((resolve) => {
          settleSecond = resolve;
        }),
      };
    });
    await act(async () =>
      mocks.onScopeChange?.({
        kind: "first-save-reverify",
        generation: 360,
        rootPath: "/synthetic",
        session: 1,
      }),
    );
    await act(async () => {
      deliverSecond({
        generation: 361,
        rootPath: "/synthetic",
        revision: 1,
        replace: true,
        groups: [newGroup],
        issues: [],
        progress: makeProgress(1),
      });
    });
    expect(result.view).toMatchObject({ reverifying: true, groups: [oldGroup] });
    await act(async () => {
      vi.advanceTimersByTime(FIRST_SAVE_REVERIFY_TIMEOUT_MS);
    });
    expect(result.view).toMatchObject({
      generation: 361,
      status: "loading",
      reverifying: false,
      groups: [newGroup],
    });
    await act(async () => {
      settleSecond({
        generation: 361,
        rootPath: "/synthetic",
        revision: 1,
        status: "complete",
        progress: makeProgress(1),
      });
    });
    expect(result.view).toMatchObject({
      generation: 361,
      status: "complete",
      reverifying: false,
      groups: [newGroup],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("clears a pending retention timer when a new query replaces the retained view", async () => {
  vi.useFakeTimers();
  try {
    const oldGroup = makeGroup("/synthetic/old.md");
    const freshGroup = makeGroup("/synthetic/fresh.md");
    await openCompletedView(oldGroup, 700);
    mocks.service.start.mockImplementationOnce(() => ({
      generation: 701,
      done: new Promise<WorkspaceSearchResult>(() => {}),
    }));
    await act(async () =>
      mocks.onScopeChange?.({
        kind: "first-save-reverify",
        generation: 700,
        rootPath: "/synthetic",
        session: 1,
      }),
    );
    expect(result.view.reverifying).toBe(true);
    let deliverFresh!: SearchBatchHandler;
    let settleFresh!: (value: WorkspaceSearchResult) => void;
    mocks.service.start.mockImplementationOnce((_request, onBatch) => {
      deliverFresh = onBatch!;
      return {
        generation: 702,
        done: new Promise((resolve) => {
          settleFresh = resolve;
        }),
      };
    });
    await act(async () => result.setQuery("fresh"));
    await act(async () => {
      deliverFresh({
        generation: 702,
        rootPath: "/synthetic",
        revision: 1,
        replace: true,
        groups: [freshGroup],
        issues: [],
        progress: makeProgress(1),
      });
      settleFresh({
        generation: 702,
        rootPath: "/synthetic",
        revision: 1,
        status: "complete",
        progress: makeProgress(1),
      });
    });
    expect(result.view).toMatchObject({
      generation: 702,
      status: "complete",
      reverifying: false,
      groups: [freshGroup],
    });
    await act(async () => {
      vi.advanceTimersByTime(FIRST_SAVE_REVERIFY_TIMEOUT_MS + 100);
    });
    expect(result.view).toMatchObject({
      generation: 702,
      status: "complete",
      reverifying: false,
      groups: [freshGroup],
    });
  } finally {
    vi.useRealTimers();
  }
});

it("releases on new intent and continues the background query without mixing views", async () => {
  const oldGroup = makeGroup("/synthetic/old.md");
  const newGroup = makeGroup("/synthetic/new.md");
  await openCompletedView(oldGroup, 400);
  let deliverSecond!: SearchBatchHandler;
  let settleSecond!: (value: WorkspaceSearchResult) => void;
  mocks.service.start.mockImplementationOnce((_request, onBatch) => {
    deliverSecond = onBatch!;
    return {
      generation: 401,
      done: new Promise((resolve) => {
        settleSecond = resolve;
      }),
    };
  });
  await act(async () =>
    mocks.onScopeChange?.({
      kind: "first-save-reverify",
      generation: 400,
      rootPath: "/synthetic",
      session: 1,
    }),
  );
  expect(result.view.reverifying).toBe(true);
  await act(async () => {
    useWorkspaceSearchUiStore.getState().beginNavigation();
  });
  expect(result.view).toMatchObject({
    generation: 401,
    reverifying: false,
    status: "loading",
    groups: [],
  });
  await act(async () => {
    deliverSecond({
      generation: 401,
      rootPath: "/synthetic",
      revision: 1,
      replace: true,
      groups: [newGroup],
      issues: [],
      progress: makeProgress(1),
    });
    settleSecond({
      generation: 401,
      rootPath: "/synthetic",
      revision: 1,
      status: "complete",
      progress: makeProgress(1),
    });
  });
  expect(result.view).toMatchObject({
    generation: 401,
    reverifying: false,
    status: "complete",
    groups: [newGroup],
  });
  useWorkspaceSearchUiStore.getState().cancelNavigation();
});

it("releases the retained view when the recheck fails", async () => {
  const oldGroup = makeGroup("/synthetic/old.md");
  await openCompletedView(oldGroup, 500);
  let settleSecond!: (value: WorkspaceSearchResult) => void;
  mocks.service.start.mockImplementationOnce(() => ({
    generation: 501,
    done: new Promise((resolve) => {
      settleSecond = resolve;
    }),
  }));
  await act(async () =>
    mocks.onScopeChange?.({
      kind: "first-save-reverify",
      generation: 500,
      rootPath: "/synthetic",
      session: 1,
    }),
  );
  await act(async () => {
    settleSecond({
      generation: 501,
      rootPath: "/synthetic",
      revision: 0,
      status: "failed",
      progress: makeProgress(0),
    });
  });
  expect(result.view).toMatchObject({ reverifying: false, status: "failed", groups: [] });
});

it("releases the retained view and clears it when the query is cleared", async () => {
  const oldGroup = makeGroup("/synthetic/old.md");
  await openCompletedView(oldGroup, 600);
  mocks.service.start.mockImplementationOnce(() => ({
    generation: 601,
    done: new Promise<WorkspaceSearchResult>(() => {}),
  }));
  await act(async () =>
    mocks.onScopeChange?.({
      kind: "first-save-reverify",
      generation: 600,
      rootPath: "/synthetic",
      session: 1,
    }),
  );
  expect(result.view.reverifying).toBe(true);
  await act(async () => result.setQuery(""));
  expect(result.view).toMatchObject({
    generation: null,
    status: "idle",
    reverifying: false,
    groups: [],
  });
});

it("cancels active text search on a blank query and drops its late batch and result", async () => {
  const generation = 20;
  const rootPath = "/synthetic";
  const revision = 1;
  const done = Promise.withResolvers<WorkspaceSearchResult>();
  mocks.service.start.mockReturnValueOnce({ generation, done: done.promise });
  await act(async () => root.render(createElement(Probe)));
  const idle = result.view;
  await act(async () => result.setQuery(" \t\u3000"));
  expect(mocks.service.start).not.toHaveBeenCalled();
  expect(result.view).toEqual(idle);

  const query = " match with spaces ";
  await act(async () => result.setQuery(query));
  expect(mocks.service.start).toHaveBeenCalledWith(
    { query, caseSensitive: false, isComposing: expect.any(Function) },
    expect.any(Function),
    expect.any(Function),
  );
  const onBatch = mocks.service.start.mock.lastCall![1]!;
  const groups = [makeGroup("/synthetic/a.md")];
  const progress = makeProgress(1);
  const batch = { generation, rootPath, revision, groups, issues: [], progress, replace: true };
  await act(async () => onBatch(batch));
  expect(result.view.groups).toEqual(groups);

  mocks.service.cancel.mockClear();
  await act(async () => result.setQuery(" \t\u3000"));
  expect(mocks.service.cancel).toHaveBeenCalledOnce();
  expect(mocks.service.start).toHaveBeenCalledOnce();
  expect(result.view).toEqual(idle);

  await act(async () => {
    onBatch(batch);
    done.resolve({ generation, rootPath, revision, progress, status: "complete" });
  });
  expect(result.view).toEqual(idle);
});
