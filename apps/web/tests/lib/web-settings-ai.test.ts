/**
 * Web 端 AI 设置默认值与旧配置迁移契约。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WEB_SETTINGS, loadWebSettings, saveWebSettings } from "../../src/lib/web-settings";
import { resolveActiveColorScheme } from "../../src/lib/theme-manager";

const STORAGE_KEY = "md-editor:web:settings";

function stubStorage(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) {
    store.set(STORAGE_KEY, initial);
  }
  const localStorageStub = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
  vi.stubGlobal("localStorage", localStorageStub);
  return store;
}

describe("web settings · AI cloud defaults and migration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("新用户默认云端 AI 关闭（不默认展开云端表单）", () => {
    stubStorage();
    expect(DEFAULT_WEB_SETTINGS.ai.cloudEnabled).toBe(false);
    expect(DEFAULT_WEB_SETTINGS.ai.enabled).toBe(false);
    expect(DEFAULT_WEB_SETTINGS.ai.provider).toBe("openai");
    expect(DEFAULT_WEB_SETTINGS.ai.endpoints.openai.baseUrl).toBe("https://api.deepseek.com");

    const loaded = loadWebSettings();
    expect(loaded.ai.cloudEnabled).toBe(false);
    expect(loaded.ai.enabled).toBe(false);
  });

  it("旧版已开启但 API Key 为空时迁移为云端关闭", () => {
    stubStorage(
      JSON.stringify({
        ai: {
          enabled: true,
          provider: "deepseek",
          baseUrl: "https://api.deepseek.com",
          model: "deepseek-chat",
          apiKey: "",
        },
      }),
    );
    const ai = loadWebSettings().ai;
    expect(ai.provider).toBe("openai");
    expect(ai.cloudEnabled).toBe(false);
    expect(ai.enabled).toBe(false);
    expect(ai.endpoints.openai.baseUrl).toBe("https://api.deepseek.com");
  });

  it("旧版已开启且含有效 API Key 时迁移为云端开启", () => {
    stubStorage(
      JSON.stringify({
        ai: {
          enabled: true,
          provider: "deepseek",
          baseUrl: "https://api.deepseek.com",
          model: "deepseek-chat",
          apiKey: "sk-legacy-key",
        },
      }),
    );
    const ai = loadWebSettings().ai;
    expect(ai.provider).toBe("openai");
    expect(ai.cloudEnabled).toBe(true);
    expect(ai.enabled).toBe(true);
    expect(ai.endpoints.openai.apiKey).toBe("sk-legacy-key");
  });

  it("旧版本地模型配置即使残留 API Key 也不会误转为云端开启", () => {
    stubStorage(
      JSON.stringify({
        ai: {
          enabled: true,
          provider: "local",
          localModel: { enabled: true, modelId: "md-editor-writer-standard" },
          endpoints: {
            openai: {
              baseUrl: "http://127.0.0.1:11434/v1",
              model: "qwen3:0.6b",
              apiKey: "sk-residual-should-not-enable-cloud",
            },
          },
        },
      }),
    );
    const ai = loadWebSettings().ai;
    expect(ai.cloudEnabled).toBe(false);
    expect(ai.enabled).toBe(false);
    expect(ai.localModel.enabled).toBe(false);
    expect(ai.provider).toBe("openai");
  });

  it("读取当前生效的明暗主题时优先采用根节点已应用的 scheme", () => {
    vi.stubGlobal("document", {
      documentElement: {
        dataset: { themeScheme: "dark" },
        classList: { contains: () => false },
      },
    });
    expect(resolveActiveColorScheme("light")).toBe("dark");
  });

  it("保存后 round-trip 保留 cloudEnabled 与协议槽位配置", () => {
    stubStorage();
    const next = {
      ...loadWebSettings(),
      ai: {
        ...DEFAULT_WEB_SETTINGS.ai,
        cloudEnabled: true,
        enabled: true,
        provider: "anthropic" as const,
        endpoints: {
          ...DEFAULT_WEB_SETTINGS.ai.endpoints,
          anthropic: {
            ...DEFAULT_WEB_SETTINGS.ai.endpoints.anthropic,
            model: "claude-sonnet-4-5",
            apiKey: "sk-ant-test",
          },
        },
      },
    };
    saveWebSettings(next);
    const loaded = loadWebSettings().ai;
    expect(loaded.cloudEnabled).toBe(true);
    expect(loaded.enabled).toBe(true);
    expect(loaded.provider).toBe("anthropic");
    expect(loaded.endpoints.anthropic.apiKey).toBe("sk-ant-test");
  });

  it("操作音效默认关闭、旧配置迁移安全且独立于 AI 持久化", () => {
    stubStorage();
    expect(DEFAULT_WEB_SETTINGS.operationSoundEnabled).toBe(false);
    expect(loadWebSettings().operationSoundEnabled).toBe(false);

    stubStorage(JSON.stringify({ operationSoundEnabled: "true", ai: { cloudEnabled: false } }));
    expect(loadWebSettings().operationSoundEnabled).toBe(false);

    stubStorage(
      JSON.stringify({
        operationSoundEnabled: true,
        ai: { cloudEnabled: false, enabled: false },
      }),
    );
    const loaded = loadWebSettings();
    expect(loaded.operationSoundEnabled).toBe(true);
    expect(loaded.ai.cloudEnabled).toBe(false);
    expect(loaded.ai.enabled).toBe(false);

    saveWebSettings(loaded);
    expect(loadWebSettings().operationSoundEnabled).toBe(true);
  });
});
