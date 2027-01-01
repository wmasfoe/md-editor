/**
 * Bridge host i18n resource mutations to the editor's existing translator-input
 * tracking mechanism.
 *
 * AppEditor keeps a stable default translator per i18n instance that reads the
 * live `i18n.t`, so ordinary React renders no longer look like translator
 * changes. Real dictionary mutations still rotate that callback identity (via
 * an AppEditor revision) and request one non-history projection refresh through
 * the editor's instance-bound private channel.
 *
 * This helper observes the two real mutation channels of an i18next instance:
 * - `ResourceStore` `added` / `removed` events (also forwarded from backend loads);
 * - wrapped store mutators, because i18next's `{ silent: true }` path emits no event.
 *
 * Events are filtered to the active language hierarchy and default namespace,
 * coalesced into one microtask, and discarded after unsubscribe.
 */

type AnyListener = (...args: unknown[]) => void;

interface McpResourceStore {
  on?: (event: string, listener: AnyListener) => unknown;
  off?: (event: string, listener: AnyListener) => unknown;
  addResource?: (...args: unknown[]) => unknown;
  addResources?: (...args: unknown[]) => unknown;
  addResourceBundle?: (...args: unknown[]) => unknown;
  removeResourceBundle?: (...args: unknown[]) => unknown;
}

export interface EditorTranslationHost {
  readonly language?: string;
  readonly languages?: readonly string[];
  readonly options?: {
    readonly defaultNS?: string | readonly string[];
    readonly fallbackLng?: unknown;
  };
  readonly store?: McpResourceStore;
  on?: (event: string, listener: AnyListener) => unknown;
  off?: (event: string, listener: AnyListener) => unknown;
}

interface SharedStoreHook {
  readonly listeners: Set<AnyListener>;
  readonly restore: () => void;
}

const STORE_MUTATORS = [
  "addResource",
  "addResources",
  "addResourceBundle",
  "removeResourceBundle",
] as const;

const storeHooks = new WeakMap<object, SharedStoreHook>();

function notifyStoreListeners(hook: SharedStoreHook, args: readonly unknown[]): void {
  for (const listener of Array.from(hook.listeners)) {
    try {
      listener(...args);
    } catch {
      // A host observer failure must never break i18next resource mutation.
    }
  }
}

function installStoreHook(store: McpResourceStore): SharedStoreHook {
  const target = store as object;
  const record = store as unknown as Record<string, unknown>;
  const originals = new Map<
    string,
    { readonly hadOwn: boolean; readonly descriptor: PropertyDescriptor | undefined }
  >();
  const hook: SharedStoreHook = {
    listeners: new Set(),
    restore: () => {
      if (storeHooks.get(target) !== hook) return;
      storeHooks.delete(target);
      for (const [method, original] of originals) {
        if (original.hadOwn && original.descriptor) {
          Object.defineProperty(record, method, original.descriptor);
        } else {
          delete record[method];
        }
      }
    },
  };
  storeHooks.set(target, hook);
  for (const method of STORE_MUTATORS) {
    const original = record[method];
    if (typeof original !== "function") continue;
    const descriptor = Object.getOwnPropertyDescriptor(record, method);
    originals.set(method, {
      hadOwn: Object.prototype.hasOwnProperty.call(store, method),
      descriptor,
    });
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
      const result = (original as (...a: unknown[]) => unknown).apply(this, args);
      notifyStoreListeners(hook, args);
      return result;
    };
    Object.defineProperty(record, method, {
      value: wrapper,
      writable: true,
      configurable: true,
      enumerable: descriptor?.enumerable ?? false,
    });
  }
  return hook;
}

function subscribeStoreMutations(store: McpResourceStore, listener: AnyListener): () => void {
  const target = store as object;
  const hook = storeHooks.get(target) ?? installStoreHook(store);
  hook.listeners.add(listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = storeHooks.get(target);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.restore();
    }
  };
}

function collectFallbackLanguages(value: unknown, target: Set<string>): void {
  if (typeof value === "string") {
    target.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFallbackLanguages(item, target);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectFallbackLanguages(item, target);
    }
  }
}

function activeLanguages(instance: EditorTranslationHost): Set<string> {
  const languages = new Set<string>();
  if (typeof instance.language === "string" && instance.language) {
    languages.add(instance.language);
  }
  if (Array.isArray(instance.languages)) {
    for (const language of instance.languages) {
      if (typeof language === "string" && language) languages.add(language);
    }
  }
  collectFallbackLanguages(instance.options?.fallbackLng, languages);
  return languages;
}

function defaultNamespaces(instance: EditorTranslationHost): Set<string> {
  const configured = instance.options?.defaultNS;
  if (typeof configured === "string" && configured) return new Set([configured]);
  if (Array.isArray(configured)) {
    return new Set(
      configured.filter((ns): ns is string => typeof ns === "string" && ns.length > 0),
    );
  }
  return new Set(["translation"]);
}

