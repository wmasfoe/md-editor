// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";

const katex = vi.hoisted(() => ({
  initialize: vi.fn(),
  renderToString: vi.fn(() => '<span class="katex">rendered math</span>'),
}));
vi.mock("katex", () => {
  katex.initialize();
  return { default: { renderToString: katex.renderToString } };
});

import { getLoadedKatex, loadKatex } from "../src/index.ts";
import { MathBlockWidget, MathInlineWidget } from "../src/math/index.ts";

it("defers KaTeX until a formula mounts and renders every waiting widget", async () => {
  await vi.dynamicImportSettled();
  expect(katex.initialize).not.toHaveBeenCalled();
  expect(getLoadedKatex()).toBeNull();

  const view = new EditorView({ state: EditorState.create(), parent: document.body });
  try {
    const inline = new MathInlineWidget("inline", "x < y", 0).toDOM(view);
    const block = new MathBlockWidget("block", "E = mc^2", 0).toDOM(view);
    view.dom.append(inline, block);

    expect(inline.querySelector(".cm-md-math-loading")?.textContent).toBe("x < y");
    expect(block.querySelector(".cm-md-math-loading")?.textContent).toBe("E = mc^2");
    await loadKatex();
    await vi.dynamicImportSettled();

    expect(katex.initialize).toHaveBeenCalledOnce();
    expect(katex.renderToString).toHaveBeenCalledTimes(2);
    expect(inline.querySelector(".katex")).not.toBeNull();
    expect(block.querySelector(".katex")).not.toBeNull();
  } finally {
    view.destroy();
  }
});
