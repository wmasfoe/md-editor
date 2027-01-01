// @vitest-environment jsdom
import { StrictMode, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachMainWindowWorkspaceSession } from "../../../src/app/main-window-workspace";
import type { EditorUiActionsContextValue } from "@md-editor/app-ui";
import type { FileSaveJob, MarkdownDocumentFile, RuntimeFileService } from "@md-editor/file-system";
import type { SaveOutcome } from "@md-editor/core";

type QueuedOpen =
  | string
  | {
      readonly path: string;
      readonly navigation?: unknown;
      readonly navigationOnly?: boolean;
      readonly generation?: number;
      readonly kind?: "document" | "workspace";
    };

const mocks = vi.hoisted(() => ({
  queue: [] as QueuedOpen[],
  listener: undefined as ((event: { payload: string }) => void) | undefined,
  invoke: vi.fn(),
  listen: vi.fn(),
  jumpToMarkdownFragment: vi.fn(),
  openDocumentAtPath: vi.fn(),
  openFolder: vi.fn(),
  onOpenedSource: vi.fn(),
  enqueueSaveJob: vi.fn<(job: FileSaveJob) => Promise<SaveOutcome>>(),
  getRendererPorts: vi.fn(),
  confirmation: vi.fn(),
  setHasActiveDocument: vi.fn(),
  setOpenedAsset: vi.fn(),
  runFileAction: vi.fn(async (_label: string, action: () => Promise<void>) => action()),
  refreshFolder: vi.fn(async (rootPath: string) => ({
    rootPath,
    rootName: rootPath,
    tree: { kind: "directory" as const, name: rootPath, path: rootPath, children: [] },
  })),
  removeRecent: vi.fn(async () => undefined),
  toast: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ label: "main", listen: mocks.listen }),
}));
vi.mock("@md-editor/i18n", () => ({ t: (key: string) => key }));
vi.mock("../../../src/app/controller/recent-files-store", () => ({
  recentFilesStore: { add: vi.fn(async () => undefined), remove: mocks.removeRecent },
}));
vi.mock("../../../src/app/controller/session-controller", () => ({
  checkPendingDraft: vi.fn(async () => null),
  recordDocumentHistory: vi.fn(),
  sessionStore: { clearActiveSession: vi.fn(async () => undefined) },
}));
vi.mock("../../../src/app/controller/export-controller", () => ({
  checkDocumentLinksAndLint: vi.fn(),
}));
vi.mock("../../../src/app/stores/document-ui-store", () => ({
  useDocumentUiStore: {
    getState: () => ({ hasActiveDocument, openedAsset: null, closeAssetPreview: vi.fn() }),
    subscribe: () => () => {},
  },
}));

import { useDocumentActionsController } from "../../../src/app/controller/useDocumentActionsController";
import { initializeEditorWindowRouting } from "../../../src/desktop/editor-window-routing";
import { useEditorWindowOpens } from "../../../src/app/controller/use-editor-window-opens";
import { runtime } from "../../../src/app/runtime/editor-runtime";
import { useFileTreeStore } from "../../../src/app/stores/file-tree-store";

const roots: Root[] = [];
let hasActiveDocument = false;
let actions: ReturnType<typeof useDocumentActionsController>;

async function flush() {
  for (let index = 0; index < 10; index += 1) await act(async () => Promise.resolve());
}

async function mount() {
  function Probe() {
    actions = useDocumentActionsController({
      fileService: {
        openDocumentAtPath: mocks.openDocumentAtPath,
        openFolder: mocks.openFolder,
        refreshFolder: mocks.refreshFolder,
        enqueueSaveJob: mocks.enqueueSaveJob,
      } as unknown as RuntimeFileService,
      getRendererPorts: mocks.getRendererPorts as EditorUiActionsContextValue["getRendererPorts"],
      refreshFolderForDocumentPath: async (path) => {
        await mocks.refreshFolder(path);
      },
      requestConfirmation: mocks.confirmation,
      onOpenedSource: mocks.onOpenedSource,
      runFileAction: mocks.runFileAction,
      setHasActiveDocument: (value) => {
        hasActiveDocument = typeof value === "function" ? value(hasActiveDocument) : value;
        mocks.setHasActiveDocument(value);
      },
      setOpenedAsset: mocks.setOpenedAsset,
      showToast: mocks.toast,
    });
    useEditorWindowOpens(
      actions.loadRoutedOpen,
      {
        getRendererPorts: mocks.getRendererPorts as EditorUiActionsContextValue["getRendererPorts"],
        jumpToMarkdownFragment: mocks.jumpToMarkdownFragment,
      },
      mocks.toast,
    );
    return null;
  }
  await initializeEditorWindowRouting();
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
  await flush();
}

