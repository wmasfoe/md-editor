// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { create } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_SETTINGS } from "@md-editor/ai";
import { STYLE_DOCUMENT_VERSION } from "@md-editor/ai/style-contract";
import type * as StyleLearningHook from "../../../src/app/ai/style-learning/use-style-learning";
import {
  STYLE_EXCLUSIONS_CHANGED_EVENT,
  STYLE_OPEN_SOURCE_EVENT,
  STYLE_PROFILE_CHANGED_EVENT,
} from "../../../src/app/ai/style-learning/style-learning-events";

type DocumentEvent =
  | { transition: { kind: "content" } }
  | { transition: { kind: "save-settled"; filePath: string }; snapshot: { savedMarkdown: string } };

const mocks = vi.hoisted(() => ({
  folder: new Set<(owner: string) => void>(),
  document: new Set<(event: DocumentEvent) => void>(),
  native: new Map<string, (event: { payload: unknown }) => void>(),
  registration: vi.fn<(event: string) => Promise<() => void>>(),
  removeNative: vi.fn(),
  createRuntime: vi.fn(),
}));

let settings = DEFAULT_AI_SETTINGS;
const useTree = create<{ folder: { rootPath: string }; workspaceSession: number }>(() => ({
  folder: { rootPath: "/notes" },
  workspaceSession: 1,
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    mocks.native.set(name, handler);
    return mocks.registration(name);
  },
}));
vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({ settings: { ai: settings } }),
}));
vi.mock("../../../src/app/stores/file-tree-store", () => ({
  useFileTreeStore: useTree,
  getFileTreeWorkspace: () => ({
    rootPath: useTree.getState().folder.rootPath,
    workspaceSession: useTree.getState().workspaceSession,
  }),
  isCurrentFileTreeWorkspace: (scope: { rootPath: string; workspaceSession: number }) =>
    scope.rootPath === useTree.getState().folder.rootPath &&
    scope.workspaceSession === useTree.getState().workspaceSession,
}));
vi.mock("../../../src/app/stores/folder-watch-lifecycle", () => ({
  folderWatchLifecycle: { owns: (owner: string) => owner === "current" },
}));
vi.mock("../../../src/desktop/folder-watcher-events", () => ({
  listenToFolderChanged: (handler: (owner: string) => void) => {
    mocks.folder.add(handler);
    return () => mocks.folder.delete(handler);
  },
}));
vi.mock("../../../src/app/runtime/editor-runtime", () => ({
  runtime: {
    document: {
      subscribeTransitions: (handler: (event: DocumentEvent) => void) => {
        mocks.document.add(handler);
        return () => mocks.document.delete(handler);
      },
    },
  },
}));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

let root: Root;
let sequence: string[];
let attempt: number;
let load: ReturnType<typeof deferred>;
let useStyleLearning: typeof StyleLearningHook.useStyleLearning;

const controller = {
  noteUserInput: vi.fn((at: number) => sequence.push(`content:${at}`)),
  noteWorkspaceChanged: vi.fn(() => sequence.push("change")),
  flushEditFeedback: vi.fn(),
  clearPendingEditFeedback: vi.fn(),
  updatePrerequisites: vi.fn(),
  dispose: vi.fn(),
};
const actions = {
  openDocumentFromTree: vi.fn(async (path: string) => {
    sequence.push(path);
  }),
};

function Probe() {
  useStyleLearning(actions);
  return null;
}

function render() {
  act(() => root.render(createElement(Probe)));
}

function documentEvent(event: DocumentEvent) {
  for (const handler of mocks.document) handler(event);
}

