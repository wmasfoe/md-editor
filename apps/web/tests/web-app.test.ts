import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { DEFAULT_SHOWCASE_MARKDOWN } from "../src/presets/showcase";
import {
  DEFAULT_WEB_SETTINGS,
  PRESET_PROVIDERS,
  saveDraft,
  loadSavedDraft,
  clearSavedDraft,
} from "../src/lib/web-settings";
import {
  BUILT_IN_LIGHT_THEME_OPTIONS,
  BUILT_IN_DARK_THEME_OPTIONS,
  builtInThemeCss,
} from "@md-editor/app-ui";
import { resolveEffectiveColorScheme } from "../src/lib/theme-manager";
import { bindWebKeyboardShortcuts, handleWebKeyboardEvent } from "../src/lib/keyboard-shortcuts";

describe("Web App Presets and Settings", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, String(value));
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key);
      }),
      clear: vi.fn(() => {
        store.clear();
      }),
      get length() {
        return store.size;
      },
      key: vi.fn((_index: number) => null),
    };
    vi.stubGlobal("localStorage", mockStorage);
    vi.stubGlobal("window", { localStorage: mockStorage });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("provides rich default showcase markdown with MDX callouts and GFM alerts", () => {
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain(":::tip");
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain(":::info");
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain(":::warning");
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain(":::danger");
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain("> [!NOTE]");
    expect(DEFAULT_SHOWCASE_MARKDOWN).toContain("Inkpoint");
  });

  it("supports saving, loading, and clearing draft markdown in localStorage", () => {
    saveDraft("## Test Draft Content");
    expect(loadSavedDraft()).toBe("## Test Draft Content");

    clearSavedDraft();
    expect(loadSavedDraft()).toBeNull();
  });

  it("defines supported AI preset providers", () => {
    const ids = PRESET_PROVIDERS.map((p) => p.id);
    expect(ids).toContain("deepseek");
    expect(ids).toContain("openai");
    expect(ids).toContain("anthropic");
    expect(ids).toContain("google");
    expect(ids).toContain("ollama");
  });

  it("defaults to system theme and disabled cloud AI", () => {
    expect(DEFAULT_WEB_SETTINGS.theme).toBe("system");
    expect(DEFAULT_WEB_SETTINGS.lightTheme).toBe("paper-light");
    expect(DEFAULT_WEB_SETTINGS.darkTheme).toBe("charcoal-dark");
    expect(DEFAULT_WEB_SETTINGS.fontSize).toBe(16);
    expect(DEFAULT_WEB_SETTINGS.ai.cloudEnabled).toBe(false);
    expect(DEFAULT_WEB_SETTINGS.ai.enabled).toBe(false);
  });
});

describe("Desktop Theme Reuse in Web", () => {
  it("includes all built-in desktop themes including Kami", () => {
    const lightIds = BUILT_IN_LIGHT_THEME_OPTIONS.map((o) => o.id);
    const darkIds = BUILT_IN_DARK_THEME_OPTIONS.map((o) => o.id);

    expect(lightIds).toEqual(["paper-light", "kami-light", "github-light", "gothic-light"]);
    expect(darkIds).toEqual(["charcoal-dark", "kami-dark", "night-dark"]);
  });

  it("generates CSS variable tokens for built-in themes", () => {
    for (const opt of [...BUILT_IN_LIGHT_THEME_OPTIONS, ...BUILT_IN_DARK_THEME_OPTIONS]) {
      const css = builtInThemeCss(opt.id);
      expect(css).toContain("--theme-bg");
      expect(css).toContain("--theme-text");
      expect(css).toContain("--theme-border");
    }
  });

  it("resolves effective color scheme correctly", () => {
    expect(resolveEffectiveColorScheme("dark")).toBe("dark");
    expect(resolveEffectiveColorScheme("light")).toBe("light");
  });
});

function createKeyEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    altKey: false,
    code: "KeyB",
    ctrlKey: false,
    key: "b",
    metaKey: true,
    shiftKey: false,
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe("Web Keyboard Shortcuts System", () => {
  it("handles shortcuts for sidebar, settings, save to storage, and AI", () => {
    const onToggleSidebar = vi.fn();
    const onOpenSettings = vi.fn();
    const onSave = vi.fn();
    const onTriggerAi = vi.fn();
    const onCloseOverlay = vi.fn();

    const handlers = {
      onToggleSidebar,
      onOpenSettings,
      onSave,
      onTriggerAi,
      onCloseOverlay,
    };

    // 1. Mod-/ 归编辑器内置（owner: "editor"）：web 的派发器必须放行，不能抢
    expect(handleWebKeyboardEvent(createKeyEvent({ code: "Slash", key: "/" }), handlers)).toBe(
      false,
    );

    // 2. Mod-Shift-B (Toggle Sidebar —— core 的 view.toggleSidebarPrimary)
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyB", key: "b", shiftKey: true }), handlers),
    ).toBe(true);
    expect(onToggleSidebar).toHaveBeenCalledTimes(1);

    // 3. Mod-, (Open Settings)
    expect(handleWebKeyboardEvent(createKeyEvent({ code: "Comma", key: "," }), handlers)).toBe(
      true,
    );
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // 4. Mod-s (Save to localStorage)
    expect(handleWebKeyboardEvent(createKeyEvent({ code: "KeyS", key: "s" }), handlers)).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);

    // 5. Mod-j (Trigger AI)
    expect(handleWebKeyboardEvent(createKeyEvent({ code: "KeyJ", key: "j" }), handlers)).toBe(true);
    expect(onTriggerAi).toHaveBeenCalledTimes(1);

    // 6. Escape (Close Overlay)
    expect(
      handleWebKeyboardEvent(createKeyEvent({ key: "Escape", metaKey: false }), handlers),
    ).toBe(true);
    expect(onCloseOverlay).toHaveBeenCalledTimes(1);

    // 7. Mod-b 必须归还给编辑器（加粗），web 不得再抢它当侧边栏
    onToggleSidebar.mockClear();
    expect(handleWebKeyboardEvent(createKeyEvent({ code: "KeyB", key: "b" }), handlers)).toBe(
      false,
    );
    expect(onToggleSidebar).not.toHaveBeenCalled();

    // 8. Mod-n (New Document)
    const onNewDocument = vi.fn();
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyN", key: "n" }), {
        ...handlers,
        onNewDocument,
      }),
    ).toBe(true);
    expect(onNewDocument).toHaveBeenCalledTimes(1);

    // 9. Mod-o (Open Document)
    const onOpenDocument = vi.fn();
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyO", key: "o" }), {
        ...handlers,
        onOpenDocument,
      }),
    ).toBe(true);
    expect(onOpenDocument).toHaveBeenCalledTimes(1);

    // 10. Mod-Alt-O (Open Folder). Mod-Shift-O 属于有序列表，不能再打开文件夹。
    const onOpenFolder = vi.fn();
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyO", key: "o", altKey: true }), {
        ...handlers,
        onOpenFolder,
      }),
    ).toBe(true);
    expect(onOpenFolder).toHaveBeenCalledTimes(1);
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyO", key: "O", shiftKey: true }), {
        ...handlers,
        onOpenFolder,
      }),
    ).toBe(false);
    expect(onOpenFolder).toHaveBeenCalledTimes(1);

    // 11. Mod-Shift-S (Export Document)
    const onExport = vi.fn();
    expect(
      handleWebKeyboardEvent(createKeyEvent({ code: "KeyS", key: "s", shiftKey: true }), {
        ...handlers,
        onExport,
      }),
    ).toBe(true);
    expect(onExport).toHaveBeenCalledTimes(1);
    const editorContent = {
      closest: (selector: string) => (selector === ".cm-content" ? {} : null),
    };
    expect(
      handleWebKeyboardEvent(
        createKeyEvent({
          code: "KeyS",
          key: "S",
          shiftKey: true,
          target: editorContent as unknown as EventTarget,
        }),
        { ...handlers, onExport },
      ),
    ).toBe(false);
    expect(
      handleWebKeyboardEvent(
        createKeyEvent({ code: "KeyS", key: "S", shiftKey: true, isComposing: true }),
        { ...handlers, onExport },
      ),
    ).toBe(false);
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it("binds and unbinds listener cleanly using target object", () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const mockTarget = { addEventListener, removeEventListener };

    const cleanup = bindWebKeyboardShortcuts(
      {
        onToggleSidebar: vi.fn(),
        onOpenSettings: vi.fn(),
        onSave: vi.fn(),
        onTriggerAi: vi.fn(),
        onCloseOverlay: vi.fn(),
      },
      mockTarget,
    );

    expect(addEventListener).toHaveBeenCalledWith("keydown", expect.any(Function), {
      capture: true,
    });

    cleanup();
    expect(removeEventListener).toHaveBeenCalledWith("keydown", expect.any(Function), {
      capture: true,
    });
  });
});
