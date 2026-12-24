/**
 * 文档边界重建（`installDocumentBoundary` → `createState`）必须使用**当前**语法插件
 * 注册表与建议标签，而不是构造期的快照：
 *
 * - 声明的插件清单/追加注册/卸载结果都要在重建后的 state 里继续生效（Lezer 语法确实能解析）；
 * - `setSuggestionLabels` 的更新与重置要保留；
 * - 当前语言（lint locale）跨换文保留。
 */
import type { MarkdownSyntaxPlugin } from "@md-editor/plugin-sdk/syntax";
import { createDocumentState, type DocumentState } from "@md-editor/core";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, StateEffect } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { lintLanguageField } from "../../src/lint/markdown-lint-i18n.ts";
import {
  createCodeMirrorRendererWithFactory,
  type RendererViewAdapter,
  type RendererViewFactoryInput,
} from "../../src/renderer/index.ts";
import { suggestionLabelsFacet } from "../../src/wysiwyg/view/suggestion-model.ts";
import {
  LOCAL_INLINE_NODE,
  localInlineMarkdown,
  localInlinePlugin,
} from "../wysiwyg/support/local-inline-plugin.ts";

const UI_PLUGIN: MarkdownSyntaxPlugin = Object.freeze({
  id: "test.ui.only",
  name: "UI Only",
  buildDecorations: () => [],
});

interface RebuildHarness {
  readonly renderer: ReturnType<typeof createCodeMirrorRendererWithFactory>;
  readonly state: () => EditorState;
  readonly document: DocumentState;
  readonly replaceDocument: (markdown: string) => void;
}

function createHarness(initialPlugins: readonly MarkdownSyntaxPlugin[] = []): RebuildHarness {
  const documentState = createDocumentState({
    markdown: localInlineMarkdown("zero"),
    savedMarkdown: localInlineMarkdown("zero"),
    filePath: "/docs/lifecycle.md",
  });
  let viewState: EditorState | null = null;
  const renderer = createCodeMirrorRendererWithFactory(
    {
      parent: (typeof window !== "undefined" && typeof window.document !== "undefined"
        ? window.document.createElement("div")
        : {}) as HTMLElement,
      initialSnapshot: documentState.getSnapshot(),
      injectStyles: false,
      plugins: initialPlugins,
      onEditorChange: () => {},
      onQueuedExternalEditReady: () => {},
      onQueuedExternalEditCancelled: () => {},
    },
    (input: RendererViewFactoryInput): RendererViewAdapter => {
      viewState = input.state;
      return {
        get state() {
          return viewState!;
        },
        isComposing: false,
        dispatch: (spec) => {
          viewState = viewState!.update(spec).state;
        },
        dispatchTransaction: (transaction) => {
          viewState = transaction.state;
        },
        setState: (nextState: EditorState) => {
          viewState = nextState;
        },
        scrollSnapshot: () => ({}) as unknown as StateEffect<unknown>,
        getScrollTop: () => 0,
        setScrollTop: () => {},
        hasFocus: () => false,
        focus: () => {},
        requestMeasure: () => {},
        clearDomSelection: () => {},
        destroy: () => {},
      };
    },
  );

  const replaceDocument = (markdown: string) => {
    const replaced = documentState.replaceDocument(
      {
        markdown,
        savedMarkdown: markdown,
        filePath: "/docs/lifecycle.md",
        replaceIntent: "different",
      },
      { kind: "command", commandId: "test.replaceDocument" },
    );
    if (replaced.status !== "applied") {
      throw new Error(`Expected replacement to apply: ${replaced.status}`);
    }
    const result = renderer.reconcile(replaced.snapshot);
    expect(result).toMatchObject({ status: "reconciled", strategy: "document-boundary" });
  };

  return { renderer, state: () => viewState!, document: documentState, replaceDocument };
}

function hasLocalInlineSyntax(state: EditorState): boolean {
  const tree = ensureSyntaxTree(state, state.doc.length, 5_000) ?? syntaxTree(state);
  let found = false;
  tree.iterate({
    enter(node) {
      if (node.name === LOCAL_INLINE_NODE) {
        found = true;
        return false;
      }
    },
  });
  return found;
}

