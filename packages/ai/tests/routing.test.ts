import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_STYLE_LEARNING_SETTINGS,
  LITE_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  resolveTaskRoute,
  type AiLocalModelDescriptor,
  type AiSettings,
  type AiTaskKind,
} from "../src/index.ts";

const cloudEndpoint = {
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  apiKey: "sk-test",
};

function makeSettings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    ...DEFAULT_AI_SETTINGS,
    provider: "openai",
    features: { backgroundProcessing: true, continuation: true, editing: true },
    endpoints: { ...DEFAULT_AI_SETTINGS.endpoints, openai: cloudEndpoint },
    styleLearning: { ...DEFAULT_STYLE_LEARNING_SETTINGS, enabled: true },
    ...overrides,
  };
}

const allOff = makeSettings({
  cloudEnabled: false,
  localModel: {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: false,
    status: "not-downloaded",
  },
});

const cloudOnly = makeSettings({
  cloudEnabled: true,
  localModel: {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: false,
    status: "not-downloaded",
  },
});

const localOnly = makeSettings({
  cloudEnabled: false,
  localModel: {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: true,
    modelId: STANDARD_LOCAL_MODEL_ID,
    status: "available",
  },
});

const dual = makeSettings({
  cloudEnabled: true,
  localModel: {
    ...DEFAULT_AI_SETTINGS.localModel,
    enabled: true,
    modelId: STANDARD_LOCAL_MODEL_ID,
    status: "available",
  },
});

const tasks: readonly AiTaskKind[] = [
  "editing",
  "continuation",
  "unified-edit",
  "distill",
  "style-analysis",
];

describe("resolveTaskRoute: 四态 × 触发方式 × 任务路由矩阵", () => {
  it("全关状态：任何任务与触发方式都被 ai-disabled 阻断", () => {
    for (const trigger of ["manual", "automatic", "probe"] as const) {
      for (const task of tasks) {
        expect(resolveTaskRoute(allOff, { task, trigger })).toMatchObject({
          ok: false,
          target: "none",
          reasonCode: "ai-disabled",
        });
      }
    }
  });

  it("仅云端状态：前台写作与提炼走云端，风格学习与本地目标不可用", () => {
    for (const trigger of ["manual", "automatic"] as const) {
      for (const task of ["editing", "continuation", "unified-edit"] as const) {
        expect(resolveTaskRoute(cloudOnly, { task, trigger })).toEqual({
          ok: true,
          target: "cloud",
          includeDocumentContext: true,
          includeStyleProfile: false,
        });
      }
      expect(resolveTaskRoute(cloudOnly, { task: "distill", trigger })).toEqual({
        ok: true,
        target: "cloud",
        includeDocumentContext: false,
        includeStyleProfile: false,
      });
      expect(resolveTaskRoute(cloudOnly, { task: "style-analysis", trigger })).toMatchObject({
        ok: false,
        reasonCode: "local-model-unavailable",
      });
    }
    expect(resolveTaskRoute(cloudOnly, { task: "editing", trigger: "probe" })).toMatchObject({
      ok: true,
      target: "cloud",
    });
  });

  it("仅本地状态：本地可用任务全部走本地（Standard 完整能力）", () => {
    for (const trigger of ["manual", "automatic"] as const) {
      for (const task of ["editing", "continuation", "unified-edit"] as const) {
        expect(resolveTaskRoute(localOnly, { task, trigger })).toEqual({
          ok: true,
          target: "local",
          includeDocumentContext: true,
          includeStyleProfile: true,
        });
      }
      expect(resolveTaskRoute(localOnly, { task: "distill", trigger })).toEqual({
        ok: true,
        target: "local",
        includeDocumentContext: false,
        includeStyleProfile: false,
      });
      expect(resolveTaskRoute(localOnly, { task: "style-analysis", trigger })).toEqual({
        ok: true,
        target: "local",
        includeDocumentContext: false,
        includeStyleProfile: false,
      });
    }
    expect(resolveTaskRoute(localOnly, { task: "distill", trigger: "probe" })).toMatchObject({
      ok: true,
      target: "local",
    });
  });

  it("双开状态：前台写作优先云端、文档提炼优先本地、风格学习固定本地", () => {
    for (const trigger of ["manual", "automatic"] as const) {
      for (const task of ["editing", "continuation", "unified-edit"] as const) {
        expect(resolveTaskRoute(dual, { task, trigger })).toEqual({
          ok: true,
          target: "cloud",
          includeDocumentContext: true,
          includeStyleProfile: true,
        });
      }
      expect(resolveTaskRoute(dual, { task: "distill", trigger })).toEqual({
        ok: true,
        target: "local",
        includeDocumentContext: false,
        includeStyleProfile: false,
      });
      expect(resolveTaskRoute(dual, { task: "style-analysis", trigger })).toEqual({
        ok: true,
        target: "local",
        includeDocumentContext: false,
        includeStyleProfile: false,
      });
    }
    // probe 默认先看云端开关
    expect(resolveTaskRoute(dual, { task: "distill", trigger: "probe" })).toMatchObject({
      ok: true,
      target: "cloud",
    });
  });
});

