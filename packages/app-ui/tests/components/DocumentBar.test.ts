// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage, configureI18n, t } from "@md-editor/i18n";
import { DocumentBar } from "../../src/components/DocumentBar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(async () => {
  configureI18n({ syncDocumentLang: false });
  await changeLanguage("zh");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
});

async function renderBar(props: {
  readonly hasActiveDocument: boolean;
  readonly mode: "wysiwyg" | "source";
  readonly variant?: "bar" | "dock";
  readonly onChangeMode?: (mode: "wysiwyg" | "source") => void;
  readonly onOpenSettings?: () => void;
}) {
  await act(async () =>
    root!.render(
      createElement(DocumentBar, {
        hasActiveDocument: props.hasActiveDocument,
        mode: props.mode,
        variant: props.variant,
        onChangeMode: props.onChangeMode ?? vi.fn(),
        onOpenSettings: props.onOpenSettings ?? vi.fn(),
      }),
    ),
  );
  return container!;
}

describe("DocumentBar", () => {
  it("dock 变体渲染底部对称悬浮无边框原生图标按钮（无 ink-glass-orb 与 border-t 实线）", async () => {
    const onChangeMode = vi.fn();
    const onOpenSettings = vi.fn();
    const dom = await renderBar({
      hasActiveDocument: true,
      mode: "wysiwyg",
      variant: "dock",
      onChangeMode,
      onOpenSettings,
    });

    const dock = dom.firstElementChild as HTMLElement;
    expect(dock.tagName).toBe("DIV");
    expect(dock.className).toContain("pointer-events-none");
    expect(dock.className).toContain("inset-x-3");
    expect(dock.className).toContain("bottom-3");
    expect(dock.className).not.toContain("border-t");

    const modeBtn = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("editor.documentBar.switchToSource")}"]`,
    )!;
    const settingsBtn = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("editor.documentBar.openSettings")}"]`,
    )!;

    expect(modeBtn.className).not.toContain("ink-glass-orb");
    expect(modeBtn.className).toContain("pointer-events-auto");
    expect(modeBtn.className).toContain("border-0");
    expect(modeBtn.className).toContain("rounded-lg");
    expect(modeBtn.className).toContain("size-7");
    expect(modeBtn.className).toContain("bg-transparent");
    // 只读体检 #7：动作名按钮不携带 `aria-pressed`，避免「name=切换到源码 + pressed」自相矛盾。
    expect(modeBtn.hasAttribute("aria-pressed")).toBe(false);
    expect(modeBtn.getAttribute("data-active")).toBeNull();

    expect(settingsBtn.className).not.toContain("ink-glass-orb");
    expect(settingsBtn.className).toContain("pointer-events-auto");
    expect(settingsBtn.className).toContain("border-0");
    expect(settingsBtn.className).toContain("rounded-lg");
    expect(settingsBtn.className).toContain("size-7");
    expect(settingsBtn.className).toContain("bg-transparent");

    await act(async () => modeBtn.click());
    expect(onChangeMode).toHaveBeenCalledWith("source");

    await act(async () => settingsBtn.click());
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("源码模式下左下无边框按钮携带 data-active='true' 与 --theme-primary-soft 柔底高亮（且不带 aria-pressed）", async () => {
    const dom = await renderBar({
      hasActiveDocument: true,
      mode: "source",
      variant: "dock",
    });

    const modeBtn = dom.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("editor.documentBar.switchToWysiwyg")}"]`,
    )!;
    expect(modeBtn.className).not.toContain("ink-glass-orb");
    expect(modeBtn.className).toContain("border-0");
    expect(modeBtn.className).toContain("rounded-lg");
    expect(modeBtn.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(modeBtn.className).toContain("text-[var(--theme-primary)]");
    expect(modeBtn.hasAttribute("aria-pressed")).toBe(false);
    expect(modeBtn.getAttribute("aria-label")).toBe(t("editor.documentBar.switchToWysiwyg"));
    expect(modeBtn.getAttribute("data-active")).toBe("true");
  });

  it("模式切换按钮的可访问名随动作翻转，且从不与 pressed 状态并存（只读体检 #7）", async () => {
    const dom = await renderBar({ hasActiveDocument: true, mode: "wysiwyg", variant: "dock" });
    const wysiwygButton = dom.querySelector<HTMLButtonElement>("button")!;
    expect(wysiwygButton.getAttribute("aria-label")).toBe(t("editor.documentBar.switchToSource"));
    expect(wysiwygButton.getAttribute("aria-pressed")).toBeNull();

    await act(async () =>
      root!.render(
        createElement(DocumentBar, {
          hasActiveDocument: true,
          mode: "source",
          variant: "dock",
          onChangeMode: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      ),
    );
    const sourceButton = dom.querySelector<HTMLButtonElement>("button")!;
    expect(sourceButton.getAttribute("aria-label")).toBe(t("editor.documentBar.switchToWysiwyg"));
    expect(sourceButton.getAttribute("aria-pressed")).toBeNull();
  });

  it("无活动文档时只渲染设置图标钮，且 bar 变体兼容 Web 侧栏", async () => {
    const dom = await renderBar({
      hasActiveDocument: false,
      mode: "wysiwyg",
    });

    const header = dom.querySelector("header")!;
    expect(header.className).toContain("border-t");
    expect(header.className).toContain("border-[var(--theme-hairline)]");
    expect(dom.querySelectorAll("button")).toHaveLength(1);
    expect(
      dom.querySelector(`button[aria-label="${t("editor.documentBar.openSettings")}"]`),
    ).not.toBeNull();
  });
});
