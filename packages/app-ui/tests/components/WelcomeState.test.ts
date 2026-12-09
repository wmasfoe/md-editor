// @vitest-environment jsdom
/**
 * @file WelcomeState.test.ts
 * @description 欢迎页品牌词标、操作按钮、快捷键徽章与最近文件列表契约。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@md-editor/i18n";
import { WelcomeState } from "../../src/components/WelcomeState";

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

describe("WelcomeState", () => {
  it("renders Inkpoint wordmark with #welcome-title, action buttons and recent files", () => {
    const onNewDocument = vi.fn();
    const onOpenDocument = vi.fn();
    const onOpenFolder = vi.fn();
    const onOpenRecent = vi.fn();

    act(() =>
      root.render(
        createElement(WelcomeState, {
          recentFiles: [{ name: "notes.md", path: "/docs/notes.md", lastOpenedAt: 1000 }],
          onNewDocument,
          onOpenDocument,
          onOpenFolder,
          onOpenRecent,
        }),
      ),
    );

    const title = container.querySelector("#welcome-title");
    expect(title).not.toBeNull();
    expect(title?.textContent).toBe("Inkpoint");

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons[0]?.textContent).toBe("新建文档");
    expect(buttons[1]?.querySelector("kbd")).not.toBeNull();
    expect(buttons[2]?.querySelector("kbd")).not.toBeNull();

    act(() => buttons[0]!.click());
    expect(onNewDocument).toHaveBeenCalledOnce();

    act(() => buttons[3]!.click());
    expect(onOpenRecent).toHaveBeenCalledWith("/docs/notes.md");
  });
});