function source(path: string) {
  mocks.native.get(STYLE_OPEN_SOURCE_EVENT)?.({ payload: path });
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetModules();
  vi.clearAllMocks();
  mocks.native.clear();
  mocks.registration.mockImplementation(async (name) => () => mocks.removeNative(name));
  settings = {
    ...DEFAULT_AI_SETTINGS,
    styleLearning: { ...DEFAULT_AI_SETTINGS.styleLearning, enabled: true },
  };
  useTree.setState({ folder: { rootPath: "/notes" }, workspaceSession: 1 });
  sequence = [];
  attempt = 0;
  load = deferred();
  mocks.createRuntime.mockReturnValue(controller);
  vi.doMock("../../../src/app/ai/style-learning/style-learning-runtime", async () => {
    attempt += 1;
    await load.promise;
    return { createStyleLearningRuntime: mocks.createRuntime };
  });
  ({ useStyleLearning } = await import("../../../src/app/ai/style-learning/use-style-learning"));
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

describe("useStyleLearning cold startup", () => {
  it("subscribes before loading and replays only the ordered, necessary event data once", async () => {
    vi.spyOn(Date, "now").mockReturnValue(123);
    render();
    expect(mocks.document.size).toBe(1);
    expect(mocks.folder.size).toBe(1);
    expect(mocks.native.has(STYLE_OPEN_SOURCE_EVENT)).toBe(true);
    await vi.waitFor(() => expect(attempt).toBe(1));

    const readSavedMarkdown = vi.fn(() => "saved text");
    documentEvent({ transition: { kind: "content" } });
    source("/notes/first.md");
    documentEvent({
      transition: { kind: "save-settled", filePath: "/notes/saved.md" },
      snapshot: {
        get savedMarkdown() {
          return readSavedMarkdown();
        },
      },
    });
    source("/notes/second.md");
    for (const handler of mocks.folder) handler("obsolete");
    for (const handler of mocks.folder) handler("current");
    expect(sequence).toEqual([]);
    expect(readSavedMarkdown).not.toHaveBeenCalled();

    await act(async () => load.resolve());
    await vi.waitFor(() =>
      expect(sequence).toEqual([
        "content:123",
        "/notes/first.md",
        "change",
        "/notes/second.md",
        "change",
      ]),
    );
    expect(readSavedMarkdown).not.toHaveBeenCalled();
    expect(controller.flushEditFeedback).not.toHaveBeenCalled();
    render();
    source("/notes/live.md");
    documentEvent({
      transition: { kind: "save-settled", filePath: "/notes/live.md" },
      snapshot: { savedMarkdown: "live save" },
    });
    expect(sequence.slice(5)).toEqual(["/notes/live.md", "change"]);
    expect(controller.flushEditFeedback).toHaveBeenCalledWith("/notes/live.md", "live save");
    expect(controller.flushEditFeedback).toHaveBeenCalledTimes(1);
    expect(mocks.createRuntime).toHaveBeenCalledTimes(1);
  });

  it.each(["disable", "switch root", "reopen same root", "auto-relink", "cloud consent"])(
    "drops queued work after %s",
    async (change) => {
      render();
      documentEvent({ transition: { kind: "content" } });
      source("/notes/obsolete.md");
      if (change === "disable") {
        settings = { ...settings, styleLearning: { ...settings.styleLearning, enabled: false } };
        render();
        source("/notes/disabled.md");
        settings = { ...settings, styleLearning: { ...settings.styleLearning, enabled: true } };
        render();
      } else if (change === "switch root" || change === "reopen same root") {
        act(() =>
          useTree.setState({
            folder: { rootPath: change === "switch root" ? "/other" : "/notes" },
            workspaceSession: 2,
          }),
        );
      } else {
        settings = {
          ...settings,
          styleLearning: {
            ...settings.styleLearning,
            ...(change === "auto-relink"
              ? { autoRelink: true }
              : {
                  cloudConsent: {
                    provider: "openai",
                    origin: "https://example.test",
                    grantedAt: "2026-01-01",
                  },
                }),
          },
        };
        render();
      }
      source("/notes/current.md");
      await act(async () => load.resolve());
      await vi.waitFor(() => expect(sequence).toEqual(["/notes/current.md"]));
      expect(mocks.createRuntime).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      name: STYLE_EXCLUSIONS_CHANGED_EVENT,
      payload: { version: STYLE_DOCUMENT_VERSION, workspaces: { "/notes": ["private"] } },
      expected: ["change"],
    },
    { name: STYLE_PROFILE_CHANGED_EVENT, payload: null, expected: [] },
  ])("invalidates pending work after a $name broadcast", async ({ name, payload, expected }) => {
    render();
    source("/notes/private/old.md");
    mocks.native.get(name)?.({ payload });
    source("/notes/current.md");
    await act(async () => load.resolve());
    await vi.waitFor(() => expect(sequence).toEqual([...expected, "/notes/current.md"]));
  });

  it("contains an import rejection and starts cleanly when enabled again", async () => {
    render();
    await vi.waitFor(() => expect(attempt).toBe(1));
    source("/notes/failed.md");
    const debug = vi.spyOn(console, "debug");
    try {
      await act(async () => load.reject(new Error("Could not process /notes/private.md")));
      expect(debug.mock.calls).toEqual([["[Style Learning] runtime startup failed"]]);
    } finally {
      debug.mockRestore();
    }
    source("/notes/after-rejection.md");
    documentEvent({ transition: { kind: "content" } });
    expect(sequence).toEqual([]);
    expect(mocks.createRuntime).not.toHaveBeenCalled();
    expect(attempt).toBe(1);

    settings = { ...settings, styleLearning: { ...settings.styleLearning, enabled: false } };
    render();
    load = deferred();
    // Vitest caches mock factories, unlike a fresh attempt after an application restart.
    vi.doUnmock("../../../src/app/ai/style-learning/style-learning-runtime");
    vi.doMock("../../../src/app/ai/style-learning/style-learning-runtime", async () => {
      await load.promise;
      return { createStyleLearningRuntime: mocks.createRuntime };
    });
    settings = { ...settings, styleLearning: { ...settings.styleLearning, enabled: true } };
    render();
    source("/notes/retry.md");
    await act(async () => load.resolve());
    await vi.waitFor(() => expect(sequence).toEqual(["/notes/retry.md"]));
    expect(mocks.createRuntime).toHaveBeenCalledTimes(1);
  });

  it("does not replay after unmount and releases a late native registration", async () => {
    const late = deferred();
    const remove = vi.fn();
    mocks.registration.mockImplementationOnce(() => late.promise.then(() => remove));
    render();
    documentEvent({ transition: { kind: "content" } });
    source("/notes/obsolete.md");
    act(() => root.render(null));
    expect(mocks.document.size).toBe(0);
    expect(mocks.folder.size).toBe(0);
    source("/notes/late.md");
    await act(async () => {
      load.resolve();
      late.resolve();
    });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(mocks.createRuntime).not.toHaveBeenCalled();
    expect(sequence).toEqual([]);
  });
});
