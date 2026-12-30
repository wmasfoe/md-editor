// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { RuntimeFileService } from "@md-editor/file-system";
import type * as AppUi from "@md-editor/app-ui";
import type * as I18n from "@md-editor/i18n";
import type { AppSettings } from "../../../src/app/settings/app-settings";

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  rendererPorts: null as CodeMirrorEditorPorts | null,
  checkReadiness: vi.fn(() => null as string | null),
  continueWriting: vi.fn(),
  fixGrammar: vi.fn(),
  consent:
    vi.fn<
      (
        settings: AppSettings,
        profile: unknown,
        canSave: (next: AppSettings) => boolean,
      ) => Promise<AppSettings>
    >(),
  settings: null as unknown as AppSettings,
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
vi.mock("@md-editor/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof I18n>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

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
  ensureStyleCloudConsent: mocks.consent,
  getStyleProfileForRequest: vi.fn(() => undefined),
}));
vi.mock(import("../../../src/app/ai/desktop-ai-bundle"), async (importOriginal) => ({
  ...(await importOriginal()),
  presentAiRequestError: (_error: unknown, { showToast }: { showToast: (msg: string) => void }) =>
    showToast("AI request error"),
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

import {
  createDefaultSettings,
  publishAppSettingsChanged,
} from "../../../src/app/settings/app-settings";
import * as aiRequests from "../../../src/app/ai/desktop-ai-requests";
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

async function startManual(command = "ai.continueWriting") {
  let run!: Promise<void>;
  await act(async () => {
    run = controller!.dispatchCommand(command);
    await vi.dynamicImportSettled();
  });
  return { run };
}

function writeModel(settings: AppSettings, model: string): AppSettings {
  const { ai } = settings;
  return {
    ...settings,
    ai: { ...ai, endpoints: { ...ai.endpoints, openai: { ...ai.endpoints.openai, model } } },
  };
}

function writeConsent(
  settings: AppSettings,
  cloudConsent: AppSettings["ai"]["styleLearning"]["cloudConsent"],
): AppSettings {
  const { ai } = settings;
  return { ...settings, ai: { ...ai, styleLearning: { ...ai.styleLearning, cloudConsent } } };
}

const newGrant = {
  provider: "openai",
  origin: "https://api.openai.com",
  grantedAt: "2026-12-29T07:00:00.000Z",
};

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.checkReadiness.mockReturnValue(null);
  mocks.consent.mockReset().mockImplementation(async (settings) => settings);
  mocks.settings = createDefaultSettings();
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("desktop AI suggestion request freshness", () => {
  it("does not check readiness or seek consent until AI settings exist", async () => {
    const configured = mocks.settings;
    mocks.settings = { ...configured, ai: undefined } as unknown as AppSettings;
    await mount();
    await (
      await startManual()
    ).run;
    expect(mocks.checkReadiness).not.toHaveBeenCalled();
    expect(mocks.consent).not.toHaveBeenCalled();
    expect(mocks.continueWriting).not.toHaveBeenCalled();

    mocks.settings = configured;
    await mount();
    mocks.continueWriting.mockResolvedValueOnce({ continuation: "new configuration" });
    await (
      await startManual()
    ).run;
    expect(mocks.continueWriting).toHaveBeenCalledOnce();
  });

  it("runs a ready grammar command with the current line when the selection is empty", async () => {
    mocks.fixGrammar.mockResolvedValueOnce({ edit: null });
    const command = await startManual("ai.fixGrammar");
    await command.run;
    expect(mocks.checkReadiness).toHaveBeenCalledWith(mocks.settings.ai, "editing");
    expect(mocks.fixGrammar).toHaveBeenCalledOnce();
    expect(mocks.fixGrammar.mock.calls[0]?.[1]).toMatchObject({
      before: "",
      selectedText: "hello world",
      after: "",
      document: { filePath: "/notes/one.md" },
    });
    expect(mocks.continueWriting).not.toHaveBeenCalled();
  });

  it("keeps a running request alive when the next command fails readiness", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    const first = await startManual();
    const signal = mocks.continueWriting.mock.calls[0]?.[2].signal as AbortSignal;
    mocks.checkReadiness.mockReturnValueOnce("Check AI settings");
    const denied = await startManual("ai.fixGrammar");
    await denied.run;
    expect(mocks.showToast).toHaveBeenCalledWith("Check AI settings");
    expect(mocks.fixGrammar).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
    pending.resolve({ continuation: "still active" });
    await first.run;
    expect(showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("still active");
  });

  it("reports a preflight load failure without aborting inference already in progress", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    const first = await startManual();
    vi.spyOn(aiRequests, "loadDesktopAiService").mockRejectedValueOnce(new Error("chunk failed"));
    const failed = await startManual();
    await failed.run;
    await vi.dynamicImportSettled();
    expect(mocks.showToast).toHaveBeenCalledWith("AI request error");
    expect(mocks.continueWriting).toHaveBeenCalledTimes(1);
    expect(mocks.continueWriting.mock.calls[0]?.[2].signal.aborted).toBe(false);
    pending.resolve({ continuation: "still active" });
    await first.run;
    expect(showSuggestion).toHaveBeenCalledTimes(1);
  });

  it("prevents an older preflight from superseding a newer ready command", async () => {
    const service = await aiRequests.loadDesktopAiService();
    const load = deferred<typeof service>();
    vi.spyOn(aiRequests, "loadDesktopAiService").mockReturnValueOnce(load.promise);
    const older = await startManual("ai.fixGrammar");
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    const newer = await startManual();

    load.resolve(service);
    await older.run;
    expect(mocks.checkReadiness).toHaveBeenCalledTimes(1);
    expect(mocks.fixGrammar).not.toHaveBeenCalled();
    expect(mocks.continueWriting.mock.calls[0]?.[2].signal.aborted).toBe(false);
    pending.resolve({ continuation: "new intent" });
    await newer.run;
    expect(showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("new intent");
  });

  it("aborts manual-first inference on configuration changes without the automatic editor", async () => {
    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    const first = await startManual();
    const signal = mocks.continueWriting.mock.calls[0]?.[2].signal as AbortSignal;
    mocks.settings = writeModel(mocks.settings, "another-model");
    await mount();
    expect(signal.aborted).toBe(true);

    mocks.showToast.mockClear();
    pending.resolve({ continuation: "stale configuration" });
    await first.run;
    expect(showSuggestion).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it("admits only the command that saved the matching grant after a synchronous broadcast", async () => {
    const older = deferred<{ continuation: string }>();
    const allowed = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(older.promise).mockReturnValueOnce(allowed.promise);
    const old = await startManual();
    mocks.consent.mockImplementationOnce(async (settings, _profile, canSave) => {
      const granted = writeConsent(settings, newGrant);
      expect(canSave(granted)).toBe(true);
      mocks.settings = granted;
      await publishAppSettingsChanged(granted);
      root.render(createElement(Probe));
      return granted;
    });
    const current = await startManual();
    expect(mocks.continueWriting).toHaveBeenCalledTimes(2);
    expect(mocks.continueWriting.mock.calls[0]?.[2].signal.aborted).toBe(true);
    expect(mocks.continueWriting.mock.calls[1]?.[2].signal.aborted).toBe(false);
    expect(mocks.continueWriting.mock.calls[1]?.[0].styleLearning.cloudConsent).toEqual(newGrant);
    older.resolve({ continuation: "old response" });
    await old.run;
    expect(showSuggestion).not.toHaveBeenCalled();
    allowed.resolve({ continuation: "authorized response" });
    await current.run;
    expect(showSuggestion).toHaveBeenCalledTimes(1);
    expect(showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("authorized response");
  });

  it.each(["revoke", "switch and restore"])(
    "drops a consent preflight and vetoes its settings write after %s",
    async (change) => {
      const initial = writeConsent(mocks.settings, { ...newGrant, origin: "https://old.example" });
      mocks.settings = initial;
      await mount();
      const answer = deferred<void>();
      const permission = vi.fn();
      mocks.consent.mockImplementationOnce(async (settings, _profile, canSave) => {
        await answer.promise;
        permission(canSave(writeConsent(settings, newGrant)));
        return settings;
      });
      const current = await startManual();
      expect(mocks.consent).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (change === "revoke") {
          mocks.settings = writeConsent(initial, null);
          await publishAppSettingsChanged(mocks.settings);
          root.render(createElement(Probe));
        } else {
          await publishAppSettingsChanged(writeModel(initial, "temporary-model"));
          await publishAppSettingsChanged(initial);
        }
        answer.resolve();
        await current.run;
      });
      expect(permission.mock.calls).toEqual([[false]]);
      expect(mocks.continueWriting).not.toHaveBeenCalled();
      expect(showSuggestion).not.toHaveBeenCalled();
    },
  );

  it("discards an authorization broadcast that has no matching command-owned save", async () => {
    const result = deferred<AppSettings>();
    mocks.consent.mockReturnValueOnce(result.promise);
    const current = await startManual();
    const granted = writeConsent(mocks.settings, newGrant);
    await act(async () => {
      await publishAppSettingsChanged(granted);
      result.resolve(granted);
      await current.run;
    });
    expect(mocks.continueWriting).not.toHaveBeenCalled();
  });

  it("ignores a late consent save receipt after that grant has already been revoked", async () => {
    const initial = mocks.settings;
    const granted = writeConsent(initial, newGrant);
    const receipt = deferred<AppSettings>();
    const permission = vi.fn();
    mocks.consent.mockImplementationOnce(async (_settings, _profile, canSave) => {
      permission(canSave(granted));
      await publishAppSettingsChanged(granted);
      return receipt.promise;
    });
    const current = await startManual();
    expect(permission.mock.calls).toEqual([[true]]);
    await act(async () => {
      await publishAppSettingsChanged(initial);
      receipt.resolve(granted);
      await current.run;
    });
    expect(mocks.continueWriting).not.toHaveBeenCalled();
  });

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
