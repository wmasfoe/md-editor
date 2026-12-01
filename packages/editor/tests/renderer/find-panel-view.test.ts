// @vitest-environment jsdom
/**
 * INKPOINT-K 回归：`openViewFind` / `openViewReplace` 必须把**真实 `EditorView`**
 * 交给 `openSearchPanel`。
 *
 * 线上缺陷（inkpoint@0.22.4）：两个函数把 `RendererViewAdapter` 直接 `as` 成
 * `EditorView`。第一次打开面板只用到 `state` / `dispatch`，看起来正常；面板已打开时
 * 再按一次 Mod-F 会走 `getPanel(view)` → `view.plugin(...)`，抛
 * `t.plugin is not a function`，并在 keydown 捕获阶段冒成未捕获 rejection。
 * 替换命令则因为适配器没有 `dom`，`.cm-replace-row` 永远停在折叠态。
 *
 * 适配器是控制器的窄接口（`state` / `dispatch` / `editorView`…），不等于 `EditorView`：
 * 这里锁住「面板已打开时重复打开」与「替换行必须展开」两条不变量。
 */
import { search } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openViewFind, openViewReplace } from "../../src/renderer/controller/view-operations.ts";
import type { RendererViewAdapter } from "../../src/renderer/types.ts";
import { DomRendererViewAdapter } from "../../src/renderer/view-adapter.ts";
import { createLiquidSearchPanel } from "../../src/wysiwyg/view/search-panel.ts";

beforeAll(() => {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
});

const parents: HTMLDivElement[] = [];

afterAll(() => {
  for (const parent of parents) {
    parent.remove();
  }
  parents.length = 0;
});

/** 与生产根扩展一致：同一份 `search()` 配置挂载 liquid 面板。 */
function mountAdapter(): { readonly adapter: DomRendererViewAdapter } {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  parents.push(parent);
  const state = EditorState.create({
    doc: "alpha\n\nbeta\n\nalpha again",
    extensions: [search({ top: true, createPanel: createLiquidSearchPanel })],
  });
  const adapter = new DomRendererViewAdapter({
    state,
    parent,
    onCompositionStart: () => {},
    onCompositionEnd: () => {},
  });
  return { adapter };
}

describe("查找面板绑定真实 EditorView", () => {
  it("面板已打开时再次查找不抛错，仍返回 true", () => {
    const { adapter } = mountAdapter();
    try {
      expect(openViewFind(adapter)).toBe(true);
      // 缺陷版本在这里抛 `view.plugin is not a function`。
      expect(openViewFind(adapter)).toBe(true);
    } finally {
      adapter.destroy();
    }
  });

  it("替换命令展开替换行", () => {
    const { adapter } = mountAdapter();
    try {
      expect(openViewReplace(adapter)).toBe(true);
      const row = adapter.editorView.dom.querySelector<HTMLElement>(".cm-replace-row");
      expect(row).not.toBeNull();
      expect(row?.style.display).toBe("flex");
    } finally {
      adapter.destroy();
    }
  });

  it("没有底层视图的适配器直接返回 false，不抛错", () => {
    const adapter = {
      state: EditorState.create({ doc: "x", extensions: [] }),
      dispatch: () => {},
      dispatchTransaction: () => {},
      setState: () => {},
      isComposing: false,
    } as unknown as RendererViewAdapter;

    expect(openViewFind(adapter)).toBe(false);
    expect(openViewReplace(adapter)).toBe(false);
  });
});
