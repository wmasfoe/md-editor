// @vitest-environment jsdom
/**
 * @file web-operation-feedback-host.test.tsx
 * @description Web 宿主接线：真实 WebEditor 把采纳成功回调接到操作音效映射；覆盖续写 → Key soft。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setOperationSoundEnabled, stopOperationSounds } from "@md-editor/app-ui/sound";
import type { AiSuggestionAcceptedEvent } from "@md-editor/editor";
import { DEFAULT_WEB_SETTINGS } from "../../src/lib/web-settings";

const captured = vi.hoisted(() => ({
  editorProps: null as null | {
    readonly onAiSuggestionAccepted?: (event: AiSuggestionAcceptedEvent) => void;
  },
}));

vi.mock("@md-editor/app-ui", () => ({
  AppEditor: (props: {
    readonly onAiSuggestionAccepted?: (event: AiSuggestionAcceptedEvent) => void;
  }) => {
    captured.editorProps = props;
    return null;
  },
  ensureWebFontsForFontStacks: vi.fn(),
  resolveCodeFontStack: () => "monospace",
  resolveProseFontStack: () => "serif",
}));
vi.mock("@md-editor/app-ui/markdownlint", () => ({ useMarkdownLintEngine: () => undefined }));
vi.mock("@md-editor/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@md-editor/syntax-plugins", () => ({
  containerDirectivePlugin: { id: "container" },
  highlightPlugin: { id: "highlight" },
  mathPlugin: { id: "math" },
  mermaidPlugin: { id: "mermaid" },
}));
vi.mock("@md-editor/plugin-host/mdx", () => ({ createBuiltInMdxRegistry: () => ({}) }));
vi.mock("@md-editor/mdx-plugins/metadata", () => ({ officialMdxPlugins: [] }));
vi.mock("../../src/lib/web-file-system", () => ({
  webFileSystem: { resolveImageSrc: vi.fn(() => "") },
}));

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

import { WebEditor } from "../../src/components/WebEditor";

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

describe("Web operation feedback host wiring", () => {
  it("maps accepted continuation suggestions to Key soft through the real WebEditor callback", () => {
    act(() => {
      root.render(
        createElement(WebEditor, {
          document: {} as never,
          settings: DEFAULT_WEB_SETTINGS,
        }),
      );
    });
    expect(captured.editorProps?.onAiSuggestionAccepted).toBeTypeOf("function");

    act(() => {
      captured.editorProps!.onAiSuggestionAccepted!({
        from: 2,
        to: 2,
        text: "续写",
        originalText: "",
      });
    });
    expect(FakeAudio.created).toHaveLength(1);
    expect(FakeAudio.created[0]!.src).toContain("key-soft.wav");
    expect(FakeAudio.created[0]!.volume).toBe(0.6);
    expect(FakeAudio.created[0]!.events).toContain("play");
  });
});