beforeAll(attachMainWindowWorkspaceSession);

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.queue.length = 0;
  runtime.document.replaceDocument(
    { markdown: "", savedMarkdown: "", filePath: null },
    { kind: "command", commandId: "test.reset" },
  );
  hasActiveDocument = false;
  useFileTreeStore.setState({ folder: null });
  let requestId = 0;
  mocks.invoke.mockReset().mockImplementation(async (command) => {
    if (command === "editor_window_ready") return { label: "main", generation: 1 };
    if (command === "editor_window_verify_navigation_target") return true;
    if (command === "editor_window_take_open") {
      const queued = mocks.queue.shift();
      if (!queued) return null;
      const base = { requestId: String(++requestId), generation: 1, kind: "document" as const };
      return typeof queued === "string" ? { ...base, path: queued } : { ...base, ...queued };
    }
    if (
      ["checkpoint_recovery_draft", "verify_recovery_draft", "retire_recovery_draft"].includes(
        command,
      )
    )
      return true;
    return undefined;
  });
  mocks.listen.mockReset().mockImplementation(async (name, handler) => {
    if (name === "md-editor:editor-window-open") mocks.listener = handler;
    return vi.fn();
  });
  mocks.openDocumentAtPath.mockReset();
  mocks.openFolder.mockReset();
  mocks.jumpToMarkdownFragment.mockReset();
  mocks.onOpenedSource.mockReset();
  mocks.enqueueSaveJob.mockReset();
  mocks.getRendererPorts.mockReset().mockReturnValue({ status: "unavailable" });
  mocks.confirmation.mockReset().mockResolvedValue("secondary");
  mocks.setHasActiveDocument.mockReset();
  mocks.setOpenedAsset.mockReset();
  mocks.runFileAction.mockClear();
  mocks.refreshFolder.mockClear();
  mocks.removeRecent.mockClear();
  mocks.toast.mockReset();
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
});

