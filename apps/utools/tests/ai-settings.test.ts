import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateCloudAiEnabled } from "@md-editor/ai";
import {
  DEFAULT_UTOOLS_SETTINGS,
  loadUtoolsSettings,
  saveUtoolsSettings,
  UTOOLS_SETTINGS_KEY,
} from "../src/utools/db-storage";
import {
  acceptAiDisclaimer,
  hasAcceptedAiDisclaimer,
  resetAiDisclaimer,
} from "../src/utools/ai-disclaimer";
import { utoolsAiService } from "../src/utools/ai-service";

function stubStorage(raw?: string) {
  const store = new Map<string, string>();
  if (raw !== undefined) {
    store.set(UTOOLS_SETTINGS_KEY, raw);
  }
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  vi.stubGlobal("localStorage", fakeStorage);
  vi.stubGlobal("window", { utools: { dbStorage: fakeStorage } });
  return store;
}

describe("uTools AI Settings & Service", () => {
  beforeEach(() => {
    stubStorage();
    resetAiDisclaimer();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("initializes default settings with cloud AI disabled for new users", () => {
    const settings = DEFAULT_UTOOLS_SETTINGS;
    expect(settings.ai).toBeDefined();
    expect(settings.ai.cloudEnabled).toBe(false);
    expect(settings.ai.enabled).toBe(false);
    expect(settings.ai.provider).toBe("openai");
    expect(settings.ai.endpoints.openai.baseUrl).toBe("https://api.deepseek.com");
    expect(settings.ai.endpoints.openai.model).toBe("deepseek-chat");
    expect(settings.ai.features.editing).toBe(true);
    expect(settings.ai.features.continuation).toBe(true);
  });

  it("normalizes saved partial settings and migrates legacy cloud formats with a key", () => {
    stubStorage(
      JSON.stringify({
        theme: "dark",
        fontSize: 16,
        ai: {
          enabled: true,
          provider: "openai-compatible",
          baseUrl: "https://custom.gateway.internal/v1",
          apiKey: "sk-custom-secret",
          model: "gpt-4o",
        },
      }),
    );

    const loaded = loadUtoolsSettings();
    expect(loaded.theme).toBe("dark");
    expect(loaded.fontSize).toBe(16);
    expect(loaded.ai.provider).toBe("openai");
    expect(loaded.ai.cloudEnabled).toBe(true);
    expect(loaded.ai.enabled).toBe(true);
    expect(loaded.ai.endpoints.openai.baseUrl).toBe("https://custom.gateway.internal/v1");
    expect(loaded.ai.endpoints.openai.apiKey).toBe("sk-custom-secret");
    expect(loaded.ai.endpoints.openai.model).toBe("gpt-4o");
  });

  it("migrates legacy enabled cloud config with empty API key to cloud disabled", () => {
    stubStorage(
      JSON.stringify({
        ai: {
          enabled: true,
          provider: "deepseek",
          baseUrl: "https://api.deepseek.com",
          apiKey: "",
          model: "deepseek-chat",
        },
      }),
    );
    const loaded = loadUtoolsSettings();
    expect(loaded.ai.provider).toBe("openai");
    expect(loaded.ai.cloudEnabled).toBe(false);
    expect(loaded.ai.enabled).toBe(false);
  });

  it("never turns legacy local-only config into cloud enabled on uTools", () => {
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
              apiKey: "residual-key-should-not-enable-cloud",
            },
          },
        },
      }),
    );
    const loaded = loadUtoolsSettings();
    expect(loaded.ai.cloudEnabled).toBe(false);
    expect(loaded.ai.enabled).toBe(false);
    expect(loaded.ai.localModel.enabled).toBe(false);
    expect(loaded.ai.provider).toBe("openai");
  });

  it("操作音效默认关闭、旧配置迁移安全且独立于 AI 持久化", () => {
    stubStorage();
    expect(DEFAULT_UTOOLS_SETTINGS.operationSoundEnabled).toBe(false);
    expect(loadUtoolsSettings().operationSoundEnabled).toBe(false);

    stubStorage(JSON.stringify({ operationSoundEnabled: 1, ai: { cloudEnabled: false } }));
    expect(loadUtoolsSettings().operationSoundEnabled).toBe(false);

    stubStorage(JSON.stringify({ operationSoundEnabled: true, ai: { cloudEnabled: false } }));
    const loaded = loadUtoolsSettings();
    expect(loaded.operationSoundEnabled).toBe(true);
    expect(loaded.ai.cloudEnabled).toBe(false);
    saveUtoolsSettings(loaded);
    expect(loadUtoolsSettings().operationSoundEnabled).toBe(true);
  });

  it("manages AI safety disclaimer lifecycle", () => {
    expect(hasAcceptedAiDisclaimer()).toBe(false);
    acceptAiDisclaimer();
    expect(hasAcceptedAiDisclaimer()).toBe(true);
    resetAiDisclaimer();
    expect(hasAcceptedAiDisclaimer()).toBe(false);
  });

  it("requires cloud AI switch before readiness and reports missing API key", () => {
    const disabled = {
      ...DEFAULT_UTOOLS_SETTINGS.ai,
      features: {
        ...DEFAULT_UTOOLS_SETTINGS.ai.features,
        editing: true,
        continuation: true,
      },
      endpoints: {
        ...DEFAULT_UTOOLS_SETTINGS.ai.endpoints,
        openai: {
          baseUrl: "https://api.deepseek.com",
          model: "deepseek-chat",
          apiKey: "",
        },
      },
    };
    expect(utoolsAiService.checkReadiness(disabled, "continuation")).toContain(
      "请先在设置中开启 AI 功能",
    );

    const enabled = updateCloudAiEnabled(disabled, true);
    // 云端非回环服务在未配置 key 时应提示配置 API Key
    const readiness = utoolsAiService.checkReadiness(enabled, "continuation");
    expect(readiness).toContain("API Key");
  });

  it("rejects local model probing on uTools platform", async () => {
    const settings = {
      ...DEFAULT_UTOOLS_SETTINGS.ai,
      features: {
        ...DEFAULT_UTOOLS_SETTINGS.ai.features,
        editing: true,
        continuation: true,
      },
      provider: "openai" as const,
      cloudEnabled: true,
    };

    const result = await utoolsAiService.testConnection(settings, {
      targetOverride: "local",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("不支持离线本地模型");
  });
});
