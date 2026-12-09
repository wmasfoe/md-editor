// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage, configureI18n, t } from "@md-editor/i18n";
import { OutlinePanel } from "../../src/components/OutlinePanel";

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

describe("OutlinePanel", () => {
  it("空大纲渲染空态提示", async () => {
    await act(async () =>
      root!.render(createElement(OutlinePanel, { outline: [], onJump: vi.fn() })),
    );
    expect(container!.textContent).toContain(t("editor.outline.empty"));
  });

  it("使用内凹圆角胶囊行、禁用横向滚动条并用主色柔底标注激活项", async () => {
    const onJump = vi.fn();
    await act(async () =>
      root!.render(
        createElement(OutlinePanel, {
          outline: [
            { id: "h1", level: 1, text: "总览标题", line: 1 },
            { id: "h2", level: 2, text: "非常非常长的子标题会被截断", line: 8 },
          ],
          activeId: "h1",
          onJump,
        }),
      ),
    );

    const nav = container!.querySelector("nav")!;
    expect(nav.className).toContain("overflow-x-hidden");
    expect(nav.className).toContain("overflow-y-auto");
    expect(nav.className).toContain("pb-14");

    const buttons = [...nav.querySelectorAll("button")];
    expect(buttons).toHaveLength(2);

    expect(buttons[0]!.className).toContain("h-8");
    expect(buttons[0]!.className).toContain("rounded-lg");
    expect(buttons[0]!.className).toContain("bg-[var(--theme-primary-soft)]");
    expect(buttons[0]!.className).toContain("text-[var(--theme-primary)]");
    expect(buttons[0]!.className).toContain("font-medium");
    expect(buttons[0]!.className).not.toContain("font-[560]");
    expect(buttons[0]!.getAttribute("aria-current")).toBe("location");

    expect(buttons[1]!.className).not.toContain("bg-[var(--theme-primary-soft)]");
    expect(buttons[1]!.querySelector("span")?.className).toContain("truncate");

    await act(async () => buttons[1]!.click());
    expect(onJump).toHaveBeenCalledWith({
      line: 8,
      level: 2,
      text: "非常非常长的子标题会被截断",
    });
  });
});
