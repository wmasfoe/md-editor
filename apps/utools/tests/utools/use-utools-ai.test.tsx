// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Ai from "@md-editor/ai";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import type { UseUtoolsAiOptions } from "../../src/utools/use-utools-ai";
import type { UtoolsSettings } from "../../src/utools/db-storage";

const mocks = vi.hoisted(() => ({
  checkReadiness: vi.fn(() => null as string | null),
  continueWriting: vi.fn(),
  fixGrammar: vi.fn(),
}));

vi.mock("@md-editor/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof Ai>()),
  getAiCompletionReadiness: mocks.checkReadiness,
}));
vi.mock("../../src/utools/ai-service", () => ({
  utoolsAiService: {
    continueWriting: mocks.continueWriting,
    fixGrammar: mocks.fixGrammar,
  },
}));
vi.mock("../../src/utools/ai-disclaimer", () => ({
  hasAcceptedAiDisclaimer: () => true,
  acceptAiDisclaimer: vi.fn(),
}));

import { useUtoolsAi } from "../../src/utools/use-utools-ai";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settings = { ai: {} } as unknown as UtoolsSettings;

function createPorts(
  selection = { clientId: "editor-1", documentGeneration: 1, contentRevision: 0 },
) {
  const state = { ...selection };
  const getSelectionSnapshot = vi.fn(() => ({
    ...state,
    from: 0,
    to: 0,
    text: "",
    head: 0,
    anchor: 0,
  }));
  const showSuggestion = vi.fn();
  const ports = {
    getSelectionSnapshot,
    showSuggestion,
  } as unknown as CodeMirrorEditorPorts;
  return { ports, showSuggestion, getSelectionSnapshot, selection: state };
}

let root: Root;
let mounted = false;
let hook: ReturnType<typeof useUtoolsAi>;
let showToast: ReturnType<typeof vi.fn>;
let currentPorts: CodeMirrorEditorPorts | null;
let currentMarkdown: string;
let currentDocument: { documentGeneration: number; contentRevision: number };

function renderHook(): void {
  const options: UseUtoolsAiOptions = {
    settings,
    getEditorPorts: () => currentPorts,
    getMarkdown: () => currentMarkdown,
    getEditorMode: () => "wysiwyg",
    getDocumentSnapshot: () => currentDocument,
    showToast,
    onOpenSettings: vi.fn(),
  };
  function Probe() {
    hook = useUtoolsAi(options);
    return null;
  }
  act(() => root.render(createElement(Probe)));
  mounted = true;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.checkReadiness.mockReturnValue(null);
  showToast = vi.fn();
  currentMarkdown = "hello world";
  currentDocument = { documentGeneration: 1, contentRevision: 0 };
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  if (mounted) act(() => root.unmount());
});

describe("uTools AI suggestion request freshness", () => {
  it("ignores an out-of-order response from a superseded request", async () => {
    const editor = createPorts();
    currentPorts = editor.ports;
    renderHook();

    const first = deferred<{ continuation: string }>();
    const second = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    await act(async () => {
      firstRun = hook.triggerContinuation();
      await vi.dynamicImportSettled();
    });
    await act(async () => {
      secondRun = hook.triggerContinuation();
      await vi.dynamicImportSettled();
    });

    const firstSignal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(true);

    await act(async () => {
      second.resolve({ continuation: "second response" });
      await secondRun;
    });
    expect(editor.showSuggestion).toHaveBeenCalledTimes(1);
    expect(editor.showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("second response");

    await act(async () => {
      first.resolve({ continuation: "first response" });
      await firstRun;
    });
    expect(editor.showSuggestion).toHaveBeenCalledTimes(1);
    expect(editor.showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("second response");
  });

  it("discards a response after the document generation changes", async () => {
    const editor = createPorts();
    currentPorts = editor.ports;
    renderHook();

    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    let run!: Promise<void>;
    await act(async () => {
      run = hook.triggerContinuation();
      await vi.dynamicImportSettled();
    });

    currentDocument = { documentGeneration: 2, contentRevision: 0 };
    editor.selection.documentGeneration = 2;
    editor.selection.contentRevision = 0;

    await act(async () => {
      pending.resolve({ continuation: "stale response" });
      await run;
    });

    expect(editor.showSuggestion).not.toHaveBeenCalled();
  });

  it("discards a grammar response after the content revision changes", async () => {
    const editor = createPorts();
    currentPorts = editor.ports;
    renderHook();

    const pending = deferred<{
      hasEdit: boolean;
      edit: {
        original: string;
        replacement: string;
        utf16From: number;
        utf16To: number;
      };
    }>();
    mocks.fixGrammar.mockReturnValueOnce(pending.promise);
    let run!: Promise<void>;
    await act(async () => {
      run = hook.triggerGrammarFix();
      await vi.dynamicImportSettled();
    });

    currentDocument = { documentGeneration: 1, contentRevision: 1 };
    editor.selection.contentRevision = 1;

    await act(async () => {
      pending.resolve({
        hasEdit: true,
        edit: { original: "hello", replacement: "hi", utf16From: 0, utf16To: 5 },
      });
      await run;
    });

    expect(editor.showSuggestion).not.toHaveBeenCalled();
  });

  it("cancels the active request on unmount and drops its late response", async () => {
    const editor = createPorts();
    currentPorts = editor.ports;
    renderHook();

    const pending = deferred<{ continuation: string }>();
    mocks.continueWriting.mockReturnValueOnce(pending.promise);
    let run!: Promise<void>;
    await act(async () => {
      run = hook.triggerContinuation();
      await vi.dynamicImportSettled();
    });
    const signal = mocks.continueWriting.mock.calls[0]?.[2]?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    act(() => root.unmount());
    mounted = false;
    expect(signal.aborted).toBe(true);

    await act(async () => {
      pending.resolve({ continuation: "too late" });
      await run;
    });
    expect(editor.showSuggestion).not.toHaveBeenCalled();
  });
});
