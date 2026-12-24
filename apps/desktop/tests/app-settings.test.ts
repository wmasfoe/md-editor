import { afterEach, describe, expect, it, vi } from "vitest";
import { WYSIWYG_FONT_SIZE_MAX, WYSIWYG_FONT_SIZE_MIN } from "@md-editor/app-ui";
import { DEFAULT_SHORTCUT_TEMPLATES } from "../src/app/settings/shortcuts/defaults";
import {
  createAppThemePreviewSession,
  createAppEditorPreviewSession,
  createDefaultSettings,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_EDITOR_DISPLAY_SETTINGS,
  DEFAULT_PLUGIN_SETTINGS,
  DEFAULT_THEME_SETTINGS,
  DEFAULT_UPDATE_SETTINGS,
  keyboardShortcutLabel,
  normalizeAiSettings,
  normalizeEditorDisplaySettings,
  normalizeLanguageSetting,
  normalizePluginSettings,
  normalizeSettings,
  normalizeAppTheme,
  normalizeUpdateSettings,
  normalizeWysiwygFontSize,
  normalizeShortcutKey,
  listenToAppSettingsChanged,
  listenToAppLanguagePreviewChanged,
  listenToAppThemePreviewChanged,
  listenToAppEditorPreviewChanged,
  loadAppSettings,
  publishAppLanguagePreview,
  saveAppSettings,
  shortcutKeyFromKeyboardEvent,
  validateAssetsDirectory,
} from "../src/app/settings/app-settings";
import {
  isUpdateActionBusy,
  isUpdateReadyToApply,
  shouldShowEditorUpdateAction,
} from "../src/app/updates/update-status";

