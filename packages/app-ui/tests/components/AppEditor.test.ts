// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import type { CodeMirrorEditorProps } from "@md-editor/editor/react";
import { changeLanguage, configureI18n, createI18nScope, I18nextProvider } from "@md-editor/i18n";
import { AppEditor } from "../../src/components/AppEditor";

const harness = vi.hoisted(() => ({
  props: null as CodeMirrorEditorProps | null,
  refreshEditorMessages: vi.fn(),
  ports: {
    recomputeMarkdownLint: vi.fn(),
    [Symbol.for("@md-editor/editor/internal:refresh-editor-messages")]: vi.fn(),
  },
  unregister: vi.fn(),
  register: vi.fn(),
  outline: vi.fn(),
}));

vi.mock("../../src/hooks/useEditorUi", () => ({
  useOptionalEditorUiActions: () => actions,
}));
vi.mock("@md-editor/editor/react", () => ({
  CodeMirrorEditor: (props: CodeMirrorEditorProps) => {
    harness.props = props;
    const { onRendererPortsChange } = props;
    useLayoutEffect(() => {
      onRendererPortsChange?.(harness.ports as never);
      return () => onRendererPortsChange?.(null);
    }, [onRendererPortsChange]);
    // Model the child's public language contract; the adapter has its own behavior tests.
    useLayoutEffect(() => {
      if (props.enableMarkdownLint) harness.ports.recomputeMarkdownLint();
    }, [props.language, props.enableMarkdownLint]);
    return null;
  },
}));

// Stable provider actions model the real context without mounting unrelated application UI.
const actions = {
  registerRendererPorts: harness.register.mockImplementation(() => harness.unregister),
  updateActiveOutlineForLine: harness.outline,
};
let root: Root | undefined;
let container: HTMLDivElement | undefined;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(async () => {
  configureI18n({ syncDocumentLang: true });
  await changeLanguage("zh");
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container?.remove();
  configureI18n({ syncDocumentLang: false });
  vi.clearAllMocks();
  harness.ports.recomputeMarkdownLint.mockReset();
  harness.ports[Symbol.for("@md-editor/editor/internal:refresh-editor-messages")].mockReset();
});

async function render(props: CodeMirrorEditorProps) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(() => root!.render(createElement(AppEditor, props)));
}

async function renderWithProvider(
  instance: ReturnType<typeof createI18nScope>["instance"],
  props: CodeMirrorEditorProps,
) {
  if (!root) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(() =>
    root!.render(
      createElement(I18nextProvider, { i18n: instance }, createElement(AppEditor, props)),
    ),
  );
}

const REFRESH_CHANNEL = Symbol.for("@md-editor/editor/internal:refresh-editor-messages");
const refreshCalls = () => harness.ports[REFRESH_CHANNEL].mock.calls.length;
const customTranslatorA = (key: string, fallback: string) => `A:${key}:${fallback}`;
const customTranslatorB = (key: string, fallback: string) => `B:${key}:${fallback}`;

