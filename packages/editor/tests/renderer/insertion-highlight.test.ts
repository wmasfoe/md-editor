// @vitest-environment jsdom
/**
 * @file insertion-highlight.test.ts
 * @description 通用插入范围临时高亮契约：仅在宿主显式请求时挂装饰、定时清除、即时打断清理、不污染 Undo。
 *
 * 用真实 `EditorView`（jsdom）验证非听写宿主复用 DOM 上的 `cm-md-insertion-highlight` /
 * `data-insertion-highlight="true"`，并用受控定时器验证 480ms / 减弱动效 240ms 两档时长。
 */
import { createDocumentState, synchronizeRendererEvent } from "@md-editor/core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createCodeMirrorRendererWithFactory,
  inspectRendererForTesting,
} from "../../src/testing.ts";
import { DomRendererViewAdapter } from "../../src/renderer/view-adapter.ts";
import {
  INSERTION_HIGHLIGHT_MS,
  INSERTION_HIGHLIGHT_REDUCED_MS,
} from "../../src/renderer/controller/selection-replacement.ts";
import { EDITOR_STYLE_CSS } from "../../src/styles/index.ts";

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
      // A test may already have destroyed its renderer.
    }
    item.parent.remove();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(markdown: string) {
  const documentState = createDocumentState({ markdown });
  const parent = globalThis.document.createElement("div");
  globalThis.document.body.append(parent);
  let adapter: DomRendererViewAdapter | null = null;
  const changes: string[] = [];
  const renderer = createCodeMirrorRendererWithFactory(
    {
      parent,
      initialSnapshot: documentState.getSnapshot(),
      onEditorChange(change) {
        changes.push(change.markdown);
        documentState.applyEditorChange(change.markdown, change.origin);
      },
      onQueuedExternalEditReady() {},
      onQueuedExternalEditCancelled() {},
    },
    (input) => {
      adapter = new DomRendererViewAdapter(input);
      return adapter;
    },
  );
  const unsubscribe = documentState.subscribeTransitions((event) => {
    synchronizeRendererEvent(documentState, renderer, event);
  });
  mounted.push({
    destroy: () => {
      unsubscribe();
      renderer.destroy();
    },
    parent,
  });
  return {
    renderer,
    documentState,
    parent,
    changes,
    probe: () => inspectRendererForTesting(renderer),
    view: () => adapter!.editorView!,
  };
}

function replace(
  env: ReturnType<typeof mount>,
  request: {
    readonly from: number;
    readonly to: number;
    readonly originalText: string;
    readonly replacement: string;
    readonly highlightInserted?: boolean;
  },
) {
  const snapshot = env.documentState.getSnapshot();
  return env.renderer.applySelectionReplacement({
    clientId: env.renderer.clientId,
    documentGeneration: snapshot.documentGeneration,
    contentRevision: snapshot.contentRevision,
    ...request,
  });
}

const insertedMark = (parent: HTMLElement) =>
  parent.querySelector<HTMLElement>('[data-insertion-highlight="true"]');