describe("app settings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the default settings aligned with editable shortcuts", () => {
    const settings = createDefaultSettings();

    expect(settings.assetsDirectory).toBe("assets");
    expect(settings.editor).toEqual(DEFAULT_EDITOR_DISPLAY_SETTINGS);
    expect(settings.theme).toEqual(DEFAULT_THEME_SETTINGS);
    expect(settings.ai.enabled).toBe(false);
    expect(settings.ai.cloudEnabled).toBe(false);
    expect(settings.ai.settingsVersion).toBe(2);
    expect(settings.ai.features).toEqual({
      backgroundProcessing: false,
      continuation: true,
      editing: true,
    });
    expect(settings.ai.localModel).toEqual({
      enabled: false,
      modelId: "md-editor-writer-standard",
      version: null,
      latestVersion: null,
      hasUpdate: false,
      status: "not-downloaded",
      downloadedBytes: 0,
      totalBytes: 0,
      error: null,
    });
    expect(settings.update).toEqual(DEFAULT_UPDATE_SETTINGS);
    expect(settings.plugins).toEqual(DEFAULT_PLUGIN_SETTINGS);
    expect(settings.shortcuts.map((shortcut) => shortcut.id)).toEqual([
      "editor.find",
      "editor.replace",
      "format.bold",
      "format.italic",
      "format.strikethrough",
      "format.inlineCode",
      "format.highlight",
      "format.codeBlock",
      "format.blockquote",
      "format.bulletList",
      "format.orderedList",
      "format.taskList",
      "format.heading1",
      "format.heading2",
      "format.heading3",
      "format.heading4",
      "format.heading5",
      "format.heading6",
      "format.paragraph",
      "view.toggleSource",
      "view.toggleSidebarPrimary",
      "settings.open",
      "file.openFolder",
      "mdx.openComponentMenu",
      "table.insert",
      "ai.continueWriting",
      "ai.fixGrammar",
      // S8：块操作快捷键（与 defaults.ts 顺序一致）
      "block.moveUp",
      "block.moveDown",
      "block.duplicate",
      "block.delete",
      "lint.run",
      "lint.fixAll",
    ]);
  });

  it("normalizes update settings for old and partial settings payloads", () => {
    expect(normalizeUpdateSettings(undefined)).toEqual({
      automaticCheck: true,
      automaticDownload: true,
    });
    expect(normalizeUpdateSettings({})).toEqual({
      automaticCheck: true,
      automaticDownload: true,
    });
    expect(
      normalizeUpdateSettings({
        automaticCheck: false,
        automaticDownload: true,
      }),
    ).toEqual({
      automaticCheck: false,
      automaticDownload: true,
    });
    expect(
      normalizeUpdateSettings({
        automaticCheck: true,
        automaticDownload: false,
      }),
    ).toEqual({
      automaticCheck: true,
      automaticDownload: false,
    });
  });

  it("normalizes editor display settings with code block line numbers off by default", () => {
    expect(normalizeEditorDisplaySettings(undefined)).toEqual({
      showCodeBlockLineNumbers: false,
      showInlineStyleMarkers: false,
      enableMarkdownLint: true,
      wysiwygFontSize: 17,
      proseFontFamily: "",
      codeFontFamily: "",
    });
    expect(normalizeEditorDisplaySettings({ showCodeBlockLineNumbers: true })).toEqual({
      showCodeBlockLineNumbers: true,
      showInlineStyleMarkers: false,
      enableMarkdownLint: true,
      wysiwygFontSize: 17,
      proseFontFamily: "",
      codeFontFamily: "",
    });
    expect(
      normalizeEditorDisplaySettings({
        showCodeBlockLineNumbers: "true",
        wysiwygFontSize: "20",
        proseFontFamily: "lxgw-wenkai",
        codeFontFamily: "jetbrains-mono",
      }),
    ).toEqual({
      showCodeBlockLineNumbers: false,
      showInlineStyleMarkers: false,
      enableMarkdownLint: true,
      wysiwygFontSize: 20,
      proseFontFamily: "lxgw-wenkai",
      codeFontFamily: "jetbrains-mono",
    });
    expect(
      normalizeEditorDisplaySettings({
        enableMarkdownLint: false,
      }),
    ).toMatchObject({
      enableMarkdownLint: false,
    });
    // T-30：只接受布尔 true；非布尔（如字符串 "true"）一律关闭。
    expect(normalizeEditorDisplaySettings({ showInlineStyleMarkers: true })).toMatchObject({
      showInlineStyleMarkers: true,
    });
    expect(normalizeEditorDisplaySettings({ showInlineStyleMarkers: "true" })).toMatchObject({
      showInlineStyleMarkers: false,
    });
    expect(normalizeEditorDisplaySettings({ wysiwygFontSize: 8 }).wysiwygFontSize).toBe(13);
    expect(normalizeEditorDisplaySettings({ wysiwygFontSize: 40 }).wysiwygFontSize).toBe(22);
    expect(normalizeEditorDisplaySettings({ wysiwygFontSize: "bad" }).wysiwygFontSize).toBe(17);
  });

  it("钳位区间锚定 app-ui 的共享字号常量而非本地魔法数", () => {
    // 字号区间的唯一事实来源是 `@md-editor/app-ui` 的 editor-fonts.ts（设置页步进器的
    // min/max 也用同一对常量）。这条用例锁定「钳位结果 === 共享常量」：一旦有人把
    // defaults.ts 改回字面量，或只改了 editor-fonts.ts 的 MIN/MAX 而忘了 defaults.ts，
    // 两侧就会漂移，这里会立刻变红。
    expect(normalizeWysiwygFontSize(999)).toBe(WYSIWYG_FONT_SIZE_MAX);
    expect(normalizeWysiwygFontSize(1)).toBe(WYSIWYG_FONT_SIZE_MIN);
    expect(normalizeWysiwygFontSize(WYSIWYG_FONT_SIZE_MIN - 1)).toBe(WYSIWYG_FONT_SIZE_MIN);
    expect(normalizeWysiwygFontSize(WYSIWYG_FONT_SIZE_MAX + 1)).toBe(WYSIWYG_FONT_SIZE_MAX);
    // 区间内部只做四舍五入，不夹带其它隐式修正。
    expect(normalizeWysiwygFontSize(17.6)).toBe(18);
    // 回退默认值必须落在合法区间内，否则 `Number.isFinite` 失败分支会写回非法字号；
    // 同时它也要与设置页步进器的区间自洽。
    expect(DEFAULT_EDITOR_DISPLAY_SETTINGS.wysiwygFontSize).toBeGreaterThanOrEqual(
      WYSIWYG_FONT_SIZE_MIN,
    );
    expect(DEFAULT_EDITOR_DISPLAY_SETTINGS.wysiwygFontSize).toBeLessThanOrEqual(
      WYSIWYG_FONT_SIZE_MAX,
    );
  });

  it("normalizes product-facing shortcut text to runtime keymaps", () => {
    expect(normalizeShortcutKey("Command+Shift+B")).toBe("Mod-Shift-B");
    expect(normalizeShortcutKey("Ctrl+/")).toBe("Mod-/");
    expect(normalizeShortcutKey("Command+Option+Space")).toBe("Mod-Alt-Space");
    expect(normalizeShortcutKey("Option+Command+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Ctrl+Alt+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Super+Alt+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Mod-Shift-B")).toBe("Mod-Shift-B");
    expect(normalizeShortcutKey("Mod-Alt-T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("mod-alt-t")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Shift-Alt-L")).toBe("Shift-Alt-L");
    expect(normalizeShortcutKey("Option+Shift+L")).toBe("Shift-Alt-L");
    expect(normalizeShortcutKey("Alt+Shift+L")).toBe("Shift-Alt-L");
    expect(normalizeShortcutKey("Shift-Alt-F")).toBe("Shift-Alt-F");
    expect(normalizeShortcutKey("Option+Shift+F")).toBe("Shift-Alt-F");
  });

  it("formats keyboard shortcut labels correctly for macOS, Windows, and Linux", () => {
    // macOS: Control -> Option -> Command -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "mac")).toBe("Option+Command+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "mac")).toBe("Command+Shift+B");
    expect(keyboardShortcutLabel("Mod-Shift-Alt-B", "mac")).toBe("Option+Command+Shift+B");
    expect(keyboardShortcutLabel("Mod-/", "mac")).toBe("Command+/");
    expect(keyboardShortcutLabel("Control-Mod-Alt-T", "mac")).toBe("Control+Option+Command+T");

    // Windows: Ctrl -> Win -> Alt -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "windows")).toBe("Ctrl+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "windows")).toBe("Ctrl+Shift+B");
    expect(keyboardShortcutLabel("Ctrl-Win-Alt-T", "windows")).toBe("Ctrl+Win+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-Alt-T", "windows")).toBe("Ctrl+Alt+Shift+T");

    // Linux: Ctrl -> Super -> Alt -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "linux")).toBe("Ctrl+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "linux")).toBe("Ctrl+Shift+B");
    expect(keyboardShortcutLabel("Ctrl-Super-Alt-T", "linux")).toBe("Ctrl+Super+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-Alt-T", "linux")).toBe("Ctrl+Alt+Shift+T");

    // Single keys and edge cases
    expect(keyboardShortcutLabel("F11", "mac")).toBe("F11");
    expect(keyboardShortcutLabel("", "mac")).toBe("");
  });

  it("rejects shortcuts without a primary modifier", () => {
    expect(normalizeShortcutKey("Shift+B")).toBeNull();
    expect(normalizeShortcutKey("Shift-B")).toBeNull();
    expect(normalizeShortcutKey("Command")).toBeNull();
    expect(normalizeShortcutKey("Option")).toBeNull();
  });

  it("captures shortcut combinations from keyboard events", () => {
    expect(
      shortcutKeyFromKeyboardEvent({
        altKey: false,
        code: "KeyB",
        ctrlKey: false,
        key: "b",
        metaKey: true,
        shiftKey: true,
      } as KeyboardEvent),
    ).toBe("Mod-Shift-B");
    expect(
      shortcutKeyFromKeyboardEvent({
        altKey: false,
        code: "Slash",
        ctrlKey: true,
        key: "/",
        metaKey: false,
        shiftKey: false,
      } as KeyboardEvent),
    ).toBe("Mod-/");
    expect(
      shortcutKeyFromKeyboardEvent({
        altKey: true,
        code: "KeyT",
        ctrlKey: false,
        key: "†",
        metaKey: true,
        shiftKey: false,
      } as KeyboardEvent),
    ).toBe("Mod-Alt-T");
  });

  it("does not capture shortcut text while the IME is composing text", () => {
    expect(
      shortcutKeyFromKeyboardEvent({
        altKey: false,
        code: "KeyA",
        ctrlKey: false,
        isComposing: true,
        key: "a",
        keyCode: 65,
        metaKey: true,
        shiftKey: true,
      } as KeyboardEvent),
    ).toBeNull();
    expect(
      shortcutKeyFromKeyboardEvent({
        altKey: false,
        code: "KeyA",
        ctrlKey: false,
        isComposing: false,
        key: "a",
        keyCode: 229,
        metaKey: true,
        shiftKey: true,
      } as KeyboardEvent),
    ).toBeNull();
  });

  it("allows relative asset directories with ./, ../, and ${filename}", () => {
    expect(validateAssetsDirectory("images/posts")).toBe("images/posts");
    expect(validateAssetsDirectory("./assets")).toBe("./assets");
    expect(validateAssetsDirectory("./imgs")).toBe("./imgs");
    expect(validateAssetsDirectory("../imgs")).toBe("../imgs");
    expect(validateAssetsDirectory("./${filename}.assets")).toBe("./${filename}.assets");
    expect(validateAssetsDirectory("/tmp/assets")).toBeNull();
    expect(validateAssetsDirectory("C:/assets")).toBeNull();
    expect(validateAssetsDirectory(".")).toBeNull();
    expect(validateAssetsDirectory("..")).toBeNull();
  });

  it("normalizes persisted theme choices", () => {
    expect(
      normalizeAppTheme({
        mode: "dark",
        light: {
          source: "builtin",
          builtinTheme: "github-light",
          customCssPath: null,
        },
        dark: {
          source: "custom",
          builtinTheme: "night-dark",
          customCssPath: "/tmp/md-editor-dark.css",
        },
      }),
    ).toEqual({
      mode: "dark",
      light: {
        source: "builtin",
        builtinTheme: "github-light",
        customCssPath: null,
      },
      dark: {
        source: "custom",
        builtinTheme: "night-dark",
        customCssPath: "/tmp/md-editor-dark.css",
      },
    });
    expect(
      normalizeAppTheme({
        mode: "neon",
        light: {
          source: "rainbow",
          builtinTheme: "unknown",
          customCssPath: 42,
        },
      }),
    ).toEqual(DEFAULT_THEME_SETTINGS);
    expect(
      normalizeAppTheme({
        mode: "light",
        light: {
          source: "builtin",
          builtinTheme: "default-light",
          customCssPath: null,
        },
      }),
    ).toEqual({
      ...DEFAULT_THEME_SETTINGS,
      mode: "light",
    });
    expect(
      normalizeAppTheme({
        mode: "system",
        lightCssPath: "/tmp/md-editor-light.css",
        darkCssPath: "/tmp/md-editor-dark.css",
      }),
    ).toEqual({
      ...DEFAULT_THEME_SETTINGS,
      light: {
        ...DEFAULT_THEME_SETTINGS.light,
        source: "custom",
        customCssPath: "/tmp/md-editor-light.css",
      },
      dark: {
        ...DEFAULT_THEME_SETTINGS.dark,
        source: "custom",
        customCssPath: "/tmp/md-editor-dark.css",
      },
    });
    expect(normalizeAppTheme("typora-dark")).toEqual(DEFAULT_THEME_SETTINGS);
  });

  it("publishes sequenced preview events for one settings session", async () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);

    const previews: unknown[] = [];
    const dispose = listenToAppThemePreviewChanged((event) => previews.push(event));
    const session = createAppThemePreviewSession({ sessionId: "settings-test" });

    await session.publish({
      ...DEFAULT_THEME_SETTINGS,
      mode: "light",
    });
    await session.publish(null);
    dispose?.();

    expect(previews).toEqual([
      {
        sessionId: "settings-test",
        sequence: 1,
        theme: {
          ...DEFAULT_THEME_SETTINGS,
          mode: "light",
        },
      },
      {
        sessionId: "settings-test",
        sequence: 2,
        theme: null,
      },
    ]);
  });

  it("publishes sequenced editor display preview events for one settings session", async () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);

    const previews: unknown[] = [];
    const dispose = listenToAppEditorPreviewChanged((event) => previews.push(event));
    const session = createAppEditorPreviewSession({ sessionId: "settings-editor-test" });

    await session.publish({
      ...DEFAULT_EDITOR_DISPLAY_SETTINGS,
      wysiwygFontSize: 20,
      proseFontFamily: "Inter",
    });
    await session.publish(null);
    dispose?.();

    expect(previews).toEqual([
      {
        sessionId: "settings-editor-test",
        sequence: 1,
        editor: {
          ...DEFAULT_EDITOR_DISPLAY_SETTINGS,
          wysiwygFontSize: 20,
          proseFontFamily: "Inter",
        },
      },
      {
        sessionId: "settings-editor-test",
        sequence: 2,
        editor: null,
      },
    ]);
  });

  it("persists edited settings and publishes the saved normalized value", async () => {
    const events = new EventTarget();
    const values = new Map<string, string>();
    vi.stubGlobal("window", events);
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });

    const savedEvents: unknown[] = [];
    const dispose = listenToAppSettingsChanged((settings) => savedEvents.push(settings));
    const edited = {
      ...createDefaultSettings(),
      assetsDirectory: "images/posts",
      editor: {
        showCodeBlockLineNumbers: true,
        wysiwygFontSize: 20,
      },
      theme: {
        ...DEFAULT_THEME_SETTINGS,
        mode: "dark" as const,
      },
      update: {
        automaticCheck: false,
        automaticDownload: false,
      },
    };

    const saved = await saveAppSettings(edited);
    const reloaded = await loadAppSettings();
    dispose?.();

    expect(reloaded).toEqual(saved);
    expect(savedEvents).toEqual([saved]);
    expect(saved.theme.mode).toBe("dark");
    expect(saved.editor.wysiwygFontSize).toBe(20);
    expect(saved.assetsDirectory).toBe("images/posts");
  });

  it("persists and reloads multi-protocol AI endpoint configuration including apiKey and custom model", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });

    const customSettings: AppSettings = {
      ...createDefaultSettings(),
      ai: {
        ...createDefaultSettings().ai,
        provider: "openai",
        features: { ...createDefaultSettings().ai.features, backgroundProcessing: true },
        endpoints: {
          openai: {
            baseUrl: "https://api.deepseek.com",
            model: "deepseek-chat",
            apiKey: "sk-my-secret-key-12345",
          },
          anthropic: {
            baseUrl: "https://api.anthropic.com",
            model: "claude-3-7-sonnet",
            apiKey: "sk-ant-test-key",
          },
          google: {
            baseUrl: "https://generativelanguage.googleapis.com",
            model: "gemini-2.5-flash",
            apiKey: "AIzaSyTestKey",
          },
        },
      },
    };

    await saveAppSettings(customSettings);
    const reloaded = await loadAppSettings();

    expect(reloaded.ai.endpoints.openai.apiKey).toBe("sk-my-secret-key-12345");
    expect(reloaded.ai.endpoints.openai.model).toBe("deepseek-chat");
    expect(reloaded.ai.endpoints.openai.baseUrl).toBe("https://api.deepseek.com");
    expect(reloaded.ai.endpoints.anthropic.apiKey).toBe("sk-ant-test-key");
    expect(reloaded.ai.endpoints.google.apiKey).toBe("AIzaSyTestKey");
    expect(reloaded.ai.openAiCompatible?.apiKey).toBe("sk-my-secret-key-12345");
    expect(reloaded.ai.features.backgroundProcessing).toBe(true);
  });

  it("normalizes and preserves all supported language settings including zh-Hant and ja", () => {
    expect(normalizeLanguageSetting("zh")).toBe("zh");
    expect(normalizeLanguageSetting("zh-Hant")).toBe("zh-Hant");
    expect(normalizeLanguageSetting("en")).toBe("en");
    expect(normalizeLanguageSetting("ja")).toBe("ja");
    expect(normalizeLanguageSetting("system")).toBe("system");
    expect(normalizeLanguageSetting("unsupported")).toBe("system");
    expect(normalizeLanguageSetting(null)).toBe("system");
    expect(normalizeLanguageSetting(undefined)).toBe("system");

    expect(normalizeSettings({ language: "zh-Hant" }).language).toBe("zh-Hant");
    expect(normalizeSettings({ language: "ja" }).language).toBe("ja");
    expect(normalizeSettings({ language: "zh" }).language).toBe("zh");
    expect(normalizeSettings({ language: "en" }).language).toBe("en");
    expect(normalizeSettings({ language: "system" }).language).toBe("system");
    expect(normalizeSettings({ language: "unknown" }).language).toBe("system");
  });

  it("persists zh-Hant and ja language settings without reverting to system", async () => {
    const events = new EventTarget();
    const values = new Map<string, string>();
    vi.stubGlobal("window", events);
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });

    const defaultSettings = createDefaultSettings();

    // 繁体中文保存与读取
    const savedZhHant = await saveAppSettings({
      ...defaultSettings,
      language: "zh-Hant",
    });
    expect(savedZhHant.language).toBe("zh-Hant");
    const reloadedZhHant = await loadAppSettings();
    expect(reloadedZhHant.language).toBe("zh-Hant");

    // 日语保存与读取
    const savedJa = await saveAppSettings({
      ...defaultSettings,
      language: "ja",
    });
    expect(savedJa.language).toBe("ja");
    const reloadedJa = await loadAppSettings();
    expect(reloadedJa.language).toBe("ja");
  });

  it("delivers language preview events and passes null on preview reset", async () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);

    const received: (string | null)[] = [];
    const dispose = listenToAppLanguagePreviewChanged((lang) => {
      received.push(lang);
    });

    await publishAppLanguagePreview("zh-Hant");
    await publishAppLanguagePreview("ja");
    await publishAppLanguagePreview(null);
    dispose?.();

    expect(received).toEqual(["zh-Hant", "ja", null]);
  });

  it("persists AI cloudEnabled and settingsVersion without regressing to legacy single switch", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });
    const custom: AppSettings = {
      ...createDefaultSettings(),
      ai: {
        ...createDefaultSettings().ai,
        cloudEnabled: true,
        enabled: true,
        settingsVersion: 2,
        endpoints: {
          ...createDefaultSettings().ai.endpoints,
          openai: {
            baseUrl: "https://api.openai.com/v1",
            model: "gpt-4.1-mini",
            apiKey: "sk-test",
          },
        },
      },
    };
    await saveAppSettings(custom);
    const reloaded = await loadAppSettings();
    expect(reloaded.ai.cloudEnabled).toBe(true);
    expect(reloaded.ai.settingsVersion).toBe(2);
    expect(reloaded.ai.enabled).toBe(true);
  });

  it("normalizes DeepSeek provider settings into openai protocol endpoint", () => {
    expect(
      normalizeAiSettings({
        provider: "deepseek",
      }).endpoints.openai.baseUrl,
    ).toBe(DEFAULT_DEEPSEEK_BASE_URL);
  });

  it("keeps editor update action visibility in pure status helpers", () => {
    expect(
      shouldShowEditorUpdateAction({
        currentVersion: "0.3.0",
        state: "available",
        latestVersion: "0.3.1",
      }),
    ).toBe(true);
    expect(
      isUpdateReadyToApply({
        currentVersion: "0.3.0",
        state: "downloaded",
        latestVersion: "0.3.1",
      }),
    ).toBe(true);
    expect(
      isUpdateActionBusy({
        currentVersion: "0.3.0",
        state: "downloading",
        latestVersion: "0.3.1",
      }),
    ).toBe(true);
  });

  it("normalizes plugin settings with fallback defaults and respects boolean flags", () => {
    expect(normalizePluginSettings(null)).toEqual(DEFAULT_PLUGIN_SETTINGS);
    expect(normalizePluginSettings({})).toEqual(DEFAULT_PLUGIN_SETTINGS);
    expect(normalizePluginSettings({ enabled: "invalid" })).toEqual(DEFAULT_PLUGIN_SETTINGS);

    const custom = normalizePluginSettings({
      enabled: {
        "markdown.math": false,
        "markdown.mermaid": true,
        "markdown.directive": false,
        "unknown.plugin": true,
      },
    });

    expect(custom.enabled["markdown.math"]).toBe(false);
    expect(custom.enabled["markdown.mermaid"]).toBe(true);
    expect(custom.enabled["markdown.directive"]).toBe(false);
    expect(custom.enabled["unknown.plugin"]).toBe(true);
  });

  it("formats keyboardShortcutLabel according to platform modifier conventions", () => {
    // macOS: Control -> Option -> Command -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "mac")).toBe("Option+Command+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "mac")).toBe("Command+Shift+B");
    expect(keyboardShortcutLabel("Ctrl-Alt-Mod-Shift-B", "mac")).toBe(
      "Control+Option+Command+Shift+B",
    );

    // Windows: Ctrl -> Win -> Alt -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "windows")).toBe("Ctrl+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "windows")).toBe("Ctrl+Shift+B");
    expect(keyboardShortcutLabel("Ctrl-Win-Alt-Shift-B", "windows")).toBe("Ctrl+Win+Alt+Shift+B");

    // Linux: Ctrl -> Super -> Alt -> Shift
    expect(keyboardShortcutLabel("Mod-Alt-T", "linux")).toBe("Ctrl+Alt+T");
    expect(keyboardShortcutLabel("Mod-Shift-B", "linux")).toBe("Ctrl+Shift+B");
    expect(keyboardShortcutLabel("Ctrl-Win-Alt-Shift-B", "linux")).toBe("Ctrl+Super+Alt+Shift+B");
  });

  it("normalizes user-facing shortcut strings into canonical keymap format", () => {
    expect(normalizeShortcutKey("Option+Command+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Command+Option+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Ctrl+Alt+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Alt+Ctrl+T")).toBe("Mod-Alt-T");
    expect(normalizeShortcutKey("Command+Shift+B")).toBe("Mod-Shift-B");
    expect(normalizeShortcutKey("Ctrl+Shift+B")).toBe("Mod-Shift-B");
  });
});

