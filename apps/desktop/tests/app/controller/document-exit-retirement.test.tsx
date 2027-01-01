// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeFileService } from "@md-editor/file-system";
import { t } from "@md-editor/i18n";
import type * as SessionAdapter from "../../../src/desktop/session-adapter";
import { createDefaultSettings } from "../../../src/app/settings/app-settings";

const mocks = vi.hoisted(() => ({
  checkpoint: vi.fn(),
  retire: vi.fn(),
  release: vi.fn(async () => undefined),
  bindClose: vi.fn<(close: (destroy: () => Promise<void>) => Promise<void>) => void>(),
  destroy: vi.fn(async () => undefined),
  install: vi.fn(async () => ({ state: "installed" })),
  relaunch: vi.fn(async () => undefined),
  showToast: vi.fn(),
}));

const settings = createDefaultSettings();
const getRendererPorts = () => ({ status: "unavailable" });
vi.mock("../../../src/app/settings-context", () => ({
  useAppSettings: () => ({
    settings,
    updateStatus: { state: "downloaded", latestVersion: "9.0.0" },
    applyDownloadedUpdate: mocks.install,
    relaunchUpdate: mocks.relaunch,
  }),
}));
vi.mock(import("@md-editor/app-ui"), async (original) => ({
  ...(await original()),
  useEditorUiActions: () => ({ getRendererPorts }) as never,
}));
vi.mock("../../../src/desktop/session-adapter", async (original) => ({
  ...(await original<typeof SessionAdapter>()),
  createDesktopRecoveryStorage: () => mocks,
}));
vi.mock("../../../src/app/events/window-guards", () => ({
  bindBrowserDirtyDocumentGuard: vi.fn(),
  bindTauriCloseGuard: mocks.bindClose,
}));

import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import { useDesktopEditorController } from "../../../src/app/controller/useDesktopEditorController";
import { checkpointDraft } from "../../../src/app/controller/document-recovery";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { windowOperations } from "../../../src/app/runtime/workspace-operations";
import { useConfirmationStore } from "../../../src/app/stores/confirmation-store";

let root: Root;
let actions: ReturnType<typeof useDesktopEditorController>;
let editorSequence: number;
const documentState = runtime.document;

function Probe() {
  actions = useDesktopEditorController({
    fileService: {} as RuntimeFileService,
    showToast: mocks.showToast,
  });
  return null;
}

function edit(markdown: string) {
  documentState.applyEditorChange(markdown, {
    kind: "renderer",
    clientId: "exit-test",
    sequence: ++editorSequence,
  });
}

async function checkpoint() {
  edit("pending draft");
  return checkpointDraft(documentState.getSnapshot(), null, true);
}

async function startExit(kind: "close" | "update") {
  if (kind === "close") {
    return { finished: mocks.bindClose.mock.lastCall![0](mocks.destroy) };
  }
  const finished = actions.runEditorUpdateAction();
  await vi.waitFor(() => expect(useConfirmationStore.getState().confirmation).not.toBeNull());
  useConfirmationStore.getState().resolveConfirmation("confirm");
  return { finished };
}

async function waitForBackgroundRetirementFailure() {
  await vi.waitFor(() =>
    expect(console.warn).toHaveBeenCalledWith(
      "Could not retire reverted draft edits",
      expect.any(Error),
    ),
  );
}

beforeAll(attachMainWindowWorkspaceSession);
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.checkpoint.mockReset().mockResolvedValue(true);
  mocks.retire.mockReset().mockResolvedValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  documentState.replaceDocument(
    { markdown: "disk", savedMarkdown: "disk", filePath: "/exit.md", replaceIntent: "different" },
    { kind: "command", commandId: "exit-test.reset" },
  );
  editorSequence = 0;
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(["close", "update"] as const)("draft retirement before %s", (kind) => {
  function expectExitCalls(count: number) {
    expect(mocks.destroy).toHaveBeenCalledTimes(kind === "close" ? count : 0);
    expect(mocks.install).toHaveBeenCalledTimes(kind === "update" ? count : 0);
    expect(mocks.relaunch).toHaveBeenCalledTimes(kind === "update" ? count : 0);
  }

  it("proceeds without a checkpoint or a retirement request for a clean document", async () => {
    await act(async () => await (await startExit(kind)).finished);
    expectExitCalls(1);
    expect(mocks.checkpoint).not.toHaveBeenCalled();
    expect(mocks.retire).not.toHaveBeenCalled();
  });

  it("waits for the undo's first write and its confirmed retirement", async () => {
    const write = Promise.withResolvers<boolean>();
    const retirement = Promise.withResolvers<boolean>();
    mocks.checkpoint.mockReturnValueOnce(write.promise);
    mocks.retire.mockReturnValueOnce(retirement.promise);
    await act(async () => {
      const initial = checkpoint().catch((error: unknown) => error);
      edit("disk");
      const { finished } = await startExit(kind);
      await vi.waitFor(() => expect(windowOperations.busy()).toBe(true));
      expect(mocks.retire).not.toHaveBeenCalled();
      expectExitCalls(0);
      write.resolve(true);
      await vi.waitFor(() => expect(mocks.retire).toHaveBeenCalledOnce());
      expectExitCalls(0);
      retirement.resolve(true);
      await finished;
      expect(await initial).toBeInstanceOf(Error);
    });
    expectExitCalls(1);
  });

  it.each(["false", "rejection", "already settled"] as const)(
    "holds the window open on %s and retries retirement of the same revision",
    async (failure) => {
      const retirement = Promise.withResolvers<boolean>();
      mocks.retire.mockReturnValueOnce(retirement.promise);
      await act(async () => {
        await checkpoint();
        edit("disk");
        await vi.waitFor(() => expect(mocks.retire).toHaveBeenCalledOnce());
        if (failure === "already settled") {
          retirement.resolve(false);
          await waitForBackgroundRetirementFailure();
        }
        const { finished } = await startExit(kind);
        if (failure === "rejection") retirement.reject(new Error("storage unavailable"));
        if (failure === "false") retirement.resolve(false);
        await finished;
        expectExitCalls(0);
        expect(windowOperations.busy()).toBe(false);
        expect(documentState.getEditSignal?.()?.aborted).not.toBe(true);
        expect(mocks.showToast).toHaveBeenCalledWith(t("draftRecovery.retirementFailed"));
        await (
          await startExit(kind)
        ).finished;
      });
      expectExitCalls(1);
      expect(mocks.retire).toHaveBeenCalledTimes(2);
      expect(mocks.retire.mock.calls[1]).toEqual(mocks.retire.mock.calls[0]);
    },
  );

  it("proceeds when the failed first checkpoint left no draft and native confirms its fence", async () => {
    mocks.checkpoint.mockResolvedValueOnce(false);
    await act(async () => {
      await expect(checkpoint()).rejects.toThrow("superseded");
      edit("disk");
      await vi.waitFor(() => expect(mocks.retire).toHaveBeenCalledOnce());
      await (
        await startExit(kind)
      ).finished;
    });
    expectExitCalls(1);
    expect(mocks.retire).toHaveBeenCalledOnce();
  });
});
