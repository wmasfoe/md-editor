// @vitest-environment jsdom
/**
 * @file utools-operation-feedback-host.test.tsx
 * @description uTools 宿主接线：真实 UtoolsApp 采纳成功回调映射续写 → Key soft、修复 → Snap in place。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setOperationSoundEnabled, stopOperationSounds } from "@md-editor/app-ui/sound";
import type { AiSuggestionAcceptedEvent } from "@md-editor/editor";

const mocks = vi.hoisted(() => {
  const settings = {
    fontSize: 16,
    proseFontFamily: "",
    codeFontFamily: "",
    theme: "light" as const,
    lightTheme: "paper-light",
    darkTheme: "charcoal-dark",
    showCodeBlockLineNumbers: false,
    showInlineStyleMarkers: false,
    enableMarkdownLint: false,
    operationSoundEnabled: true,
    language: "zh",
    plugins: { enabled: {} },
    ai: { enabled: false },
    dictation: { enabled: false },
  };
  const snapshot = {
    markdown: "我门今天去公园",
    savedMarkdown: "",
    filePath: null,
    mode: "wysiwyg" as const,
    isDirty: false,
  };
  const fileTree = {
    folder: null,
    folderRef: { current: null },
    handleSelectTreeFile: vi.fn(),
    handleCreateTreeItem: vi.fn(),
    handleRenameTreeItem: vi.fn(),
    handleDeleteTreeNode: vi.fn(),
    handleRefreshFolder: vi.fn(),
    handleOpenFolder: vi.fn(),
    handleOpenFile: vi.fn(),
    setFolder: vi.fn(),
    showDocument: vi.fn(),
    showWorkspace: vi.fn(),
  };
  return {
    settings,
    snapshot,
    fileTree,
    editorProps: null as null | {
      readonly onAiSuggestionAccepted?: (event: AiSuggestionAcceptedEvent) => void;
    },
  };
});

vi.mock("@md-editor/app-ui", () => ({
  AppEditor: (props: {
    readonly onAiSuggestionAccepted?: (event: AiSuggestionAcceptedEvent) => void;
  }) => {
    mocks.editorProps = props;
    return null;
  },
  EditorUiProvider: ({ children }: { readonly children?: unknown }) => children ?? null,
  ensureWebFontsForFontStacks: vi.fn(),
  matchesRuntimeKeymap: () => false,
  OPEN_FOLDER_SHORTCUT: "Mod-Alt-o",
  resolveCodeFontStack: () => "monospace",
  resolveProseFontStack: () => "serif",
}));
vi.mock("@md-editor/app-ui/markdownlint", () => ({ useMarkdownLintEngine: () => undefined }));
vi.mock("@md-editor/core", () => {
  const docState = {
    getSnapshot: () => mocks.snapshot,
    subscribeSnapshot: () => () => {},
    replaceDocument: vi.fn(),
  };
  return {
    createDocumentState: () => docState,
    switchEditorModeSafely: vi.fn(() => ({ ok: true })),
  };
});
vi.mock("../../src/utools/file-access", () => ({
  fileAccess: {
    subscribeLifecycle: () => () => {},
    resolveImage: () => "",
    saveMarkdown: vi.fn(),
    closeDocument: vi.fn(),
    closeWorkspace: vi.fn(),
  },
}));
vi.mock("../../src/utools/use-utools-theme-settings", () => ({
  useUtoolsThemeSettings: () => ({
    settings: mocks.settings,
    settingsRef: { current: mocks.settings },
    isSettingsOpen: false,
    applyTheme: vi.fn(),
    handleOpenSettings: vi.fn(),
    handleCancelSettings: vi.fn(),
    handleSaveSettings: vi.fn(),
    handleUpdateSettings: vi.fn(),
  }),
}));
vi.mock("../../src/utools/use-utools-document-controller", () => ({
  useUtoolsDocumentController: () => ({
    handleSaveDocument: vi.fn(),
    handleNewFile: vi.fn(),
    handleInsertImageFile: vi.fn(),
  }),
}));
vi.mock("../../src/utools/use-utools-file-tree", () => ({
  useUtoolsFileTree: () => mocks.fileTree,
}));
vi.mock("../../src/utools/use-utools-ai", () => ({
  useUtoolsAi: () => ({
    isDisclaimerOpen: false,
    openDisclaimer: vi.fn(),
    closeDisclaimer: vi.fn(),
    handleAcceptDisclaimer: vi.fn(),
    triggerContinuation: vi.fn(),
    triggerGrammarFix: vi.fn(),
  }),
}));
vi.mock("../../src/components/ReferralBanner", () => ({ ReferralBanner: () => null }));
vi.mock("../../src/components/DisclaimerModal", () => ({ DisclaimerModal: () => null }));
vi.mock("../../src/components/SettingsModal", () => ({ SettingsModal: () => null }));
vi.mock("../../src/components/UtoolsFileTree", () => ({ UtoolsFileTree: () => null }));
vi.mock("../../src/components/UtoolsStatusBar", () => ({ UtoolsStatusBar: () => null }));

class FakeAudio {
  static created: FakeAudio[] = [];
  readonly events: string[] = [];
  src = "";
  volume = 1;
  currentTime = 0;
  readyState = 0;

  constructor() {
    FakeAudio.created.push(this);
  }
  addEventListener() {}
  removeEventListener() {}
  play() {
    this.events.push("play");
    return Promise.resolve();
  }
  pause() {
    this.events.push("pause");
  }
  load() {
    this.events.push("load");
  }
  removeAttribute(name: string) {
    this.events.push(`remove:${name}`);
    if (name === "src") this.src = "";
  }
}

import { UtoolsApp } from "../../src/components/UtoolsApp";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  FakeAudio.created = [];
  vi.stubGlobal("Audio", FakeAudio);
  setOperationSoundEnabled(true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  stopOperationSounds();
  setOperationSoundEnabled(false);
  vi.unstubAllGlobals();
});

describe("uTools operation feedback host wiring", () => {
  it("maps accepted continuation and fix suggestions to Key soft and Snap in place", () => {
    act(() => {
      root.render(createElement(UtoolsApp));
    });
    expect(mocks.editorProps?.onAiSuggestionAccepted).toBeTypeOf("function");

    act(() => {
      mocks.editorProps!.onAiSuggestionAccepted!({
        from: 2,
        to: 2,
        text: "续写",
        originalText: "",
      });
    });
    expect(FakeAudio.created).toHaveLength(1);
    expect(FakeAudio.created[0]!.src).toContain("key-soft.wav");

    act(() => {
      mocks.editorProps!.onAiSuggestionAccepted!({
        from: 0,
        to: 2,
        text: "我们",
        originalText: "我门",
        kind: "fix",
      });
    });
    expect(FakeAudio.created).toHaveLength(1);
    expect(FakeAudio.created[0]!.src).toContain("snap-in-place.wav");
    expect(FakeAudio.created[0]!.volume).toBe(0.6);
    expect(FakeAudio.created[0]!.events.filter((event) => event === "play")).toHaveLength(2);
  });
});
