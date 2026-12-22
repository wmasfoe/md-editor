import { describe, expect, it } from "vitest";
import {
  AI_SETTINGS_SCHEMA_VERSION,
  applyAiUrlPreset,
  DEFAULT_AI_SETTINGS,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  getAiCompletionReadiness,
  isLoopbackHttpEndpoint,
  normalizeAiProvider,
  normalizeAiSettings,
  updateAiEndpoint,
  updateAiFeature,
  updateAiProvider,
  updateCloudAiEnabled,
  updateLocalAiEnabled,
} from "../src/index.ts";

describe("settings: 多协议配置归一化、双开关迁移与向后兼容", () => {
  it("normalizeAiProvider 兼容旧版 provider 标识", () => {
    expect(normalizeAiProvider("deepseek")).toBe("openai");
    expect(normalizeAiProvider("openai-compatible")).toBe("openai");
    expect(normalizeAiProvider("ollama")).toBe("openai");
    expect(normalizeAiProvider("anthropic")).toBe("anthropic");
    expect(normalizeAiProvider("google")).toBe("google");
    expect(normalizeAiProvider("local", { allowLocal: true })).toBe("local");
    expect(normalizeAiProvider("local", { allowLocal: false })).toBe("openai");
  });

  it("isLoopbackHttpEndpoint 正确识别本地回环服务", () => {
    expect(isLoopbackHttpEndpoint("http://localhost:11434")).toBe(true);
    expect(isLoopbackHttpEndpoint("http://127.0.0.1:8080/v1")).toBe(true);
    expect(isLoopbackHttpEndpoint("http://[::1]:11434")).toBe(true);
    expect(isLoopbackHttpEndpoint("https://api.openai.com/v1")).toBe(false);
  });

  it("DEFAULT_AI_SETTINGS 采用双关默认与 v2 结构版本", () => {
    expect(DEFAULT_AI_SETTINGS.settingsVersion).toBe(AI_SETTINGS_SCHEMA_VERSION);
    expect(AI_SETTINGS_SCHEMA_VERSION).toBe(2);
    expect(DEFAULT_AI_SETTINGS.cloudEnabled).toBe(false);
    expect(DEFAULT_AI_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_AI_SETTINGS.provider).toBe("openai");
    expect(DEFAULT_AI_SETTINGS.features).toEqual({
      backgroundProcessing: false,
      continuation: true,
      editing: true,
    });
    expect(DEFAULT_AI_SETTINGS.localModel.enabled).toBe(false);
  });

  it("无缝迁移 Desktop 历史数据结构（含 openAiCompatible 嵌套与 deepseek 历史类型）", () => {
    const legacyDesktop = {
      enabled: true,
      provider: "deepseek",
      features: { continuation: true, editing: true },
      openAiCompatible: {
        baseUrl: "https://custom.deepseek.proxy/v1",
        model: "deepseek-chat",
        apiKey: "sk-legacy-key",
      },
      localModel: {
        enabled: true,
        modelId: "md-editor-writer-small-v1",
        version: "v1.0.0",
        status: "available",
      },
    };

    const normalized = normalizeAiSettings(legacyDesktop, { allowLocal: true });
    expect(normalized.provider).toBe("openai");
    expect(normalized.endpoints.openai.baseUrl).toBe("https://custom.deepseek.proxy/v1");
    expect(normalized.endpoints.openai.model).toBe("deepseek-chat");
    expect(normalized.endpoints.openai.apiKey).toBe("sk-legacy-key");
    expect(normalized.localModel.modelId).toBe("md-editor-writer-lite"); // 旧版 small-v1 自动升级为 lite
    expect(normalized.features.backgroundProcessing).toBe(false);
    expect(normalized.settingsVersion).toBe(AI_SETTINGS_SCHEMA_VERSION);
    expect(normalized.cloudEnabled).toBe(true);
    expect(normalized.localModel.enabled).toBe(true);
    expect(normalized.enabled).toBe(true);
  });

  it("无缝迁移 Web 历史扁平数据结构（baseUrl / model / apiKey 在顶层）", () => {
    const legacyWeb = {
      enabled: true,
      provider: "openai-compatible",
      baseUrl: "https://api.example.com/v1",
      model: "custom-model",
      apiKey: "sk-web-key",
    };

    const normalized = normalizeAiSettings(legacyWeb, { allowLocal: false });
    expect(normalized.provider).toBe("openai");
    expect(normalized.endpoints.openai.baseUrl).toBe("https://api.example.com/v1");
    expect(normalized.endpoints.openai.model).toBe("custom-model");
    expect(normalized.endpoints.openai.apiKey).toBe("sk-web-key");
    expect(normalized.features.continuation).toBe(true);
    expect(normalized.cloudEnabled).toBe(true);
    expect(normalized.localModel.enabled).toBe(false);
  });

  it("旧版 provider=local 即使残留云端 key 也绝不打开云端", () => {
    const normalized = normalizeAiSettings(
      {
        enabled: true,
        provider: "local",
        endpoints: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            model: "gpt-4",
            apiKey: "sk-residual-key",
          },
        },
        localModel: {
          enabled: true,
          modelId: "md-editor-writer-standard",
          status: "available",
        },
      },
      { allowLocal: true },
    );
    expect(normalized.provider).toBe("openai");
    expect(normalized.cloudEnabled).toBe(false);
    expect(normalized.localModel.enabled).toBe(true);
    expect(normalized.enabled).toBe(true);
  });

  it("旧版 Web/uTools（allowLocal=false）本地配置不会迁移成云端开启", () => {
    const normalized = normalizeAiSettings(
      {
        enabled: true,
        provider: "local",
        endpoints: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            model: "gpt-4",
            apiKey: "sk-residual-key",
          },
        },
        localModel: { enabled: true },
      },
      { allowLocal: false },
    );
    expect(normalized.provider).toBe("openai");
    expect(normalized.cloudEnabled).toBe(false);
    expect(normalized.localModel.enabled).toBe(false);
    expect(normalized.enabled).toBe(false);
  });

  it("旧版 enabled:true + 空 Key 迁移为云端关闭（不把未配置用户误判为已开启）", () => {
    const normalized = normalizeAiSettings({
      enabled: true,
      provider: "openai",
      endpoints: {
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "   " },
      },
    });
    expect(normalized.cloudEnabled).toBe(false);
    expect(normalized.enabled).toBe(false);
  });

  it("旧版有有效 Key 或回环地址迁移为云端开启，enabled=false 则保持关闭", () => {
    const withKey = normalizeAiSettings({
      enabled: true,
      provider: "openai",
      endpoints: {
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "sk-live" },
      },
    });
    expect(withKey.cloudEnabled).toBe(true);

    const loopback = normalizeAiSettings({
      enabled: true,
      provider: "ollama",
      endpoints: {
        openai: {
          baseUrl: DEFAULT_OLLAMA_BASE_URL,
          model: "qwen3:0.6b",
          apiKey: "",
        },
      },
    });
    expect(loopback.cloudEnabled).toBe(true);

    const disabled = normalizeAiSettings({
      enabled: false,
      provider: "openai",
      endpoints: {
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "sk-live" },
      },
    });
    expect(disabled.cloudEnabled).toBe(false);
  });

  it("显式传入 cloudEnabled 时严格尊重布尔值", () => {
    const explicitOff = normalizeAiSettings({
      enabled: true,
      cloudEnabled: false,
      provider: "openai",
      endpoints: {
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "sk-live" },
      },
    });
    expect(explicitOff.cloudEnabled).toBe(false);
    expect(explicitOff.enabled).toBe(false);

    const explicitOn = normalizeAiSettings({
      enabled: false,
      cloudEnabled: true,
      provider: "openai",
      endpoints: {
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "" },
      },
    });
    expect(explicitOn.cloudEnabled).toBe(true);
    expect(explicitOn.enabled).toBe(true);
  });

  it("迁移完全幂等：二次 normalize 与首次结果深度相等", () => {
    const cases: Array<[unknown, { allowLocal?: boolean }]> = [
      [{}, {}],
      [
        {
          enabled: true,
          provider: "local",
          endpoints: {
            openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "sk-x" },
          },
          localModel: { enabled: true },
        },
        { allowLocal: true },
      ],
      [
        {
          enabled: true,
          provider: "deepseek",
          baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
          model: "deepseek-chat",
          apiKey: "sk-x",
        },
        { allowLocal: true },
      ],
      [
        {
          enabled: true,
          provider: "openai-compatible",
          baseUrl: "https://api.example.com/v1",
          model: "m",
          apiKey: "",
          localModel: { enabled: true },
        },
        { allowLocal: false },
      ],
      [
        {
          cloudEnabled: true,
          provider: "anthropic",
          endpoints: {
            anthropic: { baseUrl: "https://api.anthropic.com", model: "claude", apiKey: "sk" },
          },
          features: { backgroundProcessing: true, continuation: false, editing: true },
          styleLearning: {
            enabled: true,
            cloudConsent: {
              provider: "anthropic",
              origin: "https://api.anthropic.com",
              grantedAt: "t",
            },
          },
        },
        { allowLocal: true },
      ],
    ];

    for (const [raw, options] of cases) {
      const once = normalizeAiSettings(raw, options);
      const twice = normalizeAiSettings(once, options);
      expect(twice).toEqual(once);
    }
  });

  it("applyAiUrlPreset 一键填充预设且当模型名为空或预设默认值时自动联动切换推荐模型", () => {
    let settings = DEFAULT_AI_SETTINGS;

    // 1. 切换为 DeepSeek 预设
    settings = applyAiUrlPreset(settings, "deepseek");
    expect(settings.provider).toBe("openai");
    expect(settings.endpoints.openai.baseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL);
    expect(settings.endpoints.openai.model).toBe("deepseek-chat");

    // 2. 切换为 Anthropic 预设
    settings = applyAiUrlPreset(settings, "anthropic");
    expect(settings.provider).toBe("anthropic");
    expect(settings.endpoints.anthropic.baseUrl).toContain("anthropic.com");
    expect(settings.endpoints.anthropic.model).toBe("claude-sonnet-4-5");

    // 3. 用户自定义了模型名（如 claude-opus-4），再切换其他预设时不强制冲掉非默认模型
    settings = updateAiEndpoint(settings, "anthropic", { model: "my-custom-fine-tuned" });
    settings = applyAiUrlPreset(settings, "anthropic");
    expect(settings.endpoints.anthropic.model).toBe("my-custom-fine-tuned");
  });

  it("后台处理只有在用户明确启用时才开启，并可持久化往返", () => {
    expect(DEFAULT_AI_SETTINGS.features.backgroundProcessing).toBe(false);
    expect(normalizeAiSettings({}).features.backgroundProcessing).toBe(false);

    for (const value of [undefined, null, false, 0, 1, "true", {}, []]) {
      expect(
        normalizeAiSettings({ features: { backgroundProcessing: value } }).features
          .backgroundProcessing,
      ).toBe(false);
    }

    const enabled = updateAiFeature(DEFAULT_AI_SETTINGS, "backgroundProcessing", true);
    const saved = JSON.stringify(enabled);
    expect(normalizeAiSettings(JSON.parse(saved)).features.backgroundProcessing).toBe(true);
    const disabled = updateAiFeature(enabled, "backgroundProcessing", false);
    expect(
      normalizeAiSettings(JSON.parse(JSON.stringify(disabled))).features.backgroundProcessing,
    ).toBe(false);
  });

  it("updateAiFeature 只更新 features，不篡改云端/本地开关与派生 enabled", () => {
    const initial = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: false,
      localModel: { ...DEFAULT_AI_SETTINGS.localModel, enabled: false },
      enabled: false,
      features: { backgroundProcessing: false, continuation: false, editing: false },
    };
    const withContinuation = updateAiFeature(initial, "continuation", true);
    expect(withContinuation.features.continuation).toBe(true);
    expect(withContinuation.cloudEnabled).toBe(false);
    expect(withContinuation.localModel.enabled).toBe(false);
    expect(withContinuation.enabled).toBe(false);
    expect(initial.features.continuation).toBe(false); // 不可变
  });

  it("双开关更新辅助函数派生出正确的 enabled 只读值", () => {
    const cloudOn = updateCloudAiEnabled(DEFAULT_AI_SETTINGS, true);
    expect(cloudOn.cloudEnabled).toBe(true);
    expect(cloudOn.enabled).toBe(true);

    const localOn = updateLocalAiEnabled(cloudOn, true);
    expect(localOn.cloudEnabled).toBe(true);
    expect(localOn.localModel.enabled).toBe(true);
    expect(localOn.enabled).toBe(true);

    const cloudOff = updateCloudAiEnabled(localOn, false);
    expect(cloudOff.cloudEnabled).toBe(false);
    expect(cloudOff.localModel.enabled).toBe(true);
    expect(cloudOff.enabled).toBe(true);

    const allOff = updateLocalAiEnabled(cloudOff, false);
    expect(allOff.enabled).toBe(false);
  });

  it("updateAiProvider 支持云端协议切换与旧版 local 兼容调用", () => {
    const s1 = updateAiProvider(DEFAULT_AI_SETTINGS, "google");
    expect(s1.provider).toBe("google");
    expect(s1.cloudEnabled).toBe(false);

    const s2 = updateAiEndpoint(s1, "google", { apiKey: "AIza-new" });
    expect(s2.endpoints.google.apiKey).toBe("AIza-new");

    const s3 = updateAiFeature(s2, "continuation", false);
    expect(s3.features.continuation).toBe(false);

    const localCompat = updateAiProvider(s3, "local");
    expect(localCompat.provider).toBe("google"); // 保留原云端协议槽位
    expect(localCompat.cloudEnabled).toBe(false);
    expect(localCompat.localModel.enabled).toBe(true);
    expect(localCompat.enabled).toBe(true);
  });

  it("getAiCompletionReadiness 兼容包装器委托四态路由返回准确提示", () => {
    // 1. 双关未启用
    expect(getAiCompletionReadiness({ ...DEFAULT_AI_SETTINGS, enabled: false })).toBe(
      "请先在设置中开启 AI 功能。",
    );

    // 2. 云端开启但特性全关
    expect(
      getAiCompletionReadiness({
        ...DEFAULT_AI_SETTINGS,
        cloudEnabled: true,
        features: { ...DEFAULT_AI_SETTINGS.features, continuation: false, editing: false },
      }),
    ).toBe("请先开启 AI 续写或语法标点修复。");

    // 3. 云端缺少 Key（非回环）
    const missingKey = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: DEFAULT_OPENAI_BASE_URL, model: "gpt-4", apiKey: "" },
      },
    };
    expect(getAiCompletionReadiness(missingKey)).toBe("请先配置 API Key。");

    // 4. 云端为本地 Ollama 回环时免 Key 通过
    const loopbackOllama = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: DEFAULT_OLLAMA_BASE_URL, model: "qwen3:0.6b", apiKey: "" },
      },
    };
    expect(getAiCompletionReadiness(loopbackOllama)).toBeNull();

    // 5. 本地模式模型未下载
    const localNotDownloaded = {
      ...DEFAULT_AI_SETTINGS,
      cloudEnabled: false,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        status: "not-downloaded" as const,
      },
    };
    expect(getAiCompletionReadiness(localNotDownloaded, "both", { allowLocal: true })).toBe(
      "本地模型尚未下载，当前还不能使用 AI。",
    );

    // 6. 宿主不允许本地且云端未开启时阻断
    expect(getAiCompletionReadiness(localNotDownloaded, "both", { allowLocal: false })).toBe(
      "请先在设置中开启 AI 功能。",
    );
  });
});