describe("resolveTaskRoute: 触发门控、功能开关与四态承诺零降级", () => {
  it("automatic 前台写作两端都要求 backgroundProcessing；manual 不受限", () => {
    const cloudNoBackground = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: false, continuation: true, editing: true },
    });
    expect(
      resolveTaskRoute(cloudNoBackground, { task: "editing", trigger: "manual" }),
    ).toMatchObject({ ok: true, target: "cloud" });
    expect(
      resolveTaskRoute(cloudNoBackground, { task: "editing", trigger: "automatic" }),
    ).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "background-disabled",
    });

    const localNoBackground = makeSettings({
      cloudEnabled: false,
      features: { backgroundProcessing: false, continuation: true, editing: true },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(
      resolveTaskRoute(localNoBackground, { task: "continuation", trigger: "automatic" }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "background-disabled",
    });
    expect(
      resolveTaskRoute(localNoBackground, { task: "continuation", trigger: "manual" }),
    ).toMatchObject({ ok: true, target: "local" });
  });

  it("本地文档提炼无需 backgroundProcessing 自动触发；云端提炼自动触发仍受门控", () => {
    const localNoBackground = makeSettings({
      cloudEnabled: false,
      features: { backgroundProcessing: false, continuation: true, editing: true },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(
      resolveTaskRoute(localNoBackground, { task: "distill", trigger: "automatic" }),
    ).toMatchObject({ ok: true, target: "local" });

    const cloudNoBackground = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: false, continuation: true, editing: true },
    });
    expect(
      resolveTaskRoute(cloudNoBackground, { task: "distill", trigger: "manual" }),
    ).toMatchObject({ ok: true, target: "cloud" });
    expect(
      resolveTaskRoute(cloudNoBackground, { task: "distill", trigger: "automatic" }),
    ).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "background-disabled",
    });

    const dualNoBackground = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: false, continuation: true, editing: true },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(
      resolveTaskRoute(dualNoBackground, { task: "distill", trigger: "automatic" }),
    ).toMatchObject({ ok: true, target: "local" });
  });

  it("功能开关分别约束 editing / continuation / unified-edit", () => {
    const editingOff = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: true, continuation: true, editing: false },
    });
    expect(resolveTaskRoute(editingOff, { task: "editing", trigger: "manual" })).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "feature-disabled",
    });
    expect(resolveTaskRoute(editingOff, { task: "continuation", trigger: "manual" })).toMatchObject(
      { ok: true, target: "cloud" },
    );
    expect(resolveTaskRoute(editingOff, { task: "unified-edit", trigger: "manual" })).toMatchObject(
      { ok: true, target: "cloud" },
    );

    const allWritingOff = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: true, continuation: false, editing: false },
    });
    expect(
      resolveTaskRoute(allWritingOff, { task: "unified-edit", trigger: "manual" }),
    ).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "feature-disabled",
    });
  });

  it("严格零降级：双开时本地未下载或 Lite 不支持 distill 直接被阻断，不回退云端", () => {
    const dualLocalMissing = makeSettings({
      cloudEnabled: true,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "not-downloaded",
      },
    });
    for (const trigger of ["manual", "automatic"] as const) {
      expect(resolveTaskRoute(dualLocalMissing, { task: "distill", trigger })).toEqual({
        ok: false,
        target: "local",
        reasonCode: "local-model-unavailable",
        message: expect.any(String),
      });
    }

    const dualLocalLite = makeSettings({
      cloudEnabled: true,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: LITE_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(resolveTaskRoute(dualLocalLite, { task: "distill", trigger: "manual" })).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-capability-unsupported",
    });
    expect(
      resolveTaskRoute(dualLocalLite, { task: "style-analysis", trigger: "manual" }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-capability-unsupported",
    });
  });

  it("严格零降级：双开时云端未配 Key 即便本地就绪，前台写作也阻断在云端", () => {
    const dualCloudIncomplete = makeSettings({
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "" },
      },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    for (const task of ["editing", "continuation", "unified-edit"] as const) {
      expect(resolveTaskRoute(dualCloudIncomplete, { task, trigger: "manual" })).toMatchObject({
        ok: false,
        target: "cloud",
        reasonCode: "cloud-endpoint-incomplete",
        message: "请先配置 API Key。",
      });
    }

    const missingModel = makeSettings({
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: "https://api.openai.com/v1", model: "", apiKey: "sk" },
      },
    });
    expect(
      resolveTaskRoute(missingModel, { task: "continuation", trigger: "manual" }),
    ).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "cloud-endpoint-incomplete",
      message: "请先配置 AI 模型名称。",
    });

    const missingUrl = makeSettings({
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: "", model: "gpt-4o", apiKey: "sk" },
      },
    });
    expect(resolveTaskRoute(missingUrl, { task: "continuation", trigger: "manual" })).toMatchObject(
      {
        ok: false,
        target: "cloud",
        reasonCode: "cloud-endpoint-incomplete",
        message: "请先配置 AI Endpoint。",
      },
    );
  });

  it("style-analysis 仅在本地开启、风格学习开启、模型就绪且能力支持时放行", () => {
    const styleOff = makeSettings({
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
      styleLearning: { ...DEFAULT_STYLE_LEARNING_SETTINGS, enabled: false },
    });
    expect(resolveTaskRoute(styleOff, { task: "style-analysis", trigger: "manual" })).toMatchObject(
      {
        ok: false,
        target: "local",
        reasonCode: "feature-disabled",
      },
    );

    expect(
      resolveTaskRoute(localOnly, {
        task: "style-analysis",
        trigger: "manual",
        allowLocal: false,
      }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-unsupported",
    });
  });
});

