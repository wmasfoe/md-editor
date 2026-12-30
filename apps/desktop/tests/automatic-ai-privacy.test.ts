// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AiModule from "@md-editor/ai";

const mocks = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  const initialSnapshot = {
    markdown: "This document is long enough to be eligible for background document distillation.",
    filePath: "/notes/current.md",
    mode: "wysiwyg",
    documentGeneration: 1,
  };
  return {
    listeners,
    settings: null as unknown,
    exposePorts: null as null | ((ports: unknown) => void),
    initialSnapshot,
    snapshot: { ...initialSnapshot },
    predict: vi.fn(),
    distill: vi.fn(),
    abort: vi.fn(),
    getOrExtract: vi.fn(() => ({})),
  };
});

vi.mock(import("@md-editor/app-ui"), async (importOriginal) => ({
  ...(await importOriginal()),
  // 保留真实导出（如 mergedBuiltInKeymaps）：只覆盖本用例需要的组件与端口。
  AppEditor: (props: { onRendererPortsChange: (ports: unknown) => void }) => {
    mocks.exposePorts = props.onRendererPortsChange;
    return null;
  },
  resolveCodeFontStack: () => "monospace",
  resolveProseFontStack: () => "serif",

  useMarkdownLintEngine: () => ({ lint: () => ({}) }),
}));
vi.mock(import("@md-editor/i18n"), async (importOriginal) => ({
  ...(await importOriginal()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@md-editor/syntax-plugins", () => ({
  containerDirectivePlugin: { id: "container" },
  highlightPlugin: { id: "highlight" },
  mathPlugin: { id: "math" },
  mermaidPlugin: { id: "mermaid" },
}));
vi.mock("@md-editor/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof AiModule>();
  return { ...actual, shouldSkipAutoGec: () => false };
});
vi.mock("../src/app/ai/desktop-ai-service", () => ({
  desktopAiService: {
    predictUnifiedEdit: mocks.predict,
    scheduleDistillation: mocks.distill,
    abort: mocks.abort,
    documentContext: { getOrExtract: mocks.getOrExtract },
  },
}));
vi.mock("../src/app/runtime/editor-runtime", () => ({
  mdxComponents: { getByComponentName: () => undefined, list: () => [] },
  runtime: {
    document: {
      getSnapshot: () => mocks.snapshot,
      subscribeTransitions: (listener: (event: unknown) => void) => {
        mocks.listeners.add(listener);
        return () => mocks.listeners.delete(listener);
      },
    },
  },
}));
vi.mock("../src/app/settings-context", () => ({
  useAppSettings: () => ({ settings: mocks.settings }),
}));
vi.mock("../src/app/document-store", () => ({ useDocumentSnapshot: () => mocks.snapshot }));
vi.mock("../src/app/context/DesktopEditorActionsContext", () => ({
  useDesktopEditorActions: () => ({
    openWysiwygLink: vi.fn(),
    dispatchCommand: vi.fn(),
    prepareWorkspaceImageRefresh: vi.fn(),
  }),
}));
vi.mock("../src/lib/markdown-preview", () => ({ resolvePreviewImageSrc: vi.fn() }));
vi.mock("../src/app/events/drop-image-listener", () => ({ bindDropImageListener: () => () => {} }));
vi.mock("../src/app/events/paste-image-listener", () => ({
  bindPasteImageListener: () => () => {},
}));
vi.mock("../src/app/stores/confirmation-store", () => ({
  useConfirmationStore: { getState: vi.fn() },
}));

import { DesktopCodeMirrorEditor } from "../src/components/DesktopCodeMirrorEditor";
import * as aiRequests from "../src/app/ai/desktop-ai-requests";
import { APP_SETTINGS_CHANGED_EVENT } from "../src/app/settings/app-settings";

interface MakeSettingsOptions {
  readonly backgroundProcessing: boolean;
  readonly cloud?: boolean;
  readonly local?: boolean;
  readonly localStatus?: "available" | "not-downloaded";
  readonly cloudModel?: string;
  readonly cloudConsent?: AiModule.AiStyleCloudConsent | null;
}

