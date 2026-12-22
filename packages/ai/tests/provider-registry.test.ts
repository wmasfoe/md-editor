import { describe, expect, it, vi } from "vitest";
import {
  AnthropicClient,
  BUILTIN_CLOUD_PROVIDERS,
  CloudProviderRegistry,
  DEFAULT_AI_SETTINGS,
  GoogleClient,
  OpenAIClient,
  createModelClient,
  defaultCloudProviderRegistry,
  type AiSettings,
  type CloudProviderDescriptor,
  type ModelClient,
} from "../src/index.ts";

describe("CloudProviderRegistry: 云端 Provider 注册表抽象", () => {
  it("默认单例注册 openai / anthropic / google 三个标准协议", () => {
    const ids = defaultCloudProviderRegistry.list().map((descriptor) => descriptor.id);
    expect(ids).toEqual(expect.arrayContaining(["openai", "anthropic", "google"]));
    expect(BUILTIN_CLOUD_PROVIDERS).toHaveLength(3);

    const openai = defaultCloudProviderRegistry.get("openai");
    expect(openai).toMatchObject({
      id: "openai",
      label: "OpenAI",
      defaultBaseUrl: "https://api.openai.com/v1",
    });
    expect(openai?.defaultModelPlaceholder).toBeTruthy();
    expect(openai?.apiKeyPlaceholder).toBeTruthy();

    const endpoint = {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      apiKey: "sk-test",
    };
    expect(defaultCloudProviderRegistry.get("openai")?.createClient(endpoint)).toBeInstanceOf(
      OpenAIClient,
    );
    expect(
      defaultCloudProviderRegistry.get("anthropic")?.createClient({
        ...endpoint,
        baseUrl: "https://api.anthropic.com",
      }),
    ).toBeInstanceOf(AnthropicClient);
    expect(
      defaultCloudProviderRegistry.get("google")?.createClient({
        ...endpoint,
        baseUrl: "https://generativelanguage.googleapis.com",
      }),
    ).toBeInstanceOf(GoogleClient);
    expect(defaultCloudProviderRegistry.get("missing")).toBeUndefined();
  });

  it("支持注册自定义 Provider 并通过注册表解析构造客户端", () => {
    const customClient = {
      providerId: "openai",
      modelId: "custom-model",
      generate: vi.fn(),
    } as unknown as ModelClient;
    const createClient = vi.fn(() => customClient);
    const descriptor: CloudProviderDescriptor = {
      id: "custom-cloud",
      label: "Custom Cloud",
      defaultBaseUrl: "https://api.custom-cloud.example/v1",
      defaultModelPlaceholder: "custom-1",
      apiKeyPlaceholder: "ck-...",
      createClient,
    };

    const registry = new CloudProviderRegistry();
    registry.register(descriptor);

    expect(registry.get("custom-cloud")).toBe(descriptor);
    expect(registry.list()).toEqual([descriptor]);

    const endpoint = {
      baseUrl: "https://api.custom-cloud.example/v1",
      model: "custom-model",
      apiKey: "ck-test",
    };
    const client = registry.get("custom-cloud")?.createClient(endpoint, {
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(client).toBe(customClient);
    expect(createClient).toHaveBeenCalledTimes(1);

    // 同 ID 再次注册允许覆盖
    const overridden: CloudProviderDescriptor = {
      ...descriptor,
      label: "Custom Cloud v2",
      createClient: vi.fn(() => customClient),
    };
    registry.register(overridden);
    expect(registry.get("custom-cloud")?.label).toBe("Custom Cloud v2");
    expect(registry.list()).toHaveLength(1);
  });

  it("createModelClient 可通过自定义注册表解析未来 Provider", () => {
    const customClient = {
      providerId: "openai",
      modelId: "custom-model",
      generate: vi.fn(),
    } as unknown as ModelClient;
    const createClient = vi.fn(() => customClient);
    const registry = new CloudProviderRegistry([
      {
        id: "custom-cloud",
        label: "Custom Cloud",
        defaultBaseUrl: "https://api.custom-cloud.example/v1",
        defaultModelPlaceholder: "custom-1",
        apiKeyPlaceholder: "ck-...",
        createClient,
      },
    ]);
    const settings = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: true,
      provider: "custom-cloud",
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        "custom-cloud": {
          baseUrl: "https://api.custom-cloud.example/v1",
          model: "custom-model",
          apiKey: "ck-test",
        },
      },
    } as unknown as AiSettings;

    const client = createModelClient(settings, { registry });
    expect(client).toBe(customClient);
    expect(createClient).toHaveBeenCalledWith(
      {
        baseUrl: "https://api.custom-cloud.example/v1",
        model: "custom-model",
        apiKey: "ck-test",
      },
      expect.objectContaining({ fetchImpl: undefined }),
    );
  });

  it("createModelClient 对未注册的云端 Provider 明确报错", () => {
    const settings = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: true,
      provider: "not-registered",
    } as unknown as AiSettings;
    expect(() => createModelClient(settings, { registry: new CloudProviderRegistry() })).toThrow(
      "未注册的云端 AI 提供商：not-registered",
    );
  });

  it("默认单例支持运行时扩展新 Provider", () => {
    const descriptor: CloudProviderDescriptor = {
      id: "runtime-extension-provider",
      label: "Runtime Extension",
      defaultBaseUrl: "https://extension.example/v1",
      defaultModelPlaceholder: "ext-1",
      apiKeyPlaceholder: "ek-...",
      createClient: () =>
        ({
          providerId: "openai",
          modelId: "ext-1",
          generate: vi.fn(),
        }) as unknown as ModelClient,
    };
    defaultCloudProviderRegistry.register(descriptor);
    expect(defaultCloudProviderRegistry.get("runtime-extension-provider")).toBe(descriptor);
    expect(
      defaultCloudProviderRegistry.list().some((item) => item.id === "runtime-extension-provider"),
    ).toBe(true);
  });
});