/**
 * S8（编辑器交互 bug 批）：快捷键**占用守卫**。
 *
 * 原生菜单侧由 Rust 的 `menu_accelerator_collision_tests` 锁定（含大小写不敏感自证）；
 * 此处锁定 JS keymap 侧 —— 同一教训：**大小写差异不构成区分**
 *（用户看到的键位一样，且原生加速键解析会 to_uppercase）。
 */
describe("默认快捷键占用守卫（S8）", () => {
  it("默认键按大小写不敏感归一后必须两两不同", () => {
    const seen = new Map<string, string>();
    for (const template of DEFAULT_SHORTCUT_TEMPLATES) {
      const normalized = template.defaultKey.toUpperCase();
      const previous = seen.get(normalized);
      expect(
        previous,
        `快捷键冲突：${template.id} 与 ${previous} 都用 ${template.defaultKey}`,
      ).toBeUndefined();
      seen.set(normalized, template.id);
    }
  });

  it("id 唯一且与 commandId 同名（Rust 菜单加速键按同 id 读取设置）", () => {
    const ids = DEFAULT_SHORTCUT_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size, "id 必须唯一").toBe(ids.length);
    for (const template of DEFAULT_SHORTCUT_TEMPLATES) {
      expect(template.commandId, `${template.id} 的 commandId 应与 id 同名`).toBe(template.id);
    }
  });

  it("搬家后的 id 与模版保持同源：旧设置里的自定义 file.openFolder 仍生效，缺失的 settings.open 回落到默认", () => {
    // 这轮把 12 条命令的注册从 core 搬到应用层，但 id 与默认 chord 一字未改 ——
    // 判据就是这条：旧版本写下的设置（含自定义键、缺条目）在新版本仍然按原 id 命中。
    const preChangeSettings = {
      shortcuts: [
        // 旧文件里的自定义绑键（id 与搬家后的宿主命令完全同名）
        { id: "file.openFolder", commandId: "file.openFolder", key: "Mod-Shift-U" },
        // settings.open 在旧文件里缺失：必须回落到模版默认值，而不是空串
      ],
    };

    const normalized = normalizeSettings(preChangeSettings);
    const byId = new Map(normalized.shortcuts.map((shortcut) => [shortcut.id, shortcut.key]));
    const openFolderDefault = DEFAULT_SHORTCUT_TEMPLATES.find(
      (template) => template.id === "file.openFolder",
    );
    const settingsDefault = DEFAULT_SHORTCUT_TEMPLATES.find(
      (template) => template.id === "settings.open",
    );

    expect(byId.get("file.openFolder")).toBe("Mod-Shift-U");
    expect(byId.get("file.openFolder")).not.toBe(openFolderDefault?.defaultKey);
    expect(byId.get("settings.open")).toBe(settingsDefault?.defaultKey);
    expect(byId.get("settings.open")).toBe("Mod-,");
  });

  it("所有默认快捷键均能通过 normalizeShortcutKey 并在跨平台标签中往返", () => {
    for (const template of DEFAULT_SHORTCUT_TEMPLATES) {
      const fromInternal = normalizeShortcutKey(template.defaultKey);
      expect(fromInternal, `${template.id} 默认键 ${template.defaultKey} 应合法`).toBe(
        template.defaultKey,
      );

      const macLabel = keyboardShortcutLabel(template.defaultKey, "mac");
      expect(
        normalizeShortcutKey(macLabel),
        `${template.id} mac 标签 ${macLabel} 应能正确反解`,
      ).toBe(template.defaultKey);

      const winLabel = keyboardShortcutLabel(template.defaultKey, "windows");
      expect(
        normalizeShortcutKey(winLabel),
        `${template.id} windows 标签 ${winLabel} 应能正确反解`,
      ).toBe(template.defaultKey);
    }
  });
});