describe("文档边界重建使用当前注册表与标签", () => {
  it("声明的语法插件跨两次换文保留，卸载后不恢复初始配置", () => {
    const harness = createHarness([localInlinePlugin]);
    expect(hasLocalInlineSyntax(harness.state())).toBe(true);

    // 卸载初始声明插件：重建不得把构造期的初始清单重新装回来。
    harness.renderer.setSyntaxPlugins([UI_PLUGIN]);
    expect(hasLocalInlineSyntax(harness.state())).toBe(false);

    harness.replaceDocument(localInlineMarkdown("first"));
    expect(hasLocalInlineSyntax(harness.state()), "卸载状态在第一次换文后应保留").toBe(false);

    // 最新声明式清单必须生效：UI-only 插件与语法插件并存。
    harness.renderer.setSyntaxPlugins([UI_PLUGIN, localInlinePlugin]);
    expect(hasLocalInlineSyntax(harness.state())).toBe(true);

    harness.replaceDocument(localInlineMarkdown("second"));
    expect(hasLocalInlineSyntax(harness.state()), "声明式语法插件在第二次换文后应保留").toBe(true);
  });

  it("追加注册(addSyntaxPlugin)跨换文保留，卸载后不复活，重装后恢复", () => {
    const harness = createHarness();
    expect(hasLocalInlineSyntax(harness.state())).toBe(false);

    const handle = harness.renderer.addSyntaxPlugin(localInlinePlugin);
    expect(hasLocalInlineSyntax(harness.state()), "动态注册当前生效").toBe(true);

    harness.replaceDocument(localInlineMarkdown("dynamic-one"));
    expect(hasLocalInlineSyntax(harness.state()), "addSyntaxPlugin 注册在第一次换文后应保留").toBe(
      true,
    );

    handle.dispose();
    expect(hasLocalInlineSyntax(harness.state())).toBe(false);
    harness.replaceDocument(localInlineMarkdown("dynamic-two"));
    expect(hasLocalInlineSyntax(harness.state()), "已卸载的动态插件不应在第二次换文后复活").toBe(
      false,
    );

    // 重装必须真实生效，并跨下一次重建保留。
    const reinstalled = harness.renderer.addSyntaxPlugin(localInlinePlugin);
    expect(hasLocalInlineSyntax(harness.state())).toBe(true);
    harness.replaceDocument(localInlineMarkdown("dynamic-three"));
    expect(hasLocalInlineSyntax(harness.state()), "重装的动态插件在换文后应保留").toBe(true);
    reinstalled.dispose();
  });

  it("setSuggestionLabels 更新与重置跨两次换文保留，当前语言不回退", () => {
    const harness = createHarness();
    harness.renderer.setSuggestionLabels({ accept: "接受", dismiss: "关闭" });
    harness.renderer.setLanguage("ja");
    expect(harness.state().field(lintLanguageField)).toBe("ja");

    harness.replaceDocument(localInlineMarkdown("labels-one"));
    expect(harness.state().facet(suggestionLabelsFacet).accept).toBe("接受");
    expect(harness.state().facet(suggestionLabelsFacet).dismiss).toBe("关闭");
    expect(harness.state().field(lintLanguageField)).toBe("ja");

    harness.renderer.setSuggestionLabels(undefined);
    harness.replaceDocument(localInlineMarkdown("labels-two"));
    expect(harness.state().facet(suggestionLabelsFacet).accept).toBe("Accept");
    expect(harness.state().field(lintLanguageField)).toBe("ja");
  });

  it("构造期自定义标签在更新后不被重建恢复成旧值", () => {
    const documentState = createDocumentState({
      markdown: localInlineMarkdown("initial-labels"),
      filePath: "/docs/labels.md",
    });
    let viewState: EditorState | null = null;
    const renderer = createCodeMirrorRendererWithFactory(
      {
        parent: {} as HTMLElement,
        initialSnapshot: documentState.getSnapshot(),
        injectStyles: false,
        suggestionLabels: { accept: "初始接受" },
        onEditorChange: () => {},
        onQueuedExternalEditReady: () => {},
        onQueuedExternalEditCancelled: () => {},
      },
      (input): RendererViewAdapter => {
        viewState = input.state;
        return {
          get state() {
            return viewState!;
          },
          isComposing: false,
          dispatch: (spec) => {
            viewState = viewState!.update(spec).state;
          },
          dispatchTransaction: (transaction) => {
            viewState = transaction.state;
          },
          setState: (nextState) => {
            viewState = nextState;
          },
          scrollSnapshot: () => ({}) as unknown as StateEffect<unknown>,
          getScrollTop: () => 0,
          setScrollTop: () => {},
          hasFocus: () => false,
          focus: () => {},
          requestMeasure: () => {},
          clearDomSelection: () => {},
          destroy: () => {},
        };
      },
    );
    expect(viewState!.facet(suggestionLabelsFacet).accept).toBe("初始接受");
    renderer.setSuggestionLabels({ accept: "更新接受" });
    const replaced = documentState.replaceDocument(
      { markdown: localInlineMarkdown("after-update"), replaceIntent: "different" },
      { kind: "command", commandId: "test.replaceDocument" },
    );
    if (replaced.status !== "applied") {
      throw new Error(`Expected replacement to apply: ${replaced.status}`);
    }
    expect(renderer.reconcile(replaced.snapshot)).toMatchObject({
      status: "reconciled",
      strategy: "document-boundary",
    });
    expect(viewState!.facet(suggestionLabelsFacet).accept).toBe("更新接受");
  });
});