describe("resolveTaskRoute: probe 连接测试语义", () => {
  it("probe 不受 features / backgroundProcessing 门控，且支持 targetOverride", () => {
    const noFeatures = makeSettings({
      cloudEnabled: true,
      features: { backgroundProcessing: false, continuation: false, editing: false },
    });
    expect(resolveTaskRoute(noFeatures, { task: "editing", trigger: "probe" })).toMatchObject({
      ok: true,
      target: "cloud",
    });

    const noFeaturesLocal = makeSettings({
      cloudEnabled: false,
      features: { backgroundProcessing: false, continuation: false, editing: false },
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(resolveTaskRoute(noFeaturesLocal, { task: "distill", trigger: "probe" })).toMatchObject({
      ok: true,
      target: "local",
    });
  });

  it("probe targetOverride 可显式探测指定端（即便该端开关未开启），但仍校验就绪度", () => {
    // 双开时强制探测本地
    expect(
      resolveTaskRoute(dual, { task: "editing", trigger: "probe", targetOverride: "local" }),
    ).toMatchObject({ ok: true, target: "local" });
    // 云端关闭但端点完整时仍可显式探测云端
    const cloudDisabledWithEndpoint = makeSettings({
      cloudEnabled: false,
      localModel: { ...DEFAULT_AI_SETTINGS.localModel, enabled: false },
    });
    expect(
      resolveTaskRoute(cloudDisabledWithEndpoint, {
        task: "editing",
        trigger: "probe",
        targetOverride: "cloud",
      }),
    ).toMatchObject({ ok: true, target: "cloud" });

    // 显式探测本地但模型未启用
    expect(
      resolveTaskRoute(cloudOnly, {
        task: "editing",
        trigger: "probe",
        targetOverride: "local",
      }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-model-unavailable",
    });

    // 显式探测本地但平台不支持本地
    const localAvailable = makeSettings({
      cloudEnabled: false,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
    });
    expect(
      resolveTaskRoute(localAvailable, {
        task: "editing",
        trigger: "probe",
        targetOverride: "local",
        allowLocal: false,
      }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-unsupported",
    });

    // 显式探测云端但端点缺 Key
    const cloudMissingKey = makeSettings({
      cloudEnabled: true,
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "" },
      },
    });
    expect(
      resolveTaskRoute(cloudMissingKey, {
        task: "editing",
        trigger: "probe",
        targetOverride: "cloud",
      }),
    ).toMatchObject({
      ok: false,
      target: "cloud",
      reasonCode: "cloud-endpoint-incomplete",
    });
  });
});