describe("generic insertion highlight feedback", () => {
  it("lets a generic non-dictation host opt into the inserted-range highlight", () => {
    const env = mount("alpha beta gamma\n");
    const result = replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    expect(result).toEqual({ status: "applied", from: 6, to: 10, insertedLength: 4 });
    expect(env.changes.at(-1)).toBe("alpha BETA gamma\n");
    const mark = insertedMark(env.parent);
    expect(mark).not.toBeNull();
    expect(mark?.classList.contains("cm-md-insertion-highlight")).toBe(true);
    expect(mark?.getAttribute("data-insertion-highlight")).toBe("true");
    expect(mark?.textContent).toContain("BETA");
  });

  it("does not mark when highlightInserted is omitted, false, or the replacement is empty", () => {
    const omitted = mount("alpha beta gamma\n");
    replace(omitted, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
    });
    expect(insertedMark(omitted.parent)).toBeNull();

    const disabled = mount("alpha beta gamma\n");
    replace(disabled, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: false,
    });
    expect(insertedMark(disabled.parent)).toBeNull();

    const deletion = mount("alpha beta gamma\n");
    replace(deletion, {
      from: 5,
      to: 11,
      originalText: " beta ",
      replacement: "",
      highlightInserted: true,
    });
    expect(insertedMark(deletion.parent)).toBeNull();
  });

  it("auto-clears after 480ms and keeps the highlight out of the undo history", () => {
    vi.useFakeTimers();
    const env = mount("alpha beta gamma\n");
    replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    const depthAfterWrite = env.probe().undoDepth;
    expect(insertedMark(env.parent)).not.toBeNull();

    vi.advanceTimersByTime(INSERTION_HIGHLIGHT_MS - 1);
    expect(insertedMark(env.parent)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(insertedMark(env.parent)).toBeNull();
    // 清除交易是视图层状态，不进 Undo 历史。
    expect(env.probe().undoDepth).toBe(depthAfterWrite);

    expect(env.renderer.undo()).toBe(true);
    expect(env.changes.at(-1)).toBe("alpha beta gamma\n");
  });

  it("uses the shorter static duration under prefers-reduced-motion", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion: reduce"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const env = mount("alpha beta gamma\n");
    replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    expect(insertedMark(env.parent)).not.toBeNull();

    vi.advanceTimersByTime(INSERTION_HIGHLIGHT_REDUCED_MS - 1);
    expect(insertedMark(env.parent)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(insertedMark(env.parent)).toBeNull();
  });

  it("clears immediately on any subsequent document change or undo and cancels the old timer", () => {
    vi.useFakeTimers();
    const env = mount("alpha beta gamma\n");
    replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    expect(insertedMark(env.parent)).not.toBeNull();

    // 继续打字：旧高亮立刻撤掉，不需要等 480ms。
    env.view().dispatch({
      changes: { from: 0, to: 0, insert: "X" },
      selection: { anchor: 1 },
      userEvent: "input.type",
    });
    expect(insertedMark(env.parent)).toBeNull();
    // 旧定时器已被取消：继续推进时间也不会产生迟到的清除交易 / 异常。
    vi.advanceTimersByTime(INSERTION_HIGHLIGHT_MS + 100);
    expect(insertedMark(env.parent)).toBeNull();

    // 新的写入高亮在撤销时立刻清除，且一次撤销完整回退。
    const beforeUndo = env.changes.at(-1);
    replace(env, {
      from: 0,
      to: 0,
      originalText: "",
      replacement: "夜色",
      highlightInserted: true,
    });
    expect(insertedMark(env.parent)).not.toBeNull();
    expect(env.documentState.getSnapshot().markdown).toBe(`夜色${beforeUndo}`);
    expect(env.renderer.undo()).toBe(true);
    expect(insertedMark(env.parent)).toBeNull();
    expect(env.changes.at(-1)).toBe(beforeUndo);
  });

  it("replaces an earlier highlight with the newest write and cancels the old timer", () => {
    vi.useFakeTimers();
    const env = mount("alpha beta gamma\n");
    replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    const first = insertedMark(env.parent);
    expect(first).not.toBeNull();
    replace(env, {
      from: 6,
      to: 10,
      originalText: "BETA",
      replacement: "OMEGA",
      highlightInserted: true,
    });
    const marks = env.parent.querySelectorAll('[data-insertion-highlight="true"]');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.textContent).toContain("OMEGA");
    vi.advanceTimersByTime(INSERTION_HIGHLIGHT_MS - 1);
    expect(insertedMark(env.parent)).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(insertedMark(env.parent)).toBeNull();
  });

  it("clears and cancels the timer when the view is destroyed", () => {
    vi.useFakeTimers();
    const env = mount("alpha beta gamma\n");
    replace(env, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    expect(insertedMark(env.parent)).not.toBeNull();
    env.renderer.destroy();
    expect(insertedMark(env.parent)).toBeNull();
    expect(() => vi.advanceTimersByTime(INSERTION_HIGHLIGHT_MS + 100)).not.toThrow();
  });

  it("keeps concurrent editor instances isolated and only clears the disposed view", () => {
    vi.useFakeTimers();
    const first = mount("alpha beta gamma\n");
    const second = mount("first second third\n");
    replace(first, {
      from: 6,
      to: 10,
      originalText: "beta",
      replacement: "BETA",
      highlightInserted: true,
    });
    replace(second, {
      from: 6,
      to: 12,
      originalText: "second",
      replacement: "SECOND",
      highlightInserted: true,
    });
    expect(first.parent.querySelectorAll('[data-insertion-highlight="true"]')).toHaveLength(1);
    expect(second.parent.querySelectorAll('[data-insertion-highlight="true"]')).toHaveLength(1);

    // One host's later edit clears only its own mark and timer.
    first.view().dispatch({
      changes: { from: 0, to: 0, insert: "X" },
      selection: { anchor: 1 },
      userEvent: "input.type",
    });
    expect(first.parent.querySelector('[data-insertion-highlight="true"]')).toBeNull();
    expect(second.parent.querySelector('[data-insertion-highlight="true"]')).not.toBeNull();

    // Destroying one view cancels only its own timer; the other survives until its duration.
    first.renderer.destroy();
    vi.advanceTimersByTime(INSERTION_HIGHLIGHT_MS - 1);
    expect(second.parent.querySelector('[data-insertion-highlight="true"]')).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(second.parent.querySelector('[data-insertion-highlight="true"]')).toBeNull();
  });

  it("styles only background and radius with reduced-motion static fallback", () => {
    expect(EDITOR_STYLE_CSS).toContain(".cm-md-editor.cm-editor .cm-md-insertion-highlight");
    expect(EDITOR_STYLE_CSS).toContain(
      "animation: md-insertion-highlight-fade 480ms ease-out forwards;",
    );
    expect(EDITOR_STYLE_CSS).toContain("@keyframes md-insertion-highlight-fade");
    expect(EDITOR_STYLE_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(EDITOR_STYLE_CSS).toContain("animation: none;");
    const rule = EDITOR_STYLE_CSS.match(
      /\.cm-md-editor\.cm-editor \.cm-md-insertion-highlight \{([^}]*)\}/u,
    )?.[1];
    expect(rule).toBeDefined();
    expect(rule).toContain("background-color:");
    expect(rule).toContain("border-radius: 3px;");
    expect(rule).not.toMatch(/\b(?:padding|border|font|line-height)\s*:/u);
  });
});