describe("AppEditor application integration", () => {
  it("registers editor ports, forwards cursor callbacks and unregisters on unmount", async () => {
    const onCursorLineChange = vi.fn();
    const onRendererPortsChange = vi.fn();
    await render({ document: createDocumentState(), onCursorLineChange, onRendererPortsChange });
    expect(harness.register).toHaveBeenNthCalledWith(1, harness.ports);
    harness.props?.onCursorLineChange?.(7);
    expect(onCursorLineChange).toHaveBeenNthCalledWith(1, 7);
    expect(harness.outline).toHaveBeenNthCalledWith(1, 7);
    expect(onRendererPortsChange).toHaveBeenCalledWith(harness.ports);
    await act(() => root!.unmount());
    root = undefined;
    expect(harness.unregister).toHaveBeenCalledOnce();
    expect(onRendererPortsChange).toHaveBeenLastCalledWith(null);
  });

  it("uses the latest callbacks without remounting and forwards an explicit host language", async () => {
    const state = createDocumentState();
    const first = vi.fn();
    const latest = vi.fn();
    await render({ document: state, onCursorLineChange: first, enableMarkdownLint: true });
    expect(harness.props?.language).toBe("zh");
    await render({
      document: state,
      language: "en",
      onCursorLineChange: latest,
      enableMarkdownLint: true,
    });
    expect(harness.props?.language).toBe("en");
    expect(harness.register).toHaveBeenCalledOnce();
    harness.props?.onCursorLineChange?.(2);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenNthCalledWith(1, 2);
    const calls = harness.ports.recomputeMarkdownLint.mock.calls.length;
    window.dispatchEvent(new Event("md-editor:language-changed"));
    expect(harness.ports.recomputeMarkdownLint).toHaveBeenCalledTimes(calls);
    await act(() => root!.unmount());
    root = undefined;
    window.dispatchEvent(new Event("md-editor:language-changed"));
    expect(harness.ports.recomputeMarkdownLint).toHaveBeenCalledTimes(calls);
  });

  it("forwards an i18n change through one lint refresh path after the document language updates", async () => {
    await render({ document: createDocumentState(), enableMarkdownLint: true });
    harness.ports.recomputeMarkdownLint.mockClear();
    const documentLanguages: string[] = [];
    harness.ports.recomputeMarkdownLint.mockImplementation(() => {
      documentLanguages.push(document.documentElement.lang);
    });
    await act(() => changeLanguage("en"));
    expect(harness.props?.language).toBe("en");
    expect(harness.ports.recomputeMarkdownLint).toHaveBeenCalledOnce();
    expect(documentLanguages).toEqual(["en"]);
    harness.ports.recomputeMarkdownLint.mockReset();
  });

  it("stabilizes the default translator across renders and refreshes once for dictionary mutations", async () => {
    const scope = createI18nScope();
    await scope.changeLanguage("zh");
    const document = createDocumentState();
    await renderWithProvider(scope.instance, { document });
    const first = harness.props?.translateEditorMessage;
    expect(typeof first).toBe("function");
    expect(first?.("editor.suggestion.originalTextAria", "fallback")).toBe("建议替换的原文");
    expect(refreshCalls()).toBe(0);

    // Ordinary React re-renders keep the exact callback identity and never refresh.
    await renderWithProvider(scope.instance, {
      document,
      onCursorLineChange: vi.fn(),
      enableMarkdownLint: true,
    });
    expect(harness.props?.translateEditorMessage).toBe(first);
    expect(refreshCalls()).toBe(0);

    // Same-language dictionary add + silent overwrite coalesce into one refresh.
    await act(async () => {
      scope.instance.addResource("zh", "translation", "editor.fold.expand", "展开甲");
      scope.instance.addResource("zh", "translation", "editor.fold.expand", "展开乙", {
        silent: true,
      });
      await Promise.resolve();
    });
    const mutated = harness.props?.translateEditorMessage;
    expect(refreshCalls()).toBe(1);
    expect(mutated).not.toBe(first);
    expect(mutated?.("editor.fold.expand", "fallback")).toBe("展开乙");
    // Live t is preserved for the previous callback identity as well.
    expect(first?.("editor.fold.expand", "fallback")).toBe("展开乙");

    // Removing the active bundle falls back to en and refreshes once.
    await act(async () => {
      scope.instance.removeResourceBundle("zh", "translation");
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(2);
    expect(
      harness.props?.translateEditorMessage?.(
        "editor.suggestion.originalTextAria",
        "Original text suggested for replacement",
      ),
    ).toBe("Original text suggested for replacement");

    // Loading a replacement bundle for the same language refreshes once.
    await act(async () => {
      scope.instance.addResourceBundle(
        "zh",
        "translation",
        { editor: { suggestion: { originalTextAria: "重新加载的原文" } } },
        undefined,
        true,
      );
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(3);
    expect(
      harness.props?.translateEditorMessage?.(
        "editor.suggestion.originalTextAria",
        "Original text suggested for replacement",
      ),
    ).toBe("重新加载的原文");
  });

  it("preserves custom translator identity and never refreshes for custom callback changes", async () => {
    const scope = createI18nScope();
    await scope.changeLanguage("zh");
    const document = createDocumentState();
    const customA = customTranslatorA;
    await renderWithProvider(scope.instance, { document, translateEditorMessage: customA });
    expect(harness.props?.translateEditorMessage).toBe(customA);
    expect(refreshCalls()).toBe(0);

    // Real host dictionary mutations must not refresh a custom translator host.
    await act(async () => {
      scope.instance.addResource("zh", "translation", "editor.fold.expand", "展开");
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(0);
    expect(harness.props?.translateEditorMessage).toBe(customA);

    // A new custom callback identity passes through unchanged without immediate refresh.
    const customB = customTranslatorB;
    await renderWithProvider(scope.instance, { document, translateEditorMessage: customB });
    expect(harness.props?.translateEditorMessage).toBe(customB);
    expect(refreshCalls()).toBe(0);

    // Switching back to the default translator rotates identity and refreshes once
    // with the final callback after the revision render has reached the editor.
    const callbacksAtRefresh: Array<CodeMirrorEditorProps["translateEditorMessage"]> = [];
    harness.ports[REFRESH_CHANNEL].mockImplementation(() => {
      callbacksAtRefresh.push(harness.props?.translateEditorMessage);
    });
    await renderWithProvider(scope.instance, { document });
    expect(harness.props?.translateEditorMessage).not.toBe(customB);
    expect(refreshCalls()).toBe(1);
    expect(callbacksAtRefresh).toEqual([harness.props?.translateEditorMessage]);
  });

  it("cleans up subscriptions on instance replacement and unmount, and avoids language-switch duplicates", async () => {
    const first = createI18nScope();
    await first.changeLanguage("zh");
    const second = createI18nScope();
    await second.changeLanguage("en");
    const third = createI18nScope();
    await third.changeLanguage("zh");
    const document = createDocumentState();

    await renderWithProvider(first.instance, { document });
    const initialCallback = harness.props?.translateEditorMessage;

    // Implicit language switch is forwarded through the existing language effect.
    await act(async () => {
      await first.changeLanguage("en");
    });
    expect(harness.props?.language).toBe("en");
    expect(refreshCalls()).toBe(0);

    await act(async () => {
      first.instance.addResource("en", "translation", "editor.fold.expand", "Expand A");
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(1);
    const afterMutation = harness.props?.translateEditorMessage;
    expect(afterMutation).not.toBe(initialCallback);

    // Same-language instance replacement rotates identity and refreshes once
    // with the callback that has already been written into the editor ref.
    const callbacksAtInstanceRefresh: Array<CodeMirrorEditorProps["translateEditorMessage"]> = [];
    harness.ports[REFRESH_CHANNEL].mockImplementation(() => {
      callbacksAtInstanceRefresh.push(harness.props?.translateEditorMessage);
    });
    await renderWithProvider(second.instance, { document });
    expect(harness.props?.language).toBe("en");
    expect(harness.props?.translateEditorMessage).not.toBe(afterMutation);
    expect(refreshCalls()).toBe(2);
    expect(callbacksAtInstanceRefresh).toEqual([harness.props?.translateEditorMessage]);
    const afterSwitch = harness.props?.translateEditorMessage;

    // Old instance listener was disposed; old mutations neither refresh nor rotate.
    await act(async () => {
      first.instance.addResource("en", "translation", "stale", "old");
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(2);
    expect(harness.props?.translateEditorMessage).toBe(afterSwitch);

    // New instance mutation refreshes once.
    await act(async () => {
      second.instance.addResource("en", "translation", "fresh", "new");
      await Promise.resolve();
    });
    expect(refreshCalls()).toBe(3);

    // Instance replacement that also changes language relies on setLanguage only (no duplicate).
    await renderWithProvider(third.instance, { document });
    expect(harness.props?.language).toBe("zh");
    expect(refreshCalls()).toBe(3);

    // Explicit language keeps the prop stable, so i18n language changes must refresh here.
    await renderWithProvider(third.instance, { document, language: "zh" });
    const recomputeBefore = harness.ports.recomputeMarkdownLint.mock.calls.length;
    await act(async () => {
      await third.changeLanguage("ja");
    });
    expect(harness.props?.language).toBe("zh");
    expect(refreshCalls()).toBe(4);
    expect(harness.ports.recomputeMarkdownLint).toHaveBeenCalledTimes(recomputeBefore);

    // Unmount discards queued refresh microtasks and subsequent mutations.
    await act(async () => {
      third.instance.addResource("ja", "translation", "queued", "值");
      await root!.unmount();
      root = undefined;
    });
    await Promise.resolve();
    expect(refreshCalls()).toBe(4);
    third.instance.addResource("ja", "translation", "after-unmount", "值");
    await Promise.resolve();
    expect(refreshCalls()).toBe(4);
  });

  it("coalesces same-batch dictionary load and language switch without duplicating refresh", async () => {
    const implicit = createI18nScope();
    await implicit.changeLanguage("zh");
    const document = createDocumentState();
    await renderWithProvider(implicit.instance, { document });
    await act(async () => {
      implicit.instance.addResourceBundle(
        "en",
        "translation",
        { editor: { suggestion: { originalTextAria: "Loaded EN" } } },
        undefined,
        true,
      );
      await implicit.changeLanguage("en");
    });
    expect(harness.props?.language).toBe("en");
    expect(refreshCalls()).toBe(0);
    expect(
      harness.props?.translateEditorMessage?.("editor.suggestion.originalTextAria", "fallback"),
    ).toBe("Loaded EN");
    await act(() => root?.unmount());
    root = undefined;
    harness.ports[REFRESH_CHANNEL].mockReset();

    const explicit = createI18nScope();
    await explicit.changeLanguage("zh");
    await renderWithProvider(explicit.instance, { document, language: "zh" });
    await act(async () => {
      explicit.instance.addResourceBundle(
        "en",
        "translation",
        { editor: { suggestion: { originalTextAria: "Loaded explicit EN" } } },
        undefined,
        true,
      );
      await explicit.changeLanguage("en");
      await Promise.resolve();
    });
    expect(harness.props?.language).toBe("zh");
    expect(refreshCalls()).toBe(1);
    expect(
      harness.props?.translateEditorMessage?.("editor.suggestion.originalTextAria", "fallback"),
    ).toBe("Loaded explicit EN");
  });
});
