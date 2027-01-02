// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import { createI18nScope, I18nextProvider, resources as bundledResources } from "@md-editor/i18n";
import { AppEditor } from "../../src/components/AppEditor";

const MARKDOWN = ["---", "title: Hello", "---", "", "# Heading", "", "Paragraph", ""].join("\n");
const customTranslator = (key: string, fallback: string) =>
  key === "editor.frontmatter.title" ? "自定义属性" : fallback;

const roots: Array<{ readonly root: Root; readonly container: HTMLElement }> = [];
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(async () => {
  for (const { root, container } of roots.splice(0)) {
    await act(() => root.unmount());
    container.remove();
  }
});

async function createScope(language: "zh" | "en") {
  const scope = createI18nScope();
  // i18next ResourceStore keeps the init resources object by reference; clone it
  // so independently created scopes do not share mutable dictionaries.
  await scope.instance.init({
    resources: JSON.parse(JSON.stringify(bundledResources)) as typeof bundledResources,
    lng: language,
    fallbackLng: "en",
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
  await scope.changeLanguage(language);
  return scope;
}

async function mount(
  scope: ReturnType<typeof createI18nScope>,
  initialProps: Record<string, unknown> = {},
) {
  const documentState = createDocumentState({ markdown: MARKDOWN, mode: "wysiwyg" });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push({ root, container });
  let ports: CodeMirrorEditorPorts | null = null;
  const render = async (props: Record<string, unknown> = {}, nextScope = scope) =>
    act(() =>
      root.render(
        createElement(
          I18nextProvider,
          { i18n: nextScope.instance },
          createElement(AppEditor, {
            document: documentState,
            onRendererPortsChange: (next: CodeMirrorEditorPorts | null) => {
              ports = next;
            },
            ...props,
          }),
        ),
      ),
    );
  await render(initialProps);
  const summary = () =>
    container.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary");
  const fold = () => container.querySelector<HTMLElement>(".cm-md-fold-toggle");
  await vi.waitFor(() => {
    expect(summary()).not.toBeNull();
    expect(fold()).not.toBeNull();
  });
  return {
    documentState,
    container,
    render,
    get ports() {
      return ports;
    },
    summary,
    fold,
  };
}

async function pressEnter(container: HTMLElement): Promise<void> {
  const content = container.querySelector<HTMLElement>(".cm-content");
  expect(content).not.toBeNull();
  await act(async () => {
    content!.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "keyCode", { value: 13 });
    content!.dispatchEvent(event);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
}

describe("AppEditor translation refresh without input", () => {
  it("updates projection and toolbar labels on same-language add/remove/load without a transaction from the user", async () => {
    const scope = await createScope("zh");
    scope.instance.addResource("zh", "translation", "editor.fold.collapse", "收起");
    scope.instance.addResource("zh", "translation", "editor.fold.expand", "展开");
    scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性");
    const editor = await mount(scope);
    await vi.waitFor(() => {
      expect(editor.summary()?.textContent).toBe("属性");
      expect(editor.fold()?.getAttribute("aria-label")).toBe("收起");
    });

    editor.ports?.setSelection(2, 4);
    const snapshotBefore = editor.documentState.getSnapshot();
    const selectionBefore = editor.ports?.getSelectionSnapshot();
    expect(snapshotBefore.markdown).toBe(MARKDOWN);

    // Same-language add updates both projection-cached and toolbar labels while idle.
    await act(async () => {
      scope.instance.addResource("zh", "translation", "editor.fold.collapse", "收起二");
      scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性二");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(editor.summary()?.textContent).toBe("属性二");
      expect(editor.fold()?.getAttribute("aria-label")).toBe("收起二");
    });
    expect(editor.documentState.getSnapshot().markdown).toBe(MARKDOWN);
    expect(editor.documentState.getSnapshot().contentRevision).toBe(snapshotBefore.contentRevision);
    expect(editor.ports?.getSelectionSnapshot()).toEqual(selectionBefore);

    // Removing the active bundle falls back to library defaults via live t.
    await act(async () => {
      scope.instance.removeResourceBundle("zh", "translation");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(editor.summary()?.textContent).toBe("Properties");
      expect(editor.fold()?.getAttribute("aria-label")).toBe("Collapse");
    });

    // Loading a bundle for the same language again updates labels while idle.
    await act(async () => {
      scope.instance.addResourceBundle(
        "zh",
        "translation",
        {
          editor: {
            fold: { collapse: "重新收起", expand: "重新展开" },
            frontmatter: { title: "重新属性" },
          },
        },
        undefined,
        true,
      );
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(editor.summary()?.textContent).toBe("重新属性");
      expect(editor.fold()?.getAttribute("aria-label")).toBe("重新收起");
    });

    // Language switch uses the existing language effect once; labels follow the new locale.
    await act(async () => {
      await scope.changeLanguage("en");
    });
    await vi.waitFor(() => {
      expect(editor.summary()?.textContent).toBe("Properties");
      expect(editor.fold()?.getAttribute("aria-label")).toBe("Collapse");
    });
  });

  it("keeps custom translator identity and only refreshes when switching back to the default", async () => {
    const scope = await createScope("zh");
    scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性");
    const documentState = createDocumentState({ markdown: MARKDOWN, mode: "wysiwyg" });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    roots.push({ root, container });
    await act(() =>
      root.render(
        createElement(
          I18nextProvider,
          { i18n: scope.instance },
          createElement(AppEditor, {
            document: documentState,
            translateEditorMessage: customTranslator,
          }),
        ),
      ),
    );
    const summary = () =>
      container.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary");
    await vi.waitFor(() => expect(summary()?.textContent).toBe("自定义属性"));

    // Real same-language dictionary mutations must not refresh a custom translator host.
    await act(async () => {
      scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性二");
      await Promise.resolve();
    });
    await Promise.resolve();
    expect(summary()?.textContent).toBe("自定义属性");

    // Switching back to default applies live i18n labels immediately.
    await act(() =>
      root.render(
        createElement(
          I18nextProvider,
          { i18n: scope.instance },
          createElement(AppEditor, { document: documentState }),
        ),
      ),
    );
    await vi.waitFor(() => expect(summary()?.textContent).toBe("属性二"));
  });

  it("does not rebuild projection on the next ordinary input after switching from a custom translator to the default", async () => {
    const scope = await createScope("zh");
    scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性");
    const editor = await mount(scope, { translateEditorMessage: customTranslator });
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("自定义属性"));

    const paragraphEnd = MARKDOWN.indexOf("Paragraph") + "Paragraph".length;
    editor.ports?.setSelection(paragraphEnd, paragraphEnd);
    const selectionBefore = editor.ports?.getSelectionSnapshot();
    const undoDepthBefore = inspectCodeMirrorEditorForTesting(editor.ports!).undoDepth;

    await editor.render({});
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("属性"));
    await act(async () => {
      await Promise.resolve();
    });
    const probeAfterSwitch = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(editor.documentState.getSnapshot().markdown).toBe(MARKDOWN);
    expect(editor.ports?.getSelectionSnapshot()).toEqual(selectionBefore);
    expect(probeAfterSwitch.undoDepth).toBe(undoDepthBefore);
    const countAfterSwitch = probeAfterSwitch.wysiwyg.fullProjectionBuildCount;

    await pressEnter(editor.container);
    const probeAfterInput = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(probeAfterInput.markdown).not.toBe(MARKDOWN);
    expect(probeAfterInput.wysiwyg.fullProjectionBuildCount).toBe(countAfterSwitch);
    expect(probeAfterInput.undoDepth).toBe(undoDepthBefore + 1);

    await act(async () => {
      expect(editor.ports?.undo()).toBe(true);
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(editor.documentState.getSnapshot().markdown).toBe(MARKDOWN));
    expect(editor.summary()?.textContent).toBe("属性");
  });

  it("does not rebuild projection on the next ordinary input after a same-language instance replacement", async () => {
    const first = await createScope("zh");
    first.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性一");
    const second = await createScope("zh");
    second.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性二");
    const editor = await mount(first);
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("属性一"));

    const paragraphEnd = MARKDOWN.indexOf("Paragraph") + "Paragraph".length;
    editor.ports?.setSelection(paragraphEnd, paragraphEnd);
    const selectionBefore = editor.ports?.getSelectionSnapshot();
    const undoDepthBefore = inspectCodeMirrorEditorForTesting(editor.ports!).undoDepth;

    await editor.render({}, second);
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("属性二"));
    await act(async () => {
      await Promise.resolve();
    });
    const probeAfterSwitch = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(editor.documentState.getSnapshot().markdown).toBe(MARKDOWN);
    expect(editor.ports?.getSelectionSnapshot()).toEqual(selectionBefore);
    expect(probeAfterSwitch.undoDepth).toBe(undoDepthBefore);
    const countAfterSwitch = probeAfterSwitch.wysiwyg.fullProjectionBuildCount;

    await pressEnter(editor.container);
    const probeAfterInput = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(probeAfterInput.markdown).not.toBe(MARKDOWN);
    expect(probeAfterInput.wysiwyg.fullProjectionBuildCount).toBe(countAfterSwitch);
    expect(probeAfterInput.undoDepth).toBe(undoDepthBefore + 1);
  });

  it("does not rebuild projection on the next ordinary input after an instance replacement that changes language", async () => {
    const first = await createScope("zh");
    first.instance.addResource("zh", "translation", "editor.frontmatter.title", "属性");
    const second = await createScope("en");
    second.instance.addResource("en", "translation", "editor.frontmatter.title", "Properties B");
    const editor = await mount(first);
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("属性"));

    const paragraphEnd = MARKDOWN.indexOf("Paragraph") + "Paragraph".length;
    editor.ports?.setSelection(paragraphEnd, paragraphEnd);
    const selectionBefore = editor.ports?.getSelectionSnapshot();
    const undoDepthBefore = inspectCodeMirrorEditorForTesting(editor.ports!).undoDepth;

    await editor.render({}, second);
    await vi.waitFor(() => expect(editor.summary()?.textContent).toBe("Properties B"));
    await act(async () => {
      await Promise.resolve();
    });
    const probeAfterSwitch = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(editor.documentState.getSnapshot().markdown).toBe(MARKDOWN);
    expect(editor.ports?.getSelectionSnapshot()).toEqual(selectionBefore);
    expect(probeAfterSwitch.undoDepth).toBe(undoDepthBefore);
    const countAfterSwitch = probeAfterSwitch.wysiwyg.fullProjectionBuildCount;

    await pressEnter(editor.container);
    const probeAfterInput = inspectCodeMirrorEditorForTesting(editor.ports!);
    expect(probeAfterInput.markdown).not.toBe(MARKDOWN);
    expect(probeAfterInput.wysiwyg.fullProjectionBuildCount).toBe(countAfterSwitch);
    expect(probeAfterInput.undoDepth).toBe(undoDepthBefore + 1);
  });
});
