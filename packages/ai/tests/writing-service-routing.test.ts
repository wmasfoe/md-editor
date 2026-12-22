import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_SETTINGS,
  LITE_LOCAL_MODEL_ID,
  STANDARD_LOCAL_MODEL_ID,
  DocumentContextManager,
  createAiWritingService,
  type AiContextSnapshot,
  type AiSettings,
  type LocalInferenceRequest,
} from "../src/index.ts";

const markdown = `# 长文档\n\n${"这是一段足够长的正文内容，用于触发文档提炼流程。".repeat(4)}`;

const snapshot: AiContextSnapshot = {
  before: "今天天气很好，",
  after: "",
  selectedText: "",
  mode: "wysiwyg",
  document: { filePath: "/notes/routing-test.md" },
};

function cloudSettings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    ...DEFAULT_AI_SETTINGS,
    cloudEnabled: true,
    provider: "openai",
    features: { backgroundProcessing: false, continuation: true, editing: true },
    endpoints: {
      ...DEFAULT_AI_SETTINGS.endpoints,
      openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "sk-test" },
    },
    localModel: {
      ...DEFAULT_AI_SETTINGS.localModel,
      enabled: true,
      modelId: STANDARD_LOCAL_MODEL_ID,
      status: "available",
    },
    ...overrides,
  };
}

function cloudFetch(text = "然后我们继续写完。") {
  const bodies: string[] = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies, spy: fetchImpl as unknown as ReturnType<typeof vi.fn> };
}

function localBridgeSpy(output = "本地模型提炼主题") {
  const requests: LocalInferenceRequest[] = [];
  const bridge = vi.fn(async (request: LocalInferenceRequest) => {
    requests.push(request);
    return output;
  });
  return { bridge, requests };
}

describe("AiWritingService: 四态路由零降级与混合上下文", () => {
  it("双开但本地模型未下载时：distillDocument 阻断，scheduleDistillation 回退确定性提取，云端零调用", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch();
    const { bridge, requests: localRequests } = localBridgeSpy();
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
      documentContext: new DocumentContextManager(),
    });
    const settings = cloudSettings({
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: STANDARD_LOCAL_MODEL_ID,
        status: "not-downloaded",
      },
    });

    await expect(service.distillDocument(settings, { markdown })).rejects.toThrow(
      "本地模型尚未下载，当前还不能使用 AI。",
    );
    const scheduled = await service.scheduleDistillation("/docs/missing.md", markdown, {
      settings,
      title: "未下载文档",
    });
    expect(scheduled.isDistilled).toBe(false);
    expect(scheduled.title).toBe("未下载文档");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(localRequests).toHaveLength(0);
  });

  it("双开但本地为 Lite（不支持 distill）时：提炼被阻断且不回退云端调用", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch();
    const { bridge, requests: localRequests } = localBridgeSpy();
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
      documentContext: new DocumentContextManager(),
    });
    const settings = cloudSettings({
      localModel: {
        ...DEFAULT_AI_SETTINGS.localModel,
        enabled: true,
        modelId: LITE_LOCAL_MODEL_ID,
        status: "available",
      },
    });

    await expect(service.distillDocument(settings, { markdown })).rejects.toThrow(
      "当前本地模型不支持该任务",
    );
    const scheduled = await service.scheduleDistillation("/docs/lite.md", markdown, {
      settings,
    });
    expect(scheduled.isDistilled).toBe(false);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(localRequests).toHaveLength(0);
  });

  it("双开但云端未配 Key 时：前台写作阻断在云端，本地桥接零调用", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch();
    const { bridge, requests: localRequests } = localBridgeSpy();
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
    });
    const settings = cloudSettings({
      endpoints: {
        ...DEFAULT_AI_SETTINGS.endpoints,
        openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o", apiKey: "" },
      },
    });

    await expect(service.continueWriting(settings, snapshot)).rejects.toThrow("请先配置 API Key。");
    await expect(service.fixGrammar(settings, snapshot)).rejects.toThrow("请先配置 API Key。");
    await expect(service.predictUnifiedEdit(settings, snapshot)).rejects.toThrow(
      "请先配置 API Key。",
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(localRequests).toHaveLength(0);
  });

  it("双开时前台写作走云端，并附带本地提炼的 documentContext", async () => {
    const { fetchImpl, bodies, spy: fetchSpy } = cloudFetch("继续写完的句子。");
    const { bridge, requests: localRequests } = localBridgeSpy();
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
    });
    const settings = cloudSettings();

    const result = await service.continueWriting(settings, snapshot, {
      documentContext: {
        title: "本地提炼标题",
        outline: ["1. 本地提炼大纲"],
        topic: "本地提炼主题",
        isDistilled: true,
      },
    });
    expect(result.hasContinuation).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(localRequests).toHaveLength(0);
    const body = bodies[0]!;
    expect(body).toContain("本地提炼主题");
    expect(body).toContain("[Document Context]");
  });

  it("双开且本地 Standard 就绪时：automatic 文档提炼走本地，无需 backgroundProcessing 且云端零调用", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch();
    const { bridge, requests: localRequests } = localBridgeSpy("本地提炼完成的主题");
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
      documentContext: new DocumentContextManager(),
    });
    const settings = cloudSettings(); // backgroundProcessing: false

    const result = await service.scheduleDistillation("/docs/local-ready.md", markdown, {
      settings,
    });
    expect(result.isDistilled).toBe(true);
    expect(result.topic).toBe("本地提炼完成的主题");
    expect(localRequests).toHaveLength(1);
    expect(localRequests[0]?.task).toBe("distill");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("automatic 云端前台写作受 backgroundProcessing 门控，manual 不受限", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch("自动续写结果。");
    const { bridge } = localBridgeSpy();
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
    });
    const settings = cloudSettings(); // backgroundProcessing false

    await expect(
      service.continueWriting(settings, snapshot, { trigger: "automatic" }),
    ).rejects.toThrow("请先在设置中开启后台处理功能。");
    await expect(service.fixGrammar(settings, snapshot, { trigger: "automatic" })).rejects.toThrow(
      "请先在设置中开启后台处理功能。",
    );
    await expect(
      service.predictUnifiedEdit(settings, snapshot, { trigger: "automatic" }),
    ).rejects.toThrow("请先在设置中开启后台处理功能。");
    expect(fetchSpy).not.toHaveBeenCalled();

    const manual = await service.continueWriting(settings, snapshot, { trigger: "manual" });
    expect(manual.hasContinuation).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("testConnection 使用 probe：忽略功能开关，并支持 targetOverride 指定探测端", async () => {
    const { fetchImpl, spy: fetchSpy } = cloudFetch("OK");
    const { bridge, requests: localRequests } = localBridgeSpy("OK");
    const service = createAiWritingService({
      allowLocal: true,
      localBridge: bridge,
      fetchImpl,
    });
    const noFeatures = cloudSettings({
      features: { backgroundProcessing: false, continuation: false, editing: false },
    });

    const cloudRes = await service.testConnection(noFeatures);
    expect(cloudRes.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const localRes = await service.testConnection(noFeatures, { targetOverride: "local" });
    expect(localRes.ok).toBe(true);
    expect(localRequests).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1); // 探测本地不再发云端请求
  });
});
