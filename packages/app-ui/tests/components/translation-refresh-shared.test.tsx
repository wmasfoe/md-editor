// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDocumentState } from "@md-editor/core";
import { createI18nScope, I18nextProvider } from "@md-editor/i18n";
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
});