describe("operation sound settings", () => {
  it("defaults off and accepts only boolean true (migration-safe)", () => {
    expect(createDefaultSettings().operationSoundEnabled).toBe(false);
    expect(normalizeSettings(undefined).operationSoundEnabled).toBe(false);
    expect(normalizeSettings({} as never).operationSoundEnabled).toBe(false);
    expect(normalizeSettings({ operationSoundEnabled: false }).operationSoundEnabled).toBe(false);
    expect(
      normalizeSettings({ operationSoundEnabled: "true" as never }).operationSoundEnabled,
    ).toBe(false);
    expect(normalizeSettings({ operationSoundEnabled: 1 as never }).operationSoundEnabled).toBe(
      false,
    );
    expect(normalizeSettings({ operationSoundEnabled: true }).operationSoundEnabled).toBe(true);
  });

  it("persists operationSoundEnabled independently from AI and dictation settings", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });
    const defaults = createDefaultSettings();
    await saveAppSettings({
      ...defaults,
      operationSoundEnabled: true,
      ai: {
        ...defaults.ai,
        cloudEnabled: false,
        localModel: { ...defaults.ai.localModel, enabled: false },
      },
      dictation: { ...defaults.dictation, enabled: false, hapticFeedback: false },
    });
    const reloaded = await loadAppSettings();
    expect(reloaded.operationSoundEnabled).toBe(true);
    expect(reloaded.ai.cloudEnabled).toBe(false);
    expect(reloaded.ai.localModel.enabled).toBe(false);
    expect(reloaded.dictation.enabled).toBe(false);
    expect(reloaded.dictation.hapticFeedback).toBe(false);
  });
});

