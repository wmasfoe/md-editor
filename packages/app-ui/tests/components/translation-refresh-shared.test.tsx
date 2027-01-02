// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import type { CodeMirrorEditorPorts } from "@md-editor/editor";
import { inspectCodeMirrorEditorForTesting } from "@md-editor/editor/react/testing";
import { createI18nScope, I18nextProvider, resources as bundledResources } from "@md-editor/i18n";
import { AppEditor } from "../../src/components/AppEditor";
import {
  subscribeEditorTranslations,
  type EditorTranslationHost,
} from "../../src/components/editor-translation-refresh";

const MARKDOWN = ["---", "title: Hello", "---", "", "# Heading", "", "Paragraph", ""].join("\n");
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

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  });
}

type Listener = (...args: unknown[]) => void;

class FakeEmitter {
  readonly listeners = new Map<string, Set<Listener>>();
  on(event: string, listener: Listener): this {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return this;
  }
  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of Array.from(this.listeners.get(event) ?? [])) listener(...args);
  }
}

class FakeStore extends FakeEmitter {
  addResource(
    lng: string,
    ns: string,
    key: string,
    _value: unknown,
    options: { readonly silent?: boolean } = {},
  ): void {
    if (!options.silent) this.emit("added", lng, ns, key, _value);
  }
  addResources(lng: string, ns: string, resources: Record<string, unknown>): void {
    if (Object.keys(resources).length > 0) this.emit("added", lng, ns, resources);
  }
  addResourceBundle(lng: string, ns: string, resources: Record<string, unknown>): void {
    this.emit("added", lng, ns, resources);
  }
  removeResourceBundle(lng: string, ns: string): void {
    this.emit("removed", lng, ns);
  }
}

class FakeInstance extends FakeEmitter implements EditorTranslationHost {
  language = "zh";
  languages = ["zh", "en"];
  readonly options = { defaultNS: "translation", fallbackLng: "en" };
  readonly store = new FakeStore();
}

