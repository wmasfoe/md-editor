// @vitest-environment jsdom
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { history } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  acceptSuggestion,
  suggestionExtension,
  dismissSuggestion,
  setSuggestionEffect,
} from "../../src/wysiwyg/view/suggestion.ts";
import {
  DEFAULT_SUGGESTION_LABELS,
  suggestionAcceptedAnnotation,
  type SuggestionAcceptedEvent,
} from "../../src/wysiwyg/view/suggestion-model.ts";
import { createSuggestionBadge } from "../../src/wysiwyg/view/suggestion-widgets.ts";

/** 记录每个事务的采纳注解的最小 EditorView 替身 */
function createRecordingView(doc: string, cursor: number) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [history(), suggestionExtension],
  });
  const accepted: SuggestionAcceptedEvent[] = [];
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec | Transaction) {
      const transaction = spec instanceof Transaction ? spec : state.update(spec);
      const event = transaction.annotation(suggestionAcceptedAnnotation);
      if (event) accepted.push(event);
      state = transaction.state;
    },
    focus() {},
  } as unknown as EditorView;
  return { view, accepted };
}

describe("Suggestion accepted event", () => {
  it("accepting annotates each actual text change with the item id and text", () => {
    const { view, accepted } = createRecordingView("我门今天去公园", 7);
    view.dispatch({
      effects: setSuggestionEffect.of({
        items: [
          { id: "fix-1", from: 0, to: 2, text: "我们", originalText: "我门", badge: "修正" },
          { id: "continue-1", from: 7, to: 7, text: "散步。" },
        ],
        activeIndex: 0,
      }),
    });

    expect(acceptSuggestion(view)).toBe(true);
    expect(accepted).toEqual([{ id: "fix-1", from: 0, to: 2, text: "我们", originalText: "我门" }]);
    expect(acceptSuggestion(view)).toBe(true);
    expect(accepted[1]).toEqual({
      id: "continue-1",
      from: 7,
      to: 7,
      text: "散步。",
      originalText: "",
    });
    expect(view.state.doc.toString()).toBe("我们今天去公园散步。");
  });

  it("dismissing never emits an accepted event", () => {
    const { view, accepted } = createRecordingView("人工智能正在", 6);
    view.dispatch({
      effects: setSuggestionEffect.of({
        items: [{ id: "continue-1", from: 6, to: 6, text: "改变世界。" }],
        activeIndex: 0,
      }),
    });
    expect(dismissSuggestion(view)).toBe(true);
    expect(accepted).toEqual([]);
  });

  it("badges render host-provided display labels; plain suggestions have no badge", () => {
    const labels = DEFAULT_SUGGESTION_LABELS;
    const plain = createSuggestionBadge(document, labels);
    const fix = createSuggestionBadge(document, labels, "", "修正");
    const style = createSuggestionBadge(document, labels, " (1/2)", "风格");

    // 纯续写：无 meta、无分隔线，仅两枚动作微键帽
    expect(plain.dataset.badge).toBeUndefined();
    expect(plain.querySelector(".cm-md-ai-badge__meta")).toBeNull();
    expect(plain.querySelector(".cm-md-ai-badge__sep")).toBeNull();
    expect(plain.textContent).not.toContain("·");
    expect(
      plain.querySelector(".cm-md-ai-badge__action--primary .cm-md-ai-badge__key")?.textContent,
    ).toBe("Tab");
    expect(
      plain.querySelector(".cm-md-ai-badge__action--primary .cm-md-ai-badge__label")?.textContent,
    ).toBe("Accept");
    expect(
      plain.querySelector(".cm-md-ai-badge__action--secondary .cm-md-ai-badge__key")?.textContent,
    ).toBe("Esc");
    expect(
      plain.querySelector(".cm-md-ai-badge__action--secondary .cm-md-ai-badge__label")?.textContent,
    ).toBe("Dismiss");

    // 仅有类别：meta 内只有 kind，无 step
    expect(fix.dataset.badge).toBe("修正");
    expect(fix.querySelector(".cm-md-ai-badge__meta")).not.toBeNull();
    expect(fix.querySelector(".cm-md-ai-badge__kind")?.textContent).toBe("修正");
    expect(fix.querySelector(".cm-md-ai-badge__step")).toBeNull();
    expect(fix.querySelector(".cm-md-ai-badge__sep")).not.toBeNull();

    // 类别 + 带括号旧步骤：归一化为纯分数 `1/2`，去掉括号与中点
    expect(style.dataset.badge).toBe("风格");
    expect(style.querySelector(".cm-md-ai-badge__kind")?.textContent).toBe("风格");
    expect(style.querySelector(".cm-md-ai-badge__step")?.textContent).toBe("1/2");
    expect(style.querySelector(".cm-md-ai-badge__sep")).not.toBeNull();
    expect(style.textContent).not.toContain("(");
    expect(style.textContent).not.toContain("·");
  });

  it("normalizes already-bare step labels and ignores empty step labels", () => {
    const labels = DEFAULT_SUGGESTION_LABELS;
    const bare = createSuggestionBadge(document, labels, "1/2", "修正");
    const padded = createSuggestionBadge(document, labels, "  (2/3)  ", "修正");
    const blank = createSuggestionBadge(document, labels, "   ", "修正");

    expect(bare.querySelector(".cm-md-ai-badge__step")?.textContent).toBe("1/2");
    expect(padded.querySelector(".cm-md-ai-badge__step")?.textContent).toBe("2/3");
    expect(blank.querySelector(".cm-md-ai-badge__step")).toBeNull();
    expect(blank.querySelector(".cm-md-ai-badge__meta")).not.toBeNull();
  });
});