describe("activation haptic settings", () => {
  it("defaults off and accepts only boolean true (migration-safe)", () => {
    expect(createDefaultSettings().activationHapticEnabled).toBe(false);
    expect(normalizeSettings(undefined).activationHapticEnabled).toBe(false);
    expect(normalizeSettings({} as never).activationHapticEnabled).toBe(false);
    expect(normalizeSettings({ activationHapticEnabled: false }).activationHapticEnabled).toBe(
      false,
    );
    expect(
      normalizeSettings({ activationHapticEnabled: "true" as never }).activationHapticEnabled,
    ).toBe(false);
    expect(normalizeSettings({ activationHapticEnabled: 1 as never }).activationHapticEnabled).toBe(
      false,
    );
    expect(normalizeSettings({ activationHapticEnabled: true }).activationHapticEnabled).toBe(true);
  });

  it("persists activationHapticEnabled independently from operation sound, AI and dictation", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    });
    const defaults = createDefaultSettings();
    await saveAppSettings({
      ...defaults,
      activationHapticEnabled: true,
      operationSoundEnabled: false,
      ai: {
        ...defaults.ai,
        cloudEnabled: false,
        localModel: { ...defaults.ai.localModel, enabled: false },
      },
      dictation: { ...defaults.dictation, enabled: false, hapticFeedback: true },
    });
    const reloaded = await loadAppSettings();
    expect(reloaded.activationHapticEnabled).toBe(true);
    expect(reloaded.operationSoundEnabled).toBe(false);
    expect(reloaded.ai.cloudEnabled).toBe(false);
    expect(reloaded.ai.localModel.enabled).toBe(false);
    expect(reloaded.dictation.enabled).toBe(false);
    expect(reloaded.dictation.hapticFeedback).toBe(true);
  });
});
