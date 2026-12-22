// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { EditorSettingsPanel } from "../../src/components/settings/EditorSettingsPanel";
import { PluginSettingsPanel } from "../../src/components/settings/PluginSettingsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("EditorSettingsPanel grouping", () => {
  it("merges lint into Display & Checks and shows assets directory directly", () => {
    act(() =>
      root.render(
        createElement(EditorSettingsPanel, {
          fontSize: { value: 17, onChange: vi.fn() },
          showLineNumbers: { checked: false, onChange: vi.fn() },
          showInlineStyleMarkers: { checked: false, onChange: vi.fn() },
          enableMarkdownLint: { checked: true, onChange: vi.fn() },
          operationSound: { checked: true, onChange: vi.fn() },
          assetsDirectory: { value: "./assets", onChange: vi.fn() },
        }),
      ),
    );
    const headings = [...container.querySelectorAll("h2")].map((heading) => heading.textContent);
    expect(headings).toContain("显示与检查");
    expect(headings).not.toContain("显示");
    expect(headings).not.toContain("规范检查");
    const displaySection = container.querySelector(
      "section[aria-labelledby='editor-display-title']",
    )!;
    expect(displaySection.textContent).toContain("显示代码块行号");
    expect(displaySection.textContent).toContain("显示行内格式标记");
    expect(displaySection.textContent).toContain("Markdown 实时规范检查");
    // 图片资源目录直显（不是折叠隐藏）
    expect(container.querySelector("#editor-assets-directory-input")).not.toBeNull();
    const assetsSection = container.querySelector(
      "section[aria-labelledby='editor-assets-title']",
    )!;
    expect(assetsSection.className).not.toContain("ink-disclosure");
    const input = container.querySelector<HTMLInputElement>("#editor-assets-directory-input")!;
    expect(input.value).toBe("./assets");
    expect(input.closest("[inert]")).toBeNull();
  });
});

describe("PluginSettingsPanel cards", () => {
  it("renders four direct cards without official badge/tags/placeholder and exposes accessible switches", () => {
    const onToggle = vi.fn();
    act(() =>
      root.render(
        createElement(PluginSettingsPanel, {
          plugins: {
            enabled: {
              "markdown.highlight": true,
              "markdown.math": true,
              "markdown.mermaid": false,
              "markdown.directive": true,
            },
          },
          onTogglePlugin: onToggle,
        }),
      ),
    );

    const cards = [...container.querySelectorAll("[data-plugin-card]")];
    expect(cards.map((card) => card.getAttribute("data-plugin-card"))).toEqual([
      "markdown.highlight",
      "markdown.math",
      "markdown.mermaid",
      "markdown.directive",
    ]);
    expect(container.textContent).not.toContain("官方");
    expect(container.textContent).not.toContain("敬请期待");
    expect(container.textContent).not.toContain("正在持续研发");
    expect(container.querySelector("[data-testid='builtin-plugin-cards']")).not.toBeNull();
    expect(
      container.querySelector("[data-plugin-card='markdown.directive']")?.textContent,
    ).toContain("提示卡片");
    for (const card of cards) {
      expect(card.querySelectorAll("[data-plugin-example]")).toHaveLength(1);
    }
    expect(container.querySelector("[data-plugin-example='markdown.directive']")?.textContent).toBe(
      ":::info",
    );
    expect(container.querySelector("[data-plugin-example='markdown.math']")?.textContent).toBe(
      "$E=mc^2$",
    );

    const switches = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
    expect(switches).toHaveLength(4);
    for (const button of switches) {
      expect(button.type).toBe("button");
      expect(button.getAttribute("aria-checked")).toMatch(/^(true|false)$/u);
      expect(button.getAttribute("aria-label")).toContain("切换");
    }
    const mermaid = switches.find((button) =>
      button.getAttribute("data-testid")?.includes("markdown.mermaid"),
    )!;
    expect(mermaid.getAttribute("aria-checked")).toBe("false");
    act(() => mermaid.click());
    expect(onToggle).toHaveBeenCalledWith("markdown.mermaid", true);
  });

  it("does not render any coming-soon placeholder when no children are provided (Web/uTools)", () => {
    act(() =>
      root.render(
        createElement(PluginSettingsPanel, {
          plugins: { enabled: {} },
          onTogglePlugin: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("更多插件");
    expect(container.textContent).not.toContain("敬请期待");
    expect(container.querySelectorAll("[data-plugin-card]")).toHaveLength(4);
  });
});
