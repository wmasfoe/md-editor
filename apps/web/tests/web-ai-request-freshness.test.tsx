// @vitest-environment jsdom
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AppUi from "@md-editor/app-ui";
import type * as Core from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { WebShortcutHandlers } from "../src/lib/keyboard-shortcuts";
import type * as I18n from "@md-editor/i18n";

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  shortcuts: null as WebShortcutHandlers | null,
  writeFile: vi.fn(),
  createWritable: vi.fn(),
  checkReadiness: vi.fn(() => null as string | null),
  continueWriting: vi.fn(),
  headerProps: null as null | { readonly onTriggerAi?: () => void },
  onRendererPortsChange: null as null | ((ports: CodeMirrorEditorPorts | null) => void),
  documentState: null as null | Core.DocumentState,
}));

vi.mock("../src/lib/web-ai-service", () => ({
  webAiService: {
    checkReadiness: mocks.checkReadiness,
    continueWriting: mocks.continueWriting,
  },
}));
vi.mock("../src/lib/web-file-system", () => ({
  webFileSystem: {
    getOpenedFolder: () => null,
    pickDirectory: async () => ({
      folder: { tree: { kind: "markdown", path: "/notes/doc.md" } },
      root: { kind: "directory", name: "notes" },
    }),
    commitDirectory: vi.fn(),
    readFile: async (path: string, { root }: { root: object }) => ({
      content: "before",
      target: {
        kind: "tree",
        path,
        root,
        handle: { kind: "file", name: "doc.md", createWritable: mocks.createWritable },
      },
    }),
    onAssetCacheChange: () => () => undefined,
    onFolderChange: () => () => undefined,
    resolveImageSrc: () => "",
  },
}));
vi.mock("../src/lib/theme-manager", () => ({ applyDesktopTheme: () => () => undefined }));
vi.mock("../src/lib/keyboard-shortcuts", () => ({
  bindWebKeyboardShortcuts: (handlers: WebShortcutHandlers) => {
    mocks.shortcuts = handlers;
    return () => {
      mocks.shortcuts = null;
    };
  },
}));
vi.mock("../src/lib/use-image-paste", () => ({ useImagePaste: () => undefined }));
vi.mock("../src/lib/export-helper", () => ({
  exportMarkdown: vi.fn(),
  copyMarkdown: vi.fn(async () => true),
}));
vi.mock("@md-editor/i18n", async (importOriginal) => {
  const actual = await importOriginal<typeof I18n>();
  return {
    ...actual,
    configureI18n: vi.fn(),
    changeLanguage: vi.fn(),
    useTranslation: () => ({ t: (key: string) => key }),
  };
});
vi.mock("../src/components/WebHeader", () => ({
  WebHeader: (props: { readonly onTriggerAi?: () => void }) => {
    mocks.headerProps = props;
    return null;
  },
}));
vi.mock("../src/components/WebEditor", () => ({
  WebEditor: (props: {
    readonly onRendererPortsChange?: (ports: CodeMirrorEditorPorts | null) => void;
  }) => {
    mocks.onRendererPortsChange = props.onRendererPortsChange ?? null;
    return null;
  },
}));
vi.mock("../src/components/WebSidebar", () => ({ WebSidebar: () => null }));
vi.mock("../src/components/SidebarResizer", () => ({
  SidebarResizer: () => null,
  SIDEBAR_DEFAULT_WIDTH: 280,
}));
vi.mock("../src/components/CollapsedSidebarReveal", () => ({
  CollapsedSidebarReveal: () => null,
}));
vi.mock("../src/components/WebSettingsDialog", () => ({ WebSettingsDialog: () => null }));
vi.mock("@md-editor/app-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof AppUi>();
  return {
    ...actual,
    EditorUiProvider: ({ children }: { readonly children?: ReactNode }) =>
      createElement(Fragment, null, children),
    AssetPreview: () => null,
    useEditorUiState: () => ({ outline: [], activeOutlineId: null }),
    useEditorUiActions: () => ({ jumpToTocItem: vi.fn() }),
  };
});
vi.mock("@md-editor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof Core>();
  return {
    ...actual,
    createDocumentState: (input?: Parameters<typeof actual.createDocumentState>[0]) => {
      const state = actual.createDocumentState(input);
      mocks.documentState = state;
      return state;
    },
  };
});

