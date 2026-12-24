// @vitest-environment jsdom
/**
 * @file operation-sound-settings-row.test.tsx
 * @description 三端共用的 EditorSettingsPanel 操作音效行：单开关、四语言精确说明、草稿回调。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { EditorSettingsPanel } from "../src/components/settings/EditorSettingsPanel";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function renderPanel(
  checked: boolean,
  onChange: (checked: boolean) => void,
  activationHaptic?: { readonly checked: boolean; readonly onChange: (checked: boolean) => void },
) {
  act(() => {
    root.render(
      createElement(EditorSettingsPanel, {
        fontSize: { value: 17, onChange: vi.fn() },
        showLineNumbers: { checked: false, onChange: vi.fn() },
        showInlineStyleMarkers: { checked: false, onChange: vi.fn() },
        enableMarkdownLint: { checked: true, onChange: vi.fn() },
        operationSound: { checked, onChange },
        activationHaptic,
      }),
    );
  });
}

describe("EditorSettingsPanel operation sound row", () => {
  it("renders exactly one switch row with the required Chinese description and no volume slider", () => {
    const onChange = vi.fn();
    renderPanel(false, onChange);
    const text = container.textContent ?? "";
    expect(text).toContain("操作音效");
    expect(text).toContain("接受 AI 补全、应用 AI 修复或开启 AI 时播放提示音");
    const switches = container.querySelectorAll<HTMLInputElement>(
      'input[data-testid="editor-operation-sound-switch"]',
    );
    expect(switches).toHaveLength(1);
    expect(switches[0]!.checked).toBe(false);
    expect(container.querySelectorAll('input[type="range"]')).toHaveLength(0);
    expect(
      container.querySelectorAll('[data-testid="editor-operation-sound-switch"]'),
    ).toHaveLength(1);
    switches[0]!.click();
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("localizes the row in all four languages", async () => {
    renderPanel(true, vi.fn());
    await act(async () => {
      await changeLanguage("en");
    });
    expect(container.textContent).toContain("Operation sounds");
    expect(container.textContent).toContain(
      "Plays a cue when accepting an AI completion, applying an AI fix, or enabling AI",
    );
    await act(async () => {
      await changeLanguage("zh-Hant");
    });
    expect(container.textContent).toContain("操作音效");
    expect(container.textContent).toContain("接受 AI 補全、套用 AI 修正或開啟 AI 時播放提示音");
    await act(async () => {
      await changeLanguage("ja");
    });
    expect(container.textContent).toContain("操作音");
  });
});

describe("EditorSettingsPanel optional activation haptic row", () => {
  it("is completely hidden when the host does not pass the native activation haptic capability", () => {
    renderPanel(false, vi.fn());
    expect(container.querySelector('[data-testid="editor-activation-haptic-switch"]')).toBeNull();
    expect(container.textContent).not.toContain("开启 AI 时提供触感反馈");
    expect(
      container.querySelectorAll('[data-testid="editor-operation-sound-switch"]'),
    ).toHaveLength(1);
  });

  it("renders beside the operation sound switch with touchpad-only copy and all four languages", async () => {
    const onHapticChange = vi.fn();
    renderPanel(false, vi.fn(), { checked: false, onChange: onHapticChange });
    expect(container.textContent).toContain("开启 AI 时提供触感反馈");
    expect(container.textContent).toContain(
      "本地和云端 AI 都关闭时，用触控板开启其中一项会轻震一次。仅限支持触感的触控板。",
    );
    const switches = container.querySelectorAll<HTMLInputElement>(
      'input[data-testid="editor-activation-haptic-switch"]',
    );
    expect(switches).toHaveLength(1);
    expect(switches[0]!.checked).toBe(false);
    switches[0]!.click();
    expect(onHapticChange).toHaveBeenCalledWith(true);
    // 仍在同一个「提示音」分组卡片中，操作音效行保留。
    expect(switches[0]!.closest("label")?.parentElement).toBe(
      container.querySelector('[data-testid="editor-operation-sound-switch"]')?.closest("label")
        ?.parentElement,
    );

    await act(async () => {
      await changeLanguage("en");
    });
    expect(container.textContent).toContain("Haptic feedback when enabling AI");
    expect(container.textContent).toContain(
      "When both local and cloud AI are off, turning on either with the trackpad gives a light tap. Supported trackpads only.",
    );
    await act(async () => {
      await changeLanguage("zh-Hant");
    });
    expect(container.textContent).toContain("開啟 AI 時提供觸感回饋");
    expect(container.textContent).toContain(
      "本機與雲端 AI 都關閉時，用觸控板開啟其中一項會輕震一次。僅限支援觸感的觸控板。",
    );
    await act(async () => {
      await changeLanguage("ja");
    });
    expect(container.textContent).toContain("AI 有効化時に触覚フィードバックを提供");
    expect(container.textContent).toContain(
      "ローカル AI とクラウド AI の両方がオフのとき、トラックパッドでどちらかをオンにすると、軽い触覚フィードバックが一度返ります。対応しているトラックパッド専用です。",
    );
  });
});
