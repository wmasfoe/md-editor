// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as AppUi from "@md-editor/app-ui";

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  rendererPorts: null as CodeMirrorEditorPorts | null,
  checkReadiness: vi.fn(() => null as string | null),
  continueWriting: vi.fn(),
  fixGrammar: vi.fn(),
  settings: null as unknown as Record<string, unknown>,
}));

vi.mock("../../../src/app/controller/export-controller", () => ({
  copyDocumentAsHtml: vi.fn(async () => true),
  checkDocumentLinksAndLint: vi.fn(),
  exportDocumentAsHtml: vi.fn(),
  exportDocumentAsPdf: vi.fn(),
  resolveExportStyling: vi.fn(() => ({})),
}));
vi.mock("../../../src/app/controller/session-controller", () => ({
  sessionStore: { clearActiveSession: vi.fn() },
  checkPendingDraft: async () => null,
  recordDocumentHistory: vi.fn(),
}));
vi.mock("../../../src/app/controller/recent-files-store", () => ({
  recentFilesStore: { add: async () => undefined, list: () => [], remove: async () => undefined },
}));
vi.mock("../../../src/app/events/command-bindings", () => ({
  bindDesktopMenuCommands: vi.fn(),
  bindRuntimeKeyboardShortcuts: vi.fn(),
}));
vi.mock("../../../src/app/events/recent-file-events", () => ({
  bindRecentFileMenuEvents: vi.fn(),
}));
vi.mock("../../../src/app/events/window-guards", () => ({
  bindBrowserDirtyDocumentGuard: vi.fn(),
  bindTauriCloseGuard: vi.fn(),
}));
vi.mock("../../../src/desktop/folder-watcher-events", () => ({
  listenToFolderChanged: vi.fn(),
  listenToFolderMissing: vi.fn(),
  watchFolder: vi.fn(),
  unwatchFolder: vi.fn(),
  setWorkspaceStyleScope: vi.fn(),
}));
vi.mock("../../../src/desktop/file-open-events", () => ({
  listenToDesktopFileOpens: () => () => undefined,
}));
vi.mock("../../../src/app/updates/update-bridge", () => ({ listenUpdateCommands: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false, invoke: vi.fn() }));
vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const stableGetRendererPorts = () =>
  mocks.rendererPorts
    ? ({ status: "available", ports: mocks.rendererPorts } as const)
    : ({ status: "unavailable" } as const);
const stableJumpToMarkdownFragment = () => undefined;
vi.mock("@md-editor/app-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof AppUi>();
  return {
    ...actual,
    useEditorUiActions: () => ({
      getRendererPorts: stableGetRendererPorts,
      jumpToMarkdownFragment: stableJumpToMarkdownFragment,
    }),
  };
});
vi.mock("../../../src/app/ai/desktop-ai-service", () => ({
  desktopAiService: {
    checkReadiness: mocks.checkReadiness,
    continueWriting: mocks.continueWriting,
    fixGrammar: mocks.fixGrammar,
    documentContext: { getOrExtract: vi.fn(() => ({})) },
    abort: vi.fn(),
  },
}));
vi.mock("../../../src/app/ai/style-learning/style-profile-request", () => ({
  ensureStyleCloudConsent: vi.fn(async (settings: unknown) => settings),
  getStyleProfileForRequest: vi.fn(() => undefined),
}));
vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings: mocks.settings,
    hasLoadedSettings: true,
    updateStatus: { state: "idle" },
    isSettingsOpen: false,
    openSettings: vi.fn(),
    closeSettings: vi.fn(),
    checkForUpdate: vi.fn(),
    relaunchUpdate: vi.fn(),
    downloadUpdate: vi.fn(),
    applyDownloadedUpdate: vi.fn(),
    updateNotice: null,
    dismissUpdateNotice: vi.fn(),
    updateSettings: vi.fn(),
    language: "zh",
  }),
}));

import { createDefaultSettings } from "../../../src/app/settings/app-settings";
import { useDesktopEditorController } from "../../../src/app/controller/useDesktopEditorController";
import { documentEditLock, runtime } from "../../../src/app/runtime/editor-runtime";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let root: Root;
let mounted = false;
let controller: ReturnType<typeof useDesktopEditorController> | null = null;
let showSuggestion: ReturnType<typeof vi.fn>;
let selection: {
  clientId: string;
  documentGeneration: number;
  contentRevision: number;
  from: number;
  to: number;
  text: string;
  head: number;
  anchor: number;
};