describe("system file open integration", () => {
  it("opens an empty folder as a blank untitled document", async () => {
    runtime.document.replaceDocument(
      { markdown: "old", savedMarkdown: "old", filePath: "/old.md" },
      { kind: "command", commandId: "fixture.clean" },
    );
    const folder = await mocks.refreshFolder("/empty");
    mocks.refreshFolder.mockResolvedValueOnce(folder);
    await mount();
    await act(async () => actions.loadRoutedOpen("workspace", "/empty"));
    expect(runtime.document.getSnapshot()).toMatchObject({ filePath: null, markdown: "" });
    expect(useFileTreeStore.getState().folder).toBe(folder);
    expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
    expect(mocks.onOpenedSource).not.toHaveBeenCalled();
  });

  it("records the first tree alias with the landed workspace session and canonical document", async () => {
    const path = "/notes/alias.md";
    const folder = {
      rootPath: "/notes",
      rootName: "notes",
      tree: {
        kind: "directory" as const,
        path: "/notes",
        name: "notes",
        children: [{ kind: "markdown" as const, path, name: "alias.md" }],
      },
    };
    const sessions: number[] = [];
    mocks.onOpenedSource.mockImplementation(() => {
      sessions.push(useFileTreeStore.getState().workspaceSession);
    });
    mocks.refreshFolder.mockResolvedValueOnce(folder);
    mocks.openDocumentAtPath.mockResolvedValue({
      filePath: "/notes/canonical.md",
      markdown: "# open",
      version: "raw-v1",
    });
    await mount();
    await act(async () => actions.loadRoutedOpen("workspace", "/notes"));
    const snapshot = runtime.document.getSnapshot();
    expect(mocks.openDocumentAtPath).toHaveBeenCalledWith(path);
    expect(snapshot.filePath).toBe("/notes/canonical.md");
    expect(useFileTreeStore.getState().folder).toBe(folder);
    expect(snapshot.markdown).toBe("# open");
    expect(mocks.onOpenedSource).toHaveBeenCalledWith(
      path,
      snapshot.filePath,
      snapshot.documentGeneration,
    );
    expect(sessions).toEqual([useFileTreeStore.getState().workspaceSession]);
  });

  it("does not confirm, save or read for a reentrant open during replacement", async () => {
    runtime.document.replaceDocument(
      { filePath: "/before/a.md", markdown: "a", savedMarkdown: "a" },
      { kind: "command", commandId: "fixture.clean" },
    );
    mocks.openDocumentAtPath.mockImplementation(async (path: string) => ({
      filePath: path,
      markdown: "b",
    }));
    await mount();
    let nested: ReturnType<typeof actions.openWorkspaceDocumentAtPath> | undefined;
    const unsubscribe = runtime.document.subscribeSnapshot(() => {
      if (runtime.document.getSnapshot().filePath === "/after/b.md")
        nested = actions.openWorkspaceDocumentAtPath("/elsewhere/c.md");
    });
    try {
      await act(async () => actions.openWorkspaceDocumentAtPath("/after/b.md"));
      await nested;
      expect(mocks.openDocumentAtPath.mock.calls.map(([path]) => path)).toEqual(["/after/b.md"]);
      expect(mocks.confirmation).not.toHaveBeenCalled();
      expect(mocks.enqueueSaveJob).not.toHaveBeenCalled();
      expect(runtime.document.getSnapshot().filePath).toBe("/after/b.md");
      expect(useFileTreeStore.getState().folder?.rootPath).toBe("/after");
    } finally {
      unsubscribe();
    }
  });

  it("ignores a superseded save confirmation even if the newer navigation cancels", async () => {
    runtime.document.replaceDocument(
      { markdown: "edited", savedMarkdown: "old", filePath: "/a/current.md" },
      { kind: "command", commandId: "fixture.dirty" },
    );
    let confirmOlder!: (choice: string) => void;
    mocks.confirmation
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            confirmOlder = resolve;
          }),
      )
      .mockResolvedValueOnce("cancel");
    await mount();
    const old = actions.openWorkspaceDocumentAtPath("/b/outdated.md");
    await vi.waitFor(() => expect(mocks.confirmation).toHaveBeenCalledTimes(1));
    await actions.openWorkspaceDocumentAtPath("/a/current.md");
    confirmOlder("confirm");
    await old;
    expect(mocks.enqueueSaveJob).not.toHaveBeenCalled();
    expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot().markdown).toBe("edited");
  });

  it("commits the last navigation if an older tree is still reading", async () => {
    useFileTreeStore.getState().showOpenedFolder(await mocks.refreshFolder("/a"));
    const session = useFileTreeStore.getState().workspaceSession;
    await mount();
    mocks.openDocumentAtPath.mockImplementation(async (filePath) => ({
      filePath,
      markdown: filePath,
    }));
    let finish!: (value: Awaited<ReturnType<typeof mocks.refreshFolder>>) => void;
    const olderTree = new Promise<Awaited<ReturnType<typeof mocks.refreshFolder>>>((resolve) => {
      finish = resolve;
    });
    mocks.refreshFolder.mockImplementationOnce(() => olderTree);
    const openingB = actions.openWorkspaceDocumentAtPath("/b/old.md");
    await vi.waitFor(() => expect(mocks.refreshFolder).toHaveBeenCalledWith("/b"));
    expect(runtime.document.getSnapshot().filePath).toBeNull();
    await actions.openWorkspaceDocumentAtPath("/c/latest.md");
    finish(await mocks.refreshFolder("/b"));
    await openingB;
    expect(runtime.document.getSnapshot().filePath).toBe("/c/latest.md");
    expect(useFileTreeStore.getState()).toMatchObject({
      folder: { rootPath: "/c" },
      workspaceSession: session + 1,
    });
  });

  it("opens readable Markdown without a workspace if its directory cannot be listed", async () => {
    useFileTreeStore.getState().showOpenedFolder(await mocks.refreshFolder("/a"));
    const session = useFileTreeStore.getState().workspaceSession;
    await mount();
    mocks.openDocumentAtPath.mockResolvedValue({ filePath: "/b/readable.md", markdown: "file" });
    mocks.refreshFolder.mockRejectedValueOnce(new Error("directory is not readable"));
    await actions.openWorkspaceDocumentAtPath("/b/readable.md");
    expect(runtime.document.getSnapshot().filePath).toBe("/b/readable.md");
    expect(useFileTreeStore.getState()).toMatchObject({
      folder: null,
      workspaceSession: session + 1,
    });
    expect(mocks.removeRecent).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("当前没有打开的工作区"));
  });

  it("loads the cold-start file once through the live guard at workspace session zero", async () => {
    useFileTreeStore.setState({ workspaceSession: 0 });
    mocks.queue.push("/notes/startup.md");
    mocks.openDocumentAtPath.mockResolvedValue({
      filePath: "/notes/startup.md",
      markdown: "# Startup",
    } satisfies MarkdownDocumentFile);
    await mount();
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/notes/startup.md",
      markdown: "# Startup",
    });
    expect(hasActiveDocument).toBe(true);
    expect(mocks.openDocumentAtPath.mock.calls).toEqual([["/notes/startup.md"]]);
    expect(mocks.refreshFolder.mock.calls).toEqual([["/notes"]]);
    expect(useFileTreeStore.getState().workspaceSession).toBe(1);
  });

  it("honors cancel when opening a system file would discard unsaved edits", async () => {
    runtime.document.replaceDocument(
      { markdown: "unsaved", savedMarkdown: "saved", filePath: "/old.md" },
      { kind: "command", commandId: "test.dirty" },
    );
    mocks.openDocumentAtPath.mockResolvedValue({ filePath: "/new.md", markdown: "new" });
    mocks.confirmation.mockResolvedValue("cancel");
    await mount();
    mocks.queue.push("/new.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await flush();
    await flush();
    expect(mocks.confirmation).toHaveBeenCalledOnce();
    expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/old.md",
      markdown: "unsaved",
      isDirty: true,
    });
  });

  it("preserves the dirty document and workspace if native admission expires after confirmation", async () => {
    const current = { filePath: "/notes/old.md", markdown: "unsaved", savedMarkdown: "disk" };
    runtime.document.replaceDocument(current, { kind: "command", commandId: "fixture.dirty" });
    const folder = await mocks.refreshFolder("/notes");
    useFileTreeStore.getState().showOpenedFolder(folder);
    mocks.openDocumentAtPath.mockResolvedValue({ filePath: "/other/new.md", markdown: "new" });
    const choose = Promise.withResolvers<"secondary">();
    mocks.confirmation.mockReturnValueOnce(choose.promise);
    const native = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, ...args) => {
      if (command === "editor_window_begin_apply")
        throw new Error("This editor open request is no longer current");
      return native(command, ...args);
    });
    await mount();
    mocks.queue.push("/other/new.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await vi.waitFor(() => expect(mocks.confirmation).toHaveBeenCalledOnce());
    choose.resolve("secondary");
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({
          outcome: "failed",
        }),
      ),
    );
    expect(runtime.document.getSnapshot()).toMatchObject({ ...current, isDirty: true });
    expect(useFileTreeStore.getState().folder).toBe(folder);
    expect(mocks.toast).toHaveBeenCalledWith("This editor open request is no longer current");
  });

  it("revalidates the local revision after acquiring native application authority", async () => {
    const current = { filePath: "/notes/old.md", markdown: "old", savedMarkdown: "old" };
    runtime.document.replaceDocument(current, { kind: "command", commandId: "fixture.clean" });
    mocks.openDocumentAtPath.mockResolvedValue({ filePath: "/notes/new.md", markdown: "new" });
    const admission = Promise.withResolvers<void>();
    const native = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, ...args) => {
      if (command === "editor_window_begin_apply") return admission.promise;
      return native(command, ...args);
    });
    await mount();
    mocks.queue.push("/notes/new.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("editor_window_begin_apply", {
        generation: 1,
        requestId: "1",
      }),
    );
    runtime.document.applyEditorChange("fresh typing", {
      kind: "renderer",
      clientId: "fresh-open-test",
      sequence: 1,
    });
    admission.resolve();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({
          outcome: "cancelled",
        }),
      ),
    );
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: current.filePath,
      markdown: "fresh typing",
      isDirty: true,
    });
  });

  it("flushes buffered typing before deciding whether a system open needs confirmation", async () => {
    runtime.document.replaceDocument(
      { markdown: "saved", savedMarkdown: "saved", filePath: "/old.md" },
      { kind: "command", commandId: "test.clean" },
    );
    const flushPendingEdits = vi.fn(() => {
      runtime.document.applyEditorChange("just typed", {
        kind: "renderer",
        clientId: "system-open-test",
        sequence: 1,
      });
    });
    mocks.getRendererPorts.mockReturnValue({
      status: "available",
      ports: {
        isComposing: () => false,
        settlePendingEdits: () => {
          flushPendingEdits();
          return true;
        },
      },
    });
    mocks.confirmation.mockResolvedValue("cancel");
    await mount();
    mocks.queue.push("/new.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await flush();

    expect(flushPendingEdits).toHaveBeenCalled();
    expect(mocks.confirmation).toHaveBeenCalledOnce();
    expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/old.md",
      markdown: "just typed",
      isDirty: true,
    });
  });

  it("opens the requested file after the user chooses to discard old edits", async () => {
    runtime.document.replaceDocument(
      { markdown: "unsaved", savedMarkdown: "saved", filePath: "/old.md" },
      { kind: "command", commandId: "test.dirty" },
    );
    mocks.openDocumentAtPath.mockResolvedValue({ filePath: "/new.md", markdown: "# New" });
    mocks.confirmation.mockResolvedValue("secondary");
    await mount();
    mocks.queue.push("/new.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await flush();

    expect(mocks.confirmation).toHaveBeenCalledOnce();
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/new.md",
      markdown: "# New",
      isDirty: false,
    });
  });

  it("saves the current file before reading the requested file when confirmed", async () => {
    runtime.document.replaceDocument(
      { markdown: "new local edits", savedMarkdown: "saved", filePath: "/old.md" },
      { kind: "command", commandId: "test.dirty" },
    );
    const order: string[] = [];
    let finishSave!: (outcome: SaveOutcome) => void;
    mocks.confirmation.mockResolvedValue("confirm");
    mocks.enqueueSaveJob.mockImplementation((job) => {
      expect(job.destination).toEqual({ kind: "current-path", path: "/old.md" });
      order.push(`save:${job.markdownLf}`);
      return new Promise<SaveOutcome>((resolve) => {
        finishSave = (outcome) => {
          order.push("saved");
          resolve(outcome);
        };
      });
    });
    mocks.openDocumentAtPath.mockImplementation(async (path) => {
      order.push(`open:${path}`);
      return { filePath: path, markdown: "# Requested" };
    });
    await mount();
    mocks.queue.push("/requested.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await flush();
    expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
    expect(order).toEqual(["save:new local edits"]);

    await act(async () => finishSave(committed("/old.md")));
    await flush();
    expect(order).toEqual(["save:new local edits", "saved", "open:/requested.md"]);
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/requested.md",
      markdown: "# Requested",
      isDirty: false,
    });
  });

  it.each([
    ["failed", { status: "failed", commit: "not-committed", phase: "rename", errorCode: "denied" }],
    [
      "indeterminate",
      {
        status: "indeterminate",
        commit: "unknown",
        candidatePath: "/old.md",
        errorCode: "transport-lost",
        verificationRequired: true,
      },
    ],
  ] satisfies Array<readonly [string, SaveOutcome]>)(
    "keeps the current file when the save before opening is %s",
    async (_name, outcome) => {
      runtime.document.replaceDocument(
        { markdown: "local edits", savedMarkdown: "saved", filePath: "/old.md" },
        { kind: "command", commandId: "test.dirty" },
      );
      mocks.confirmation.mockResolvedValue("confirm");
      mocks.enqueueSaveJob.mockResolvedValue(outcome);
      await mount();
      mocks.queue.push("/requested.md");
      await act(async () => mocks.listener?.({ payload: "" }));
      await flush();

      expect(mocks.openDocumentAtPath).not.toHaveBeenCalled();
      expect(runtime.document.getSnapshot()).toMatchObject({
        filePath: "/old.md",
        markdown: "local edits",
      });
    },
  );

  it("preserves the current document and reports an error when the requested file cannot be read", async () => {
    runtime.document.replaceDocument(
      { markdown: "keep me", savedMarkdown: "keep me", filePath: "/old.md" },
      { kind: "command", commandId: "test.clean" },
    );
    mocks.openDocumentAtPath.mockRejectedValue(new Error("read failed"));
    await mount();
    mocks.queue.push("/missing.md");
    await act(async () => mocks.listener?.({ payload: "" }));
    await flush();
    await flush();

    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/old.md",
      markdown: "keep me",
    });
    expect(mocks.toast).toHaveBeenCalledWith("read failed");
  });

  it("positions a navigation-only hard link alias after native current identity confirmation", async () => {
    runtime.document.replaceDocument(
      {
        filePath: "/notes/a.md",
        markdown: "# Heading\n\nBody",
        savedMarkdown: "# Heading\n\nBody",
        replaceIntent: "different",
      },
      { kind: "command", commandId: "test.nav" },
    );
    const scrollToLine = vi.fn();
    mocks.getRendererPorts.mockReturnValue({
      status: "available",
      ports: {
        isComposing: () => false,
        getSelectionSnapshot: () => {
          const current = runtime.document.getSnapshot();
          return {
            documentGeneration: current.documentGeneration,
            contentRevision: current.contentRevision,
          };
        },
        setSelection: vi.fn(),
        scrollToLine,
      },
    });
    mocks.queue.push({
      path: "/notes/a-alias.md",
      navigation: { kind: "fragment", fragment: "heading" },
      navigationOnly: true,
    });
    const base = mocks.invoke.getMockImplementation()!;
    const verifyCalls: unknown[] = [];
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_verify_navigation_target") {
        verifyCalls.push(args);
        return true;
      }
      return base(command, args);
    });
    await mount();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({ outcome: "positioned" }),
      ),
    );
    expect(verifyCalls).toEqual([{ generation: 1, requestId: "1", path: "/notes/a.md" }]);
    expect(mocks.jumpToMarkdownFragment).toHaveBeenCalledWith("# Heading\n\nBody", "heading");
    expect(scrollToLine).not.toHaveBeenCalled();
  });

  it("reports unpositioned when native current identity rejects a navigation-only target", async () => {
    runtime.document.replaceDocument(
      {
        filePath: "/notes/a.md",
        markdown: "# Heading\n\nBody",
        savedMarkdown: "# Heading\n\nBody",
        replaceIntent: "different",
      },
      { kind: "command", commandId: "test.nav" },
    );
    const scrollToLine = vi.fn();
    mocks.getRendererPorts.mockReturnValue({
      status: "available",
      ports: {
        isComposing: () => false,
        getSelectionSnapshot: () => {
          const current = runtime.document.getSnapshot();
          return {
            documentGeneration: current.documentGeneration,
            contentRevision: current.contentRevision,
          };
        },
        setSelection: vi.fn(),
        scrollToLine,
      },
    });
    mocks.queue.push({
      path: "/notes/other-alias.md",
      navigation: { kind: "fragment", fragment: "heading" },
      navigationOnly: true,
    });
    const base = mocks.invoke.getMockImplementation()!;
    const verify = vi.fn(async () => false);
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_verify_navigation_target") return verify(args);
      return base(command, args);
    });
    await mount();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({ outcome: "unpositioned" }),
      ),
    );
    expect(verify).toHaveBeenCalledWith({ generation: 1, requestId: "1", path: "/notes/a.md" });
    expect(mocks.jumpToMarkdownFragment).not.toHaveBeenCalled();
    expect(scrollToLine).not.toHaveBeenCalled();
  });

  it("does not position a navigation-only target after the document changes post-verification", async () => {
    runtime.document.replaceDocument(
      {
        filePath: "/notes/a.md",
        markdown: "# Heading\n\nBody",
        savedMarkdown: "# Heading\n\nBody",
        replaceIntent: "different",
      },
      { kind: "command", commandId: "test.nav" },
    );
    const scrollToLine = vi.fn();
    mocks.getRendererPorts.mockReturnValue({
      status: "available",
      ports: {
        isComposing: () => false,
        getSelectionSnapshot: () => {
          const current = runtime.document.getSnapshot();
          return {
            documentGeneration: current.documentGeneration,
            contentRevision: current.contentRevision,
          };
        },
        setSelection: vi.fn(),
        scrollToLine,
      },
    });
    mocks.queue.push({
      path: "/notes/a-alias.md",
      navigation: { kind: "fragment", fragment: "heading" },
      navigationOnly: true,
    });
    const base = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_verify_navigation_target") {
        runtime.document.replaceDocument(
          {
            filePath: "/notes/switched.md",
            markdown: "# Switched",
            savedMarkdown: "# Switched",
            replaceIntent: "different",
          },
          { kind: "command", commandId: "test.swap" },
        );
        return true;
      }
      return base(command, args);
    });
    await mount();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({ outcome: "unpositioned" }),
      ),
    );
    expect(mocks.jumpToMarkdownFragment).not.toHaveBeenCalled();
    expect(scrollToLine).not.toHaveBeenCalled();
    expect(runtime.document.getSnapshot().filePath).toBe("/notes/switched.md");
  });

  it("cancels a navigation-only request with a stale generation before native identity checks", async () => {
    mocks.queue.push({
      path: "/notes/a-alias.md",
      navigation: { kind: "fragment", fragment: "heading" },
      navigationOnly: true,
    });
    const base = mocks.invoke.getMockImplementation()!;
    const verify = vi.fn(async () => true);
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "editor_window_begin_apply") {
        throw new Error("This editor open request is no longer current");
      }
      if (command === "editor_window_verify_navigation_target") return verify(args);
      return base(command, args);
    });
    await mount();
    await vi.waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith(
        "editor_window_complete_open",
        expect.objectContaining({ outcome: "cancelled" }),
      ),
    );
    expect(verify).not.toHaveBeenCalled();
    expect(mocks.jumpToMarkdownFragment).not.toHaveBeenCalled();
  });

  it("openFolder skips an external symlink first markdown and opens the next in-workspace document", async () => {
    mocks.refreshFolder.mockResolvedValueOnce({
      rootPath: "/workspace",
      rootName: "workspace",
      tree: {
        kind: "directory",
        name: "workspace",
        path: "/workspace",
        children: [
          { kind: "markdown", name: "a-link.md", path: "/workspace/a-link.md" },
          { kind: "markdown", name: "b-local.md", path: "/workspace/b-local.md" },
        ],
      },
    });
    mocks.openDocumentAtPath.mockImplementation(async (filePath: string) => {
      if (filePath === "/workspace/a-link.md") {
        // 模拟符号链接解析到工作区外的真实路径。
        return { filePath: "/outside/secret.md", markdown: "# outside" };
      }
      return { filePath: "/workspace/b-local.md", markdown: "# inside" };
    });

    await mount();
    await act(async () => actions.loadRoutedOpen("workspace", "/workspace"));
    await flush();

    expect(mocks.openDocumentAtPath.mock.calls).toEqual([
      ["/workspace/a-link.md"],
      ["/workspace/b-local.md"],
    ]);
    expect(useFileTreeStore.getState().folder?.rootPath).toBe("/workspace");
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: "/workspace/b-local.md",
      markdown: "# inside",
    });
  });

  it("openFolder opens the workspace with a blank editor when the only markdown is an external symlink", async () => {
    runtime.document.replaceDocument(
      { markdown: "previous", savedMarkdown: "previous", filePath: "/prev/doc.md" },
      { kind: "command", commandId: "test.clean" },
    );
    mocks.refreshFolder.mockResolvedValueOnce({
      rootPath: "/workspace-only-link",
      rootName: "workspace-only-link",
      tree: {
        kind: "directory",
        name: "workspace-only-link",
        path: "/workspace-only-link",
        children: [{ kind: "markdown", name: "index.md", path: "/workspace-only-link/index.md" }],
      },
    });
    mocks.openDocumentAtPath.mockResolvedValue({
      filePath: "/outside/secret.md",
      markdown: "# outside",
    });

    await mount();
    await act(async () => actions.loadRoutedOpen("workspace", "/workspace-only-link"));
    await flush();

    expect(useFileTreeStore.getState().folder?.rootPath).toBe("/workspace-only-link");
    expect(runtime.document.getSnapshot()).toMatchObject({
      filePath: null,
      markdown: "",
    });
  });
});

function committed(filePath: string): SaveOutcome {
  return {
    status: "succeeded",
    commit: "committed",
    filePath,
    version: `sha256:${filePath}`,
    warnings: [],
  };
}