function makeSettings({
  backgroundProcessing,
  cloud = true,
  local = false,
  localStatus = local ? "available" : "not-downloaded",
  cloudModel = "gpt-4.1-mini",
  cloudConsent = null,
}: MakeSettingsOptions) {
  return {
    ai: {
      enabled: cloud || local,
      cloudEnabled: cloud,
      settingsVersion: 2,
      provider: "openai",
      features: { editing: true, continuation: true, backgroundProcessing },
      endpoints: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          model: cloudModel,
          apiKey: "sk-test",
        },
        anthropic: {
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant",
        },
        google: {
          baseUrl: "https://generativelanguage.googleapis.com",
          model: "gemini-2.5-flash",
          apiKey: "AIza",
        },
      },
      styleLearning: { enabled: false, autoRelink: false, cloudConsent },
      localModel: {
        enabled: local,
        modelId: "md-editor-writer-standard",
        version: local ? "v1.0.0" : null,
        latestVersion: null,
        hasUpdate: false,
        status: localStatus,
        downloadedBytes: 0,
        totalBytes: 0,
        error: null,
      },
    },
    shortcuts: [],
    assetsDirectory: "assets",
    plugins: { enabled: {} },
    editor: {
      wysiwygFontSize: 16,
      proseFontFamily: "serif",
      codeFontFamily: "monospace",
    },
  };
}

const ports = {
  setKeymaps: vi.fn(),
  dismissSuggestion: vi.fn(),
  getSuggestion: vi.fn(() => null),
  getSelectionSnapshot: vi.fn(() => ({ from: 40, to: 40, head: 40 })),
  showSuggestion: vi.fn(),
};

let root: Root;

async function render(options: MakeSettingsOptions) {
  await renderSettings(makeSettings(options));
}

async function renderSettings(settings: unknown) {
  mocks.settings = settings;
  act(() => root.render(createElement(DesktopCodeMirrorEditor, { showToast: () => {} })));
  await act(async () => vi.dynamicImportSettled());
}

function publishTransition(transition: unknown) {
  act(() => {
    for (const listener of mocks.listeners) {
      listener({ transition });
    }
  });
}

function typeInEditor() {
  publishTransition({ kind: "content", origin: { kind: "renderer" } });
}