function eventMatches(instance: EditorTranslationHost, args: readonly unknown[]): boolean {
  const [lng, ns] = args;
  if (typeof lng === "string" && lng.length > 0) {
    if (lng !== "cimode" && !activeLanguages(instance).has(lng)) return false;
  }
  if (typeof ns === "string" && ns.length > 0) {
    if (!defaultNamespaces(instance).has(ns)) return false;
  }
  return true;
}

function loadedMatches(instance: EditorTranslationHost, loaded: unknown): boolean {
  if (!loaded || typeof loaded !== "object") return true;
  const active = activeLanguages(instance);
  const namespaces = defaultNamespaces(instance);
  for (const [lng, loadedNamespaces] of Object.entries(loaded as Record<string, unknown>)) {
    if (lng !== "cimode" && !active.has(lng)) continue;
    if (loadedNamespaces && typeof loadedNamespaces === "object") {
      for (const ns of Object.keys(loadedNamespaces as Record<string, unknown>)) {
        if (namespaces.has(ns)) return true;
      }
    } else if (loadedNamespaces) {
      return true;
    }
  }
  return false;
}

export interface EditorTranslationRefreshOptions {
  /** Explicit host language prop; only then i18n language changes need a refresh here. */
  readonly getExplicitLanguage: () => string | undefined;
  /** Request one coalesced refresh for a real active dictionary change. */
  readonly requestRefresh: () => void;
}

export interface EditorTranslationSubscription {
  dispose(): void;
}

export function subscribeEditorTranslations(
  instance: EditorTranslationHost,
  options: EditorTranslationRefreshOptions,
): EditorTranslationSubscription {
  let disposed = false;
  let scheduled = false;
  let lastLanguage = instance.language;

  const runRefresh = (): void => {
    scheduled = false;
    if (disposed) return;
    options.requestRefresh();
  };

  const requestRefresh = (): void => {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(runRefresh);
  };

  const onResourceMutation: AnyListener = (...args) => {
    if (disposed) return;
    if (args.length > 0 && !eventMatches(instance, args)) return;
    requestRefresh();
  };

  const onLanguageChanged: AnyListener = (...args) => {
    if (disposed) return;
    const next = typeof args[0] === "string" ? args[0] : instance.language;
    const changed = next !== lastLanguage;
    if (typeof next === "string") lastLanguage = next;
    if (!changed) return;
    // Without an explicit host language prop, AppEditor forwards i18n.language
    // through CodeMirrorEditor's existing setLanguage effect (one compile).
    // With an explicit prop that value stays stable, so labels need this refresh.
    if (options.getExplicitLanguage() !== undefined) requestRefresh();
  };

  const onLoaded: AnyListener = (loaded) => {
    if (disposed) return;
    if (loadedMatches(instance, loaded)) requestRefresh();
  };

  const onInitialized: AnyListener = () => {
    if (!disposed) requestRefresh();
  };

  const cleanups: Array<() => void> = [];
  const attach = (
    target: { on?: (...args: never[]) => unknown; off?: (...args: never[]) => unknown } | undefined,
    event: string,
    handler: AnyListener,
  ): void => {
    if (!target?.on) return;
    (target.on as (event: string, listener: AnyListener) => unknown)(event, handler);
    cleanups.push(() => {
      try {
        (target.off as (event: string, listener: AnyListener) => unknown)?.(event, handler);
      } catch {
        // Ignore cleanup failures from third-party i18n shims.
      }
    });
  };

  attach(instance, "languageChanged", onLanguageChanged);
  attach(instance, "loaded", onLoaded);
  attach(instance, "initialized", onInitialized);
  const store = instance.store;
  if (store) {
    attach(
      store as unknown as {
        on?: (...args: never[]) => unknown;
        off?: (...args: never[]) => unknown;
      },
      "added",
      onResourceMutation,
    );
    attach(
      store as unknown as {
        on?: (...args: never[]) => unknown;
        off?: (...args: never[]) => unknown;
      },
      "removed",
      onResourceMutation,
    );
    cleanups.push(subscribeStoreMutations(store, onResourceMutation));
  }

  return {
    dispose() {
      disposed = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

/**
 * Instance-bound private channel shared with the editor's bridge. The editor
 * exposes it as a symbol property on the mounted ports object (never on the
 * public port interface or package exports) and dispatches one non-history
 * projection refresh using the existing refresh effect.
 */
const INTERNAL_REFRESH_EDITOR_MESSAGES = Symbol.for(
  "@md-editor/editor/internal:refresh-editor-messages",
);

type InternalRefreshHost = { readonly [key: symbol]: (() => void) | undefined };

export function requestEditorMessageRefresh(ports: object): boolean {
  const refresh = (ports as unknown as InternalRefreshHost)[INTERNAL_REFRESH_EDITOR_MESSAGES];
  if (typeof refresh !== "function") return false;
  refresh();
  return true;
}