import { App } from "../src/App";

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

function createPorts() {
  showSuggestion = vi.fn();
  const ports = {
    getSelectionSnapshot: () => ({ ...selection }),
    showSuggestion,
    dismissSuggestion: vi.fn(),
    requestMeasure: vi.fn(),
  } as unknown as CodeMirrorEditorPorts;
  return ports;
}

async function flushAsync(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.checkReadiness.mockReturnValue(null);
  mocks.headerProps = null;
  mocks.onRendererPortsChange = null;
  mocks.documentState = null;
  selection = {
    clientId: "editor-1",
    documentGeneration: 1,
    contentRevision: 0,
    from: 0,
    to: 0,
    text: "",
    head: 0,
    anchor: 0,
  };
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(App)));
  mounted = true;
});

afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
});

describe("web workspace save", () => {
  it("writes the flushed checkpoint and refuses a stale file shortcut after replacement", async () => {
    // Mock the bound writable handle, never resolve a new handle by path on save.
    mocks.createWritable.mockResolvedValue({
      write: mocks.writeFile,
      close: vi.fn(),
    });
    await act(async () => {
      mocks.shortcuts!.onOpenFolder!();
    });
    const state = mocks.documentState!;
    const flushPendingEdits = vi.fn(() => {
      state.applyEditorChange("after\r\n", { kind: "renderer", clientId: "web", sequence: 1 });
      return true;
    });
    await act(async () => mocks.onRendererPortsChange!({ ...createPorts(), flushPendingEdits }));
    const shortcut = mocks.shortcuts!.onSave;
    await act(async () => {
      shortcut();
    });
    expect(mocks.createWritable).toHaveBeenCalledOnce();
    expect(mocks.writeFile).toHaveBeenCalledWith("after\n");
    expect(state.getSnapshot().filePath).toBe("/notes/doc.md");
    expect(state.getSnapshot().savedMarkdown).toBe("after\n");

    await act(async () => {
      state.replaceDocument(
        { markdown: "other", filePath: "/notes/other.md" },
        { kind: "command", commandId: "file.open" },
      );
      flushPendingEdits.mockReturnValue(false);
      shortcut();
    });
    expect(mocks.createWritable).toHaveBeenCalledOnce();
    expect(mocks.writeFile).toHaveBeenCalledOnce();
    expect(state.getSnapshot().filePath).toBe("/notes/other.md");
  });
});

describe("web AI suggestion request freshness", () => {
  it("ignores an out-of-order response from a superseded request", async () => {
    const ports = createPorts();
    await act(async () => mocks.onRendererPortsChange?.(ports));

    const first = deferred<{ continuation: string }>();
    const second = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await act(async () => {
      mocks.headerProps?.onTriggerAi?.();
    });
    await act(async () => {
      mocks.headerProps?.onTriggerAi?.();
    });
    const firstSignal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(true);

    await act(async () => {
      second.resolve({ continuation: "second response" });
      await flushAsync();
    });
    expect(showSuggestion).toHaveBeenCalledTimes(1);
    expect(showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("second response");

    await act(async () => {
      first.resolve({ continuation: "first response" });
      await flushAsync();
    });
    expect(showSuggestion).toHaveBeenCalledTimes(1);
  });

  it("discards a response after the document generation changes", async () => {
    const ports = createPorts();
    await act(async () => mocks.onRendererPortsChange?.(ports));

    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    await act(async () => {
      mocks.headerProps?.onTriggerAi?.();
    });
    expect(mocks.continueWriting).toHaveBeenCalledTimes(1);

    await act(async () => {
      mocks.documentState?.replaceDocument(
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
      await flushAsync();
    });
    expect(showSuggestion).not.toHaveBeenCalled();
  });

  it("cancels the active request on unmount and drops its late response", async () => {
    const ports = createPorts();
    await act(async () => mocks.onRendererPortsChange?.(ports));

    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    await act(async () => {
      mocks.headerProps?.onTriggerAi?.();
    });
    const signal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    await act(async () => root.unmount());
    mounted = false;
    expect(signal.aborted).toBe(true);

    pending.resolve({ continuation: "too late" });
    await act(async () => flushAsync());
    expect(showSuggestion).not.toHaveBeenCalled();
  });
});
