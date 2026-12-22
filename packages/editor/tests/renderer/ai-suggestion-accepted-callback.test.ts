// @vitest-environment jsdom
/**
 * @file ai-suggestion-accepted-callback.test.ts
 * @description 仅真实写入 AI 建议时触发一次成功回调：无变化/拒绝/撤销重做/放弃均静默。
 */
import { createDocumentState } from "@md-editor/core";
import { redo } from "@codemirror/commands";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCodeMirrorRendererWithFactory } from "../../src/testing.ts";
import { DomRendererViewAdapter } from "../../src/renderer/view-adapter.ts";
import {
  aiSuggestionAcceptedAnnotation,
  type AiSuggestionAcceptedEvent,
} from "../../src/wysiwyg/view/suggestion-model.ts";

beforeAll(() => {
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  }
});

const mounted: Array<{ destroy(): void; parent: HTMLElement }> = [];
afterEach(() => {
  for (const item of mounted.splice(0)) {
    try {
      item.destroy();
    } catch {
      // ignore
    }
    item.parent.remove();
  }
});

function mount(markdown: string) {
  const documentState = createDocumentState({ markdown });
  const parent = document.createElement("div");
  document.body.append(parent);
  const accepted: AiSuggestionAcceptedEvent[] = [];
  let adapter: DomRendererViewAdapter | null = null;
  const renderer = createCodeMirrorRendererWithFactory(
    {
      parent,
      initialSnapshot: documentState.getSnapshot(),
      onEditorChange(change) {
        documentState.applyEditorChange(change.markdown, change.origin);
      },
      onQueuedExternalEditReady() {},
      onQueuedExternalEditCancelled() {},
      onAiSuggestionAccepted(event) {
        accepted.push(event);
      },
    },
    (input) => {
      adapter = new DomRendererViewAdapter(input);
      return adapter;
    },
  );
  mounted.push({
    destroy: () => renderer.destroy(),
    parent,
  });
  return {
    renderer,
    documentState,
    accepted,
    text: () => documentState.getSnapshot().markdown,
    view: () => adapter!.editorView!,
  };
}

describe("onAiSuggestionAccepted success callback", () => {
  it("fires once per actual write for fix and completion, with correct ranges", () => {
    const env = mount("我门今天去公园");
    env.renderer.showSuggestion({
      items: [
        { from: 0, to: 2, text: "我们", originalText: "我门", kind: "fix" },
        { from: 7, to: 7, text: "散步。", kind: undefined },
      ],
      activeIndex: 0,
    });

    expect(env.renderer.acceptSuggestion()).toBe(true);
    expect(env.accepted).toEqual([
      { from: 0, to: 2, text: "我们", originalText: "我门", kind: "fix" },
    ]);
    expect(env.text()).toBe("我们今天去公园");

    expect(env.renderer.acceptSuggestion()).toBe(true);
    expect(env.accepted).toHaveLength(2);
    expect(env.accepted[1]).toMatchObject({ from: 7, to: 7, text: "散步。" });
    expect(env.text()).toBe("我们今天去公园散步。");
  });

  it("fires once for a single batch transaction that writes multiple edits", () => {
    const env = mount("我门今天去公园");
    env.view().dispatch({
      changes: [
        { from: 0, to: 2, insert: "我们" },
        { from: 7, to: 7, insert: "散步。" },
      ],
      annotations: [
        aiSuggestionAcceptedAnnotation.of({
          from: 0,
          to: 2,
          text: "我们",
          originalText: "我门",
          kind: "fix",
        }),
      ],
      userEvent: "input.ai",
    });
    expect(env.accepted).toHaveLength(1);
    expect(env.accepted[0]).toMatchObject({ from: 0, to: 2, text: "我们", kind: "fix" });
    expect(env.view().state.doc.toString()).toBe("我们今天去公园散步。");
  });

  it("stays silent for identical no-op suggestions, dismiss, undo and redo", () => {
    const env = mount("alpha beta");
    env.renderer.showSuggestion({
      items: [{ from: 0, to: 5, text: "alpha" }],
      activeIndex: 0,
    });
    // 建议替换文本与原文一致：accept 只推进/清空建议，不改文档，不应触发成功回调。
    expect(env.renderer.acceptSuggestion()).toBe(true);
    expect(env.accepted).toEqual([]);
    expect(env.text()).toBe("alpha beta");

    env.renderer.showSuggestion({ from: 10, to: 10, text: " gamma" });
    expect(env.renderer.dismissSuggestion()).toBe(true);
    expect(env.accepted).toEqual([]);

    env.renderer.showSuggestion({ from: 10, to: 10, text: " gamma" });
    expect(env.renderer.acceptSuggestion()).toBe(true);
    expect(env.accepted).toHaveLength(1);
    expect(env.text()).toBe("alpha beta gamma");

    expect(env.renderer.undo()).toBe(true);
    expect(env.text()).toBe("alpha beta");
    expect(redo(env.view())).toBe(true);
    expect(env.accepted).toHaveLength(1);
  });
});