async function createIsolatedScope(language: "zh" | "en" = "zh") {
  const scope = createI18nScope();
  // i18next ResourceStore keeps the init resources object by reference; clone it
  // so separately mounted editors mutate truly independent dictionaries.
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

async function mountEditor(scope: ReturnType<typeof createI18nScope>) {
  const documentState = createDocumentState({ markdown: MARKDOWN, mode: "wysiwyg" });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push({ root, container });
  let ports: CodeMirrorEditorPorts | null = null;
  await act(() =>
    root.render(
      createElement(
        I18nextProvider,
        { i18n: scope.instance },
        createElement(AppEditor, {
          document: documentState,
          onRendererPortsChange: (next: CodeMirrorEditorPorts | null) => {
            ports = next;
          },
        }),
      ),
    ),
  );
  const summary = () =>
    container.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary");
  await vi.waitFor(() => expect(summary()).not.toBeNull());
  return {
    root,
    container,
    summary,
    get ports() {
      return ports;
    },
  };
}

async function unmountRoot(root: Root, container: HTMLElement): Promise<void> {
  await act(() => root.unmount());
  container.remove();
  roots.splice(
    roots.findIndex((entry) => entry.root === root),
    1,
  );
}

function permutations3(): readonly (readonly [number, number, number])[] {
  return [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
}

describe("shared translation store subscriptions", () => {
  it("keeps remaining subscribers alive and restores the store for every dispose order", async () => {
    const prototypeAdd = Object.getPrototypeOf(new FakeStore()).addResource as unknown;
    for (const order of permutations3()) {
      const instance = new FakeInstance();
      const counters = [vi.fn(), vi.fn(), vi.fn()];
      const subscriptions = counters.map((requestRefresh) =>
        subscribeEditorTranslations(instance, {
          getExplicitLanguage: () => undefined,
          requestRefresh,
        }),
      );
      expect(Object.hasOwn(instance.store, "addResource")).toBe(true);

      instance.store.addResource("zh", "translation", "k", "v");
      await flushMicrotasks();
      for (const counter of counters) expect(counter).toHaveBeenCalledTimes(1);

      const active = new Set([0, 1, 2]);
      for (const [step, index] of order.entries()) {
        subscriptions[index]!.dispose();
        active.delete(index);
        for (const counter of counters) counter.mockClear();
        instance.store.addResource("zh", "translation", "next", String(step));
        await flushMicrotasks();
        for (const [candidate, counter] of counters.entries()) {
          expect(counter).toHaveBeenCalledTimes(active.has(candidate) ? 1 : 0);
        }
        expect(Object.hasOwn(instance.store, "addResource")).toBe(active.size > 0);
      }

      expect(Object.hasOwn(instance.store, "addResource")).toBe(false);
      expect(instance.store.addResource).toBe(prototypeAdd);
      for (const counter of counters) counter.mockClear();
      instance.store.addResource("zh", "translation", "after", "v");
      await flushMicrotasks();
      for (const counter of counters) expect(counter).not.toHaveBeenCalled();
    }
  });

  it("keeps two mounted editors subscribed to one shared instance across unmount order", async () => {
    const scope = createI18nScope();
    await scope.changeLanguage("zh");
    scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "共享属性");
    const mounted = [0, 1].map(() => {
      const documentState = createDocumentState({ markdown: MARKDOWN, mode: "wysiwyg" });
      const container = document.body.appendChild(document.createElement("div"));
      const root = createRoot(container);
      roots.push({ root, container });
      return { documentState, container, root };
    });
    for (const editor of mounted) {
      await act(() =>
        editor.root.render(
          createElement(
            I18nextProvider,
            { i18n: scope.instance },
            createElement(AppEditor, { document: editor.documentState }),
          ),
        ),
      );
    }
    const summaries = mounted.map((editor) =>
      editor.container.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary"),
    );
    await vi.waitFor(() => {
      for (const summary of summaries) expect(summary?.textContent).toBe("共享属性");
    });
    expect(Object.hasOwn(scope.instance.store, "addResource")).toBe(true);

    // Unmount the first editor; the remaining editor must still receive updates.
    await act(() => mounted[0]!.root.unmount());
    mounted[0]!.container.remove();
    roots.splice(
      roots.findIndex((entry) => entry.root === mounted[0]!.root),
      1,
    );
    await act(async () => {
      scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "剩余更新");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(
        mounted[1]!.container.querySelector<HTMLElement>(".cm-md-frontmatter-properties > summary")
          ?.textContent,
      ).toBe("剩余更新");
    });
    expect(Object.hasOwn(scope.instance.store, "addResource")).toBe(true);

    // Unmount the last editor; store wrappers/listeners must be fully restored.
    await act(() => mounted[1]!.root.unmount());
    mounted[1]!.container.remove();
    roots.splice(
      roots.findIndex((entry) => entry.root === mounted[1]!.root),
      1,
    );
    expect(Object.hasOwn(scope.instance.store, "addResource")).toBe(false);
    scope.instance.addResource("zh", "translation", "editor.frontmatter.title", "卸载后");
    await flushMicrotasks();
    expect(Object.hasOwn(scope.instance.store, "addResource")).toBe(false);
  });

  it("isolates two mounted editors on distinct i18n instances across updates and unmount order", async () => {
    for (const unmountFirst of [0, 1] as const) {
      const scopes = [await createIsolatedScope(), await createIsolatedScope()];
      scopes[0]!.instance.addResource(
        "zh",
        "translation",
        "editor.frontmatter.title",
        "实例 A 属性",
      );
      scopes[1]!.instance.addResource(
        "zh",
        "translation",
        "editor.frontmatter.title",
        "实例 B 属性",
      );
      const editors = [await mountEditor(scopes[0]!), await mountEditor(scopes[1]!)] as const;
      await vi.waitFor(() => {
        expect(editors[0].summary()?.textContent).toBe("实例 A 属性");
        expect(editors[1].summary()?.textContent).toBe("实例 B 属性");
      });
      const probe0 = () => inspectCodeMirrorEditorForTesting(editors[0].ports!);
      const probe1 = () => inspectCodeMirrorEditorForTesting(editors[1].ports!);
      const countB0 = probe1().wysiwyg.fullProjectionBuildCount;

      // Updating instance A refreshes only editor A; editor B keeps its own projection.
      await act(async () => {
        scopes[0]!.instance.addResource(
          "zh",
          "translation",
          "editor.frontmatter.title",
          "实例 A 更新",
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(editors[0].summary()?.textContent).toBe("实例 A 更新"));
      await flushMicrotasks();
      expect(editors[1].summary()?.textContent).toBe("实例 B 属性");
      expect(probe1().wysiwyg.fullProjectionBuildCount).toBe(countB0);
      const countA1 = probe0().wysiwyg.fullProjectionBuildCount;

      // Updating instance B refreshes only editor B.
      await act(async () => {
        scopes[1]!.instance.addResource(
          "zh",
          "translation",
          "editor.frontmatter.title",
          "实例 B 更新",
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => expect(editors[1].summary()?.textContent).toBe("实例 B 更新"));
      await flushMicrotasks();
      expect(editors[0].summary()?.textContent).toBe("实例 A 更新");
      expect(probe0().wysiwyg.fullProjectionBuildCount).toBe(countA1);
      expect(Object.hasOwn(scopes[0]!.instance.store, "addResource")).toBe(true);
      expect(Object.hasOwn(scopes[1]!.instance.store, "addResource")).toBe(true);

      const first = unmountFirst;
      const remaining = 1 - unmountFirst;
      await unmountRoot(editors[first].root, editors[first].container);
      // Unmounting one editor restores only its own store wrapper and keeps the other live.
      expect(Object.hasOwn(scopes[first]!.instance.store, "addResource")).toBe(false);
      expect(Object.hasOwn(scopes[remaining]!.instance.store, "addResource")).toBe(true);

      const remainingLabel = editors[remaining].summary()?.textContent;
      const remainingCount = inspectCodeMirrorEditorForTesting(editors[remaining].ports!).wysiwyg
        .fullProjectionBuildCount;
      await act(async () => {
        scopes[first]!.instance.addResource(
          "zh",
          "translation",
          "editor.frontmatter.title",
          "已卸载实例",
        );
        await Promise.resolve();
      });
      await flushMicrotasks();
      expect(editors[remaining].summary()?.textContent).toBe(remainingLabel);
      expect(
        inspectCodeMirrorEditorForTesting(editors[remaining].ports!).wysiwyg
          .fullProjectionBuildCount,
      ).toBe(remainingCount);

      await act(async () => {
        scopes[remaining]!.instance.addResource(
          "zh",
          "translation",
          "editor.frontmatter.title",
          "剩余实例更新",
        );
        await Promise.resolve();
      });
      await vi.waitFor(() =>
        expect(editors[remaining].summary()?.textContent).toBe("剩余实例更新"),
      );

      await unmountRoot(editors[remaining].root, editors[remaining].container);
      expect(Object.hasOwn(scopes[remaining]!.instance.store, "addResource")).toBe(false);
    }
  });
});