const fileService = {
  enqueueSaveJob: async () => ({ kind: "saved", filePath: null }),
  openDocumentAtPath: async (filePath: string) => ({ filePath, markdown: "" }),
  refreshFolder: async (rootPath: string) => ({
    rootPath,
    rootName: "notes",
    tree: { name: "notes", path: rootPath, kind: "directory" as const, children: [] },
  }),
} as unknown as RuntimeFileService;

function Probe(): null {
  controller = useDesktopEditorController({ fileService, showToast: mocks.showToast });
  return null;
}

async function mount(): Promise<void> {
  await act(async () => root.render(createElement(Probe)));
  mounted = true;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.checkReadiness.mockReturnValue(null);
  mocks.settings = createDefaultSettings() as unknown as Record<string, unknown>;
  runtime.document.replaceDocument(
    {
      markdown: "hello world",
      savedMarkdown: "hello world",
      filePath: "/notes/one.md",
      mode: "wysiwyg",
    },
    { kind: "command", commandId: "test.setup" },
  );
  const snapshot = runtime.document.getSnapshot();
  selection = {
    clientId: "editor-1",
    documentGeneration: snapshot.documentGeneration,
    contentRevision: snapshot.contentRevision,
    from: 0,
    to: 0,
    text: "",
    head: 0,
    anchor: 0,
  };
  showSuggestion = vi.fn();
  mocks.rendererPorts = {
    getSelectionSnapshot: () => ({ ...selection, from: 5, to: 5, head: 5, anchor: 5 }),
    showSuggestion,
    getSuggestion: () => null,
    dismissSuggestion: vi.fn(),
    flushPendingEdits: vi.fn(),
    getViewModeState: () => ({ focus: false, typewriter: false }),
  } as unknown as CodeMirrorEditorPorts;
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  root = createRoot(document.createElement("div"));
  await mount();
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("desktop AI suggestion request freshness", () => {
  it("discards a response when the same draft was locked and then unlocked during inference", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    let run!: Promise<void>;
    await act(async () => {
      run = controller!.dispatchCommand("ai.continueWriting");
      await flushMicrotasks();
    });
    expect(mocks.continueWriting).toHaveBeenCalledTimes(1);
    const snapshot = runtime.document.getSnapshot();
    expect(documentEditLock.setLocked(snapshot, true)).toBe(true);
    expect(documentEditLock.setLocked(snapshot, false)).toBe(true);
    await act(async () => {
      pending.resolve({ continuation: "stale across lock" });
      await run;
    });
    expect(showSuggestion).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot()).toBe(snapshot);
  });

  it("ignores an out-of-order response from a superseded manual request", async () => {
    const first = deferred<{ continuation: string }>();
    const second = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    await act(async () => {
      firstRun = controller!.dispatchCommand("ai.continueWriting");
      await flushMicrotasks();
    });
    expect(mocks.continueWriting).toHaveBeenCalledTimes(1);

    await act(async () => {
      secondRun = controller!.dispatchCommand("ai.continueWriting");
      await flushMicrotasks();
    });
    const firstSignal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(true);

    await act(async () => {
      second.resolve({ continuation: "second response" });
      await secondRun;
    });
    expect(showSuggestion).toHaveBeenCalledTimes(1);
    expect(showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("second response");

    await act(async () => {
      first.resolve({ continuation: "first response" });
      await firstRun;
    });
    expect(showSuggestion).toHaveBeenCalledTimes(1);
  });

  it("discards a response after the document was replaced", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);

    let run!: Promise<void>;
    await act(async () => {
      run = controller!.dispatchCommand("ai.continueWriting");
      await flushMicrotasks();
    });
    expect(mocks.continueWriting).toHaveBeenCalledTimes(1);

    await act(async () => {
      runtime.document.replaceDocument(
        {
          markdown: "another document",
          savedMarkdown: "another document",
          filePath: "/notes/two.md",
          mode: "wysiwyg",
        },
        { kind: "command", commandId: "test.switchDocument" },
      );
    });

    await act(async () => {
      pending.resolve({ continuation: "stale response" });
      await run;
    });
    expect(showSuggestion).not.toHaveBeenCalled();
  });

  it("aborts and discards the active request when the host unmounts", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);

    let run!: Promise<void>;
    await act(async () => {
      run = controller!.dispatchCommand("ai.continueWriting");
      await flushMicrotasks();
    });
    const signal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    await act(async () => root.unmount());
    mounted = false;
    expect(signal.aborted).toBe(true);

    pending.resolve({ continuation: "too late" });
    await run;
    expect(showSuggestion).not.toHaveBeenCalled();
  });
});