function continuationDecision(text: string) {
  return { action: "continuation", items: [{ action: "continuation", text }] };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mocks.listeners.clear();
  mocks.exposePorts = null;
  Object.assign(mocks.snapshot, mocks.initialSnapshot);
  vi.clearAllMocks();
  mocks.distill.mockReturnValue(new Promise(() => {}));
  mocks.predict.mockReset().mockReturnValue(new Promise(() => {}));
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("desktop automatic AI privacy switch", () => {
  it("does not load automation without AI settings and resumes with explicit opt-in", async () => {
    const load = vi.spyOn(aiRequests, "loadAutomaticAiModules");
    const configured = makeSettings({ backgroundProcessing: true });
    await renderSettings({ ...configured, ai: undefined });
    act(() => mocks.exposePorts?.(ports));
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(load).not.toHaveBeenCalled();
    expect(mocks.predict).not.toHaveBeenCalled();
    expect(mocks.distill).not.toHaveBeenCalled();
    await renderSettings(configured);
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).toHaveBeenCalledOnce();
  });

  const grant: AiModule.AiStyleCloudConsent = {
    provider: "openai",
    origin: "https://api.openai.com",
    grantedAt: "2026-12-29T07:00:00.000Z",
  };

  it.each([
    { change: "revocation", before: grant, after: null },
    { change: "first grant", before: null, after: grant },
  ])(
    "aborts only automatic work on a consent $change before React updates",
    async ({ before, after }) => {
      const pending = Promise.withResolvers<unknown>();
      mocks.predict.mockReturnValueOnce(pending.promise);
      const settings = makeSettings({ backgroundProcessing: true, cloudConsent: before });
      await renderSettings(settings);
      act(() => mocks.exposePorts?.(ports));
      typeInEditor();
      await act(async () => vi.advanceTimersByTimeAsync(600));
      const signal = mocks.predict.mock.calls[0]?.[2].signal as AbortSignal;
      expect(signal.aborted).toBe(false);
      mocks.abort.mockClear();
      const updated = makeSettings({ backgroundProcessing: true, cloudConsent: after });
      act(() =>
        window.dispatchEvent(new CustomEvent(APP_SETTINGS_CHANGED_EVENT, { detail: updated })),
      );
      expect(signal.aborted).toBe(true);
      expect(mocks.abort).not.toHaveBeenCalled();
      await act(async () => pending.resolve(continuationDecision("stale authorization")));
      expect(ports.showSuggestion).not.toHaveBeenCalled();
    },
  );

  it("retries a rejected load once and starts automatic work after recovery", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi
      .spyOn(aiRequests, "loadAutomaticAiModules")
      .mockRejectedValueOnce(new Error("temporary chunk failure"));
    await render({ backgroundProcessing: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(mocks.listeners.size).toBe(0);

    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => vi.dynamicImportSettled());
    expect(load).toHaveBeenCalledTimes(2);
    expect(mocks.listeners.size).toBe(1);
    act(() => mocks.exposePorts?.(ports));
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).toHaveBeenCalledTimes(1);
  });

  it("stops retrying a persistent failure until every engine is turned off and back on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi
      .spyOn(aiRequests, "loadAutomaticAiModules")
      .mockRejectedValueOnce(new Error("missing chunk"))
      .mockRejectedValueOnce(new Error("still missing"));
    await render({ backgroundProcessing: true });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(load).toHaveBeenCalledTimes(2);
    expect(mocks.listeners.size).toBe(0);

    await render({ backgroundProcessing: true, cloud: false, local: false });
    await render({ backgroundProcessing: true });
    expect(load).toHaveBeenCalledTimes(3);
    expect(mocks.listeners.size).toBe(1);
  });

  it.each(["disable", "unmount"])("ignores modules that resolve after %s", async (action) => {
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof aiRequests.loadAutomaticAiModules>>>();
    const modules = await aiRequests.loadAutomaticAiModules();
    vi.spyOn(aiRequests, "loadAutomaticAiModules").mockReturnValueOnce(pending.promise);
    await render({ backgroundProcessing: true });
    if (action === "disable") {
      await render({ backgroundProcessing: true, cloud: false, local: false });
    } else {
      act(() => root.render(null));
    }
    await act(async () => pending.resolve(modules));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.listeners.size).toBe(0);
    expect(mocks.distill).not.toHaveBeenCalled();
    expect(mocks.predict).not.toHaveBeenCalled();
  });

  it("aborts the old prediction when the model changes and accepts the next prediction", async () => {
    const stale = Promise.withResolvers<unknown>();
    mocks.predict
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(continuationDecision("new model"));
    await render({ backgroundProcessing: true });
    act(() => mocks.exposePorts?.(ports));
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).toHaveBeenCalledTimes(1);
    await render({ backgroundProcessing: true, cloudModel: "another-model" });
    expect(mocks.predict.mock.calls[0]?.[2].signal.aborted).toBe(true);
    await act(async () => stale.resolve(continuationDecision("old model")));
    expect(ports.showSuggestion).not.toHaveBeenCalled();
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(ports.showSuggestion).toHaveBeenCalledOnce();
    expect(ports.showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("new model");
  });

  it("I-5: renderer input immediately aborts prediction and restarts the debounce", async () => {
    const stale = Promise.withResolvers<unknown>();
    mocks.predict
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(continuationDecision("latest input"));
    await render({ backgroundProcessing: true });
    act(() => mocks.exposePorts?.(ports));
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    const signal = mocks.predict.mock.calls[0]?.[2].signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    publishTransition({ kind: "content", origin: { kind: "command" } });
    expect(signal.aborted).toBe(false);
    typeInEditor();
    expect(signal.aborted).toBe(true);
    expect(mocks.abort).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(200));
    mocks.snapshot.markdown = `New input. ${mocks.initialSnapshot.markdown}`;
    typeInEditor();

    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(mocks.predict).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(199));
    expect(mocks.predict).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.predict).toHaveBeenCalledTimes(2);
    expect(mocks.predict.mock.calls[1]?.[1].before).toBe(mocks.snapshot.markdown.slice(0, 40));
    expect(ports.showSuggestion).toHaveBeenCalledOnce();
    expect(ports.showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("latest input");

    await act(async () => stale.resolve(continuationDecision("superseded input")));
    expect(ports.showSuggestion).toHaveBeenCalledOnce();

    await act(async () => vi.advanceTimersByTimeAsync(7_399));
    expect(mocks.distill).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.distill).toHaveBeenCalledOnce();
    expect(mocks.distill).toHaveBeenCalledWith(
      mocks.snapshot.filePath,
      mocks.snapshot.markdown,
      expect.any(Object),
    );
  });

  const editorTransitions = [
    { kind: "mode", snapshot: { mode: "source" } },
    {
      kind: "document-replace",
      snapshot: { filePath: "/notes/next.md", documentGeneration: 2 },
    },
  ];

  it.each(editorTransitions)(
    "I-6: $kind immediately aborts prediction and discards its late response",
    async ({ kind, snapshot }) => {
      const stale = Promise.withResolvers<unknown>();
      mocks.predict
        .mockReturnValueOnce(stale.promise)
        .mockResolvedValueOnce(continuationDecision("current editor"));
      await render({ backgroundProcessing: true });
      act(() => mocks.exposePorts?.(ports));
      typeInEditor();
      await act(async () => vi.advanceTimersByTimeAsync(600));
      const signal = mocks.predict.mock.calls[0]?.[2].signal as AbortSignal;
      expect(signal.aborted).toBe(false);

      // Keep the same text to exercise cancellation independently of the text comparison.
      Object.assign(mocks.snapshot, snapshot);
      publishTransition({ kind });
      expect(signal.aborted).toBe(true);
      expect(mocks.abort.mock.calls).toEqual([[undefined, "distill"]]);
      await act(async () => stale.resolve(continuationDecision("stale editor")));
      expect(ports.showSuggestion).not.toHaveBeenCalled();
      expect(mocks.predict).toHaveBeenCalledOnce();

      typeInEditor();
      await act(async () => vi.advanceTimersByTimeAsync(600));
      expect(mocks.predict).toHaveBeenCalledTimes(2);
      expect(mocks.predict.mock.calls[1]?.[1]).toMatchObject({
        mode: mocks.snapshot.mode,
        document: { filePath: mocks.snapshot.filePath },
      });
      expect(ports.showSuggestion).toHaveBeenCalledOnce();
      expect(ports.showSuggestion.mock.calls[0]?.[0].items[0].text).toBe("current editor");
    },
  );

  it.each(editorTransitions)(
    "I-6: $kind clears queued suggestion and distillation timers",
    async ({ kind, snapshot }) => {
      await render({ backgroundProcessing: true });
      act(() => mocks.exposePorts?.(ports));
      typeInEditor();
      await act(async () => vi.advanceTimersByTimeAsync(300));
      Object.assign(mocks.snapshot, snapshot);
      publishTransition({ kind });

      await act(async () => vi.advanceTimersByTimeAsync(8_000));
      expect(mocks.predict).not.toHaveBeenCalled();
      expect(ports.showSuggestion).not.toHaveBeenCalled();
      const warmDistillation = [
        mocks.snapshot.filePath,
        mocks.snapshot.markdown,
        expect.any(Object),
      ];
      expect(mocks.distill.mock.calls).toEqual(
        kind === "document-replace" ? [warmDistillation] : [],
      );
    },
  );

  it("does not register or start background work while disabled", async () => {
    await render({ backgroundProcessing: false, cloud: false, local: false });
    expect(mocks.listeners.size).toBe(0);
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.getOrExtract).not.toHaveBeenCalled();
    expect(mocks.distill).not.toHaveBeenCalled();
    expect(mocks.predict).not.toHaveBeenCalled();
  });

  it("only schedules distillation and suggestions after explicit opt-in", async () => {
    await render({ backgroundProcessing: false });
    act(() => mocks.exposePorts?.(ports));
    await render({ backgroundProcessing: true });
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).toHaveBeenCalledTimes(1);
    expect(mocks.distill).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(7_400));
    expect(mocks.distill).toHaveBeenCalledTimes(1);
  });

  it("runs local distillation without background-processing opt-in, but keeps automatic suggestions gated", async () => {
    await render({
      backgroundProcessing: false,
      cloud: false,
      local: true,
      localStatus: "available",
    });
    act(() => mocks.exposePorts?.(ports));
    expect(mocks.listeners.size).toBe(1);
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(7_400));
    expect(mocks.distill).toHaveBeenCalledTimes(1);
  });

  it("cancels timers and aborts requests when opted out", async () => {
    await render({ backgroundProcessing: true });
    act(() => mocks.exposePorts?.(ports));
    typeInEditor();
    mocks.abort.mockClear();
    await render({ backgroundProcessing: false });
    expect(mocks.abort).toHaveBeenCalledWith(undefined, "distill");
    expect(mocks.abort).toHaveBeenCalledWith();
    expect(mocks.listeners.size).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(mocks.distill).not.toHaveBeenCalled();
    expect(mocks.predict).not.toHaveBeenCalled();
  });

  it("aborts in-flight work and discards a late suggestion after opt-out", async () => {
    let resolvePrediction!: (value: unknown) => void;
    mocks.predict.mockReturnValue(
      new Promise((resolve) => {
        resolvePrediction = resolve;
      }),
    );
    await render({ backgroundProcessing: true });
    act(() => mocks.exposePorts?.(ports));
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(mocks.distill).toHaveBeenCalledTimes(1);
    typeInEditor();
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(mocks.predict).toHaveBeenCalledTimes(1);
    const signal = mocks.predict.mock.calls[0]?.[2]?.signal as AbortSignal;
    mocks.abort.mockClear();
    await render({ backgroundProcessing: false });
    expect(signal.aborted).toBe(true);
    expect(mocks.abort).toHaveBeenCalledWith(undefined, "distill");
    expect(mocks.abort).toHaveBeenCalledWith();
    await act(async () => {
      resolvePrediction(continuationDecision("late"));
      await Promise.resolve();
    });
    expect(ports.showSuggestion).not.toHaveBeenCalled();
  });
});