describe("resolveTaskRoute: 能力目录扩展与上下文策略", () => {
  it("未知新基座默认支持全部任务，自定义 catalog 可收紧或声明能力", () => {
    const futureLocal = makeSettings({
      cloudEnabled: false,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: "future-base-v9",
        status: "available",
      },
    });
    expect(resolveTaskRoute(futureLocal, { task: "distill", trigger: "manual" })).toMatchObject({
      ok: true,
      target: "local",
    });
    expect(
      resolveTaskRoute(futureLocal, { task: "style-analysis", trigger: "manual" }),
    ).toMatchObject({ ok: true, target: "local" });

    const catalog: readonly AiLocalModelDescriptor[] = [
      {
        id: "future-base-v9",
        tier: "standard",
        displayName: "Future Base",
        parameterSize: "4B",
        downloadSizeBytes: 1,
        recommendedMemoryGb: 8,
        description: "自定义目录",
        isAvailable: true,
        capabilities: ["editing", "continuation", "unified-edit"],
      },
    ];
    expect(
      resolveTaskRoute(futureLocal, {
        task: "editing",
        trigger: "manual",
        localModelCatalog: catalog,
      }),
    ).toMatchObject({ ok: true, target: "local" });
    expect(
      resolveTaskRoute(futureLocal, {
        task: "distill",
        trigger: "manual",
        localModelCatalog: catalog,
      }),
    ).toMatchObject({
      ok: false,
      target: "local",
      reasonCode: "local-capability-unsupported",
    });

    const distillCapableCatalog: readonly AiLocalModelDescriptor[] = [
      { ...catalog[0]!, capabilities: ["distill"] },
    ];
    expect(
      resolveTaskRoute(futureLocal, {
        task: "distill",
        trigger: "automatic",
        localModelCatalog: distillCapableCatalog,
      }),
    ).toMatchObject({ ok: true, target: "local" });
  });

  it("includeStyleProfile 仅在本地开启、风格学习开启且平台允许本地时为 true", () => {
    expect(resolveTaskRoute(dual, { task: "editing", trigger: "manual" })).toMatchObject({
      ok: true,
      includeDocumentContext: true,
      includeStyleProfile: true,
    });

    const dualStyleOff = makeSettings({
      cloudEnabled: true,
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "available",
      },
      styleLearning: { ...DEFAULT_STYLE_LEARNING_SETTINGS, enabled: false },
    });
    expect(resolveTaskRoute(dualStyleOff, { task: "editing", trigger: "manual" })).toMatchObject({
      ok: true,
      includeStyleProfile: false,
    });

    expect(
      resolveTaskRoute(dual, { task: "editing", trigger: "manual", allowLocal: false }),
    ).toMatchObject({ ok: true, target: "cloud", includeStyleProfile: false });
  });
});
