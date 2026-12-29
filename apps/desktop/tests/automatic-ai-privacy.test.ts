// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AiModule from "@md-editor/ai";

const mocks = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>();
  return {
    listeners,
    settings: null as unknown,
    exposePorts: null as null | ((ports: unknown) => void),
    snapshot: {
      markdown: "This document is long enough to be eligible for background document distillation.",
      filePath: "/notes/current.md",
      mode: "wysiwyg",
    },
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
vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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

interface MakeSettingsOptions {
  readonly backgroundProcessing: boolean;
  readonly cloud?: boolean;
  readonly local?: boolean;
  readonly localStatus?: "available" | "not-downloaded";
}

function makeSettings({
  backgroundProcessing,
  cloud = true,
  local = false,
  localStatus = local ? "available" : "not-downloaded",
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
          model: "gpt-4.1-mini",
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
      styleLearning: { enabled: false, autoRelink: false, cloudConsent: null },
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
  mocks.settings = makeSettings(options);
  act(() => root.render(createElement(DesktopCodeMirrorEditor, { showToast: () => {} })));
  await act(async () => vi.dynamicImportSettled());
}

function typeInEditor() {
  act(() => {
    for (const listener of mocks.listeners) {
      listener({ transition: { kind: "content", origin: { kind: "renderer" } } });
    }
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mocks.listeners.clear();
  mocks.exposePorts = null;
  vi.clearAllMocks();
  mocks.distill.mockReturnValue(new Promise(() => {}));
  mocks.predict.mockReturnValue(new Promise(() => {}));
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("desktop automatic AI privacy switch", () => {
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
      resolvePrediction({
        action: "continuation",
        items: [{ action: "continuation", text: "late" }],
      });
      await Promise.resolve();
    });
    expect(ports.showSuggestion).not.toHaveBeenCalled();
  });
});
