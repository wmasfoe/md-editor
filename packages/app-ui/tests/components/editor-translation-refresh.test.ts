import { describe, expect, it, vi } from "vitest";
import {
  requestEditorMessageRefresh,
  subscribeEditorTranslations,
  type EditorTranslationHost,
} from "../../src/components/editor-translation-refresh";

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
  readonly data = new Map<string, unknown>();

  addResource(
    lng: string,
    ns: string,
    key: string,
    value: unknown,
    options: { readonly silent?: boolean } = {},
  ): void {
    this.data.set(`${lng}|${ns}|${key}`, value);
    if (!options.silent) this.emit("added", lng, ns, key, value);
  }

  addResources(
    lng: string,
    ns: string,
    resources: Record<string, unknown>,
    options: { readonly silent?: boolean } = {},
  ): void {
    for (const [key, value] of Object.entries(resources)) {
      this.addResource(lng, ns, key, value, { silent: true });
    }
    if (!options.silent) this.emit("added", lng, ns, resources);
  }

  addResourceBundle(
    lng: string,
    ns: string,
    resources: Record<string, unknown>,
    _deep?: boolean,
    _overwrite?: boolean,
    options: { readonly silent?: boolean } = {},
  ): void {
    for (const [key, value] of Object.entries(resources)) {
      this.data.set(`${lng}|${ns}|${key}`, value);
    }
    if (!options.silent) this.emit("added", lng, ns, resources);
  }

  removeResourceBundle(lng: string, ns: string): void {
    for (const key of Array.from(this.data.keys())) {
      if (key.startsWith(`${lng}|${ns}|`)) this.data.delete(key);
    }
    this.emit("removed", lng, ns);
  }
}

class FakeInstance extends FakeEmitter implements EditorTranslationHost {
  language = "zh";
  languages = ["zh", "en"];
  readonly options = { defaultNS: "translation", fallbackLng: "en" };
  readonly store = new FakeStore();
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

function subscribe(instance: FakeInstance, explicitLanguage?: string, requestRefresh = vi.fn()) {
  const subscription = subscribeEditorTranslations(instance, {
    getExplicitLanguage: () => explicitLanguage,
    requestRefresh,
  });
  return { subscription, requestRefresh };
}

describe("subscribeEditorTranslations", () => {
  it("coalesces same-batch resource events and silent mutations into one refresh", async () => {
    const instance = new FakeInstance();
    const { subscription, requestRefresh } = subscribe(instance);
    instance.store.addResource("zh", "translation", "editor.fold.expand", "展开");
    instance.store.addResourceBundle("zh", "translation", { "editor.fold.collapse": "收起" });
    instance.store.addResources("zh", "translation", { a: "一", b: "二" }, { silent: true });
    instance.store.removeResourceBundle("zh", "translation");
    instance.emit("loaded", { zh: { translation: true } });
    expect(requestRefresh).not.toHaveBeenCalled();
    await flushMicrotasks();
    expect(requestRefresh).toHaveBeenCalledTimes(1);
    subscription.dispose();
  });

  it("ignores inactive languages, unrelated namespaces and empty loads", async () => {
    const instance = new FakeInstance();
    const { subscription, requestRefresh } = subscribe(instance);
    instance.store.addResource("ja", "translation", "editor.fold.expand", "展開");
    instance.store.addResource("zh", "other", "key", "值");
    instance.store.addResourceBundle("ja", "other", { key: "x" }, undefined, undefined, {
      silent: true,
    });
    instance.store.removeResourceBundle("ja", "translation");
    instance.emit("loaded", { ja: { translation: true } });
    instance.emit("loaded", {});
    await flushMicrotasks();
    expect(requestRefresh).not.toHaveBeenCalled();

    // Active fallback language and namespace are real dictionary changes.
    instance.store.addResource("en", "translation", "editor.fold.expand", "Expand");
    await flushMicrotasks();
    expect(requestRefresh).toHaveBeenCalledTimes(1);
    subscription.dispose();
  });

  it("only refreshes languageChanged for explicit host language and real changes", async () => {
    const implicit = new FakeInstance();
    const implicitSub = subscribe(implicit);
    implicit.emit("languageChanged", "en");
    await flushMicrotasks();
    expect(implicitSub.requestRefresh).not.toHaveBeenCalled();
    // Same language event after an actual change is not another dictionary change.
    implicit.emit("languageChanged", "en");
    await flushMicrotasks();
    expect(implicitSub.requestRefresh).not.toHaveBeenCalled();
    implicitSub.subscription.dispose();

    const explicit = new FakeInstance();
    const explicitSub = subscribe(explicit, "zh");
    explicit.emit("languageChanged", "en");
    await flushMicrotasks();
    expect(explicitSub.requestRefresh).toHaveBeenCalledTimes(1);
    explicit.emit("languageChanged", "en");
    await flushMicrotasks();
    expect(explicitSub.requestRefresh).toHaveBeenCalledTimes(1);
    explicitSub.subscription.dispose();
  });

  it("refreshes on initialized and loaded active payloads", async () => {
    const instance = new FakeInstance();
    const { subscription, requestRefresh } = subscribe(instance);
    instance.emit("initialized");
    instance.emit("loaded", { zh: { translation: { editor: {} } } });
    await flushMicrotasks();
    expect(requestRefresh).toHaveBeenCalledTimes(1);
    subscription.dispose();
  });

  it("cancels queued work and restores shared store mutators after dispose", async () => {
    const instance = new FakeInstance();
    const originalAdd = Object.getPrototypeOf(instance.store).addResource as unknown;
    const first = subscribe(instance);
    const second = subscribe(instance, "zh");
    expect(Object.hasOwn(instance.store, "addResource")).toBe(true);

    first.subscription.dispose();
    expect(Object.hasOwn(instance.store, "addResource")).toBe(true);
    instance.store.addResource("zh", "translation", "after-first-dispose", "值");
    await flushMicrotasks();
    expect(first.requestRefresh).not.toHaveBeenCalled();
    expect(second.requestRefresh).toHaveBeenCalledTimes(1);

    // Queued microtask from the last subscriber is discarded after dispose.
    second.requestRefresh.mockClear();
    instance.store.addResource("zh", "translation", "queued", "值");
    second.subscription.dispose();
    await flushMicrotasks();
    expect(second.requestRefresh).not.toHaveBeenCalled();
    expect(Object.hasOwn(instance.store, "addResource")).toBe(false);
    expect(instance.store.addResource).toBe(originalAdd);

    instance.store.addResource("zh", "translation", "after-all-dispose", "值");
    await flushMicrotasks();
    expect(first.requestRefresh).not.toHaveBeenCalled();
    expect(second.requestRefresh).not.toHaveBeenCalled();
  });

  it("disposes idempotently", async () => {
    const instance = new FakeInstance();
    const { subscription, requestRefresh } = subscribe(instance);
    subscription.dispose();
    subscription.dispose();
    instance.store.addResource("zh", "translation", "key", "值");
    await flushMicrotasks();
    expect(requestRefresh).not.toHaveBeenCalled();
  });
});

describe("requestEditorMessageRefresh", () => {
  it("invokes only the instance-bound private channel when present", () => {
    const symbol = Symbol.for("@md-editor/editor/internal:refresh-editor-messages");
    const refresh = vi.fn();
    expect(requestEditorMessageRefresh({})).toBe(false);
    expect(requestEditorMessageRefresh({ [symbol]: refresh })).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
