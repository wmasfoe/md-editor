/**
 * @file adapters/client-factory.ts
 * @module @md-editor/ai
 * @description
 * `ModelClient` 适配器工厂：根据请求目标端（云端 / 本地）与云端 Provider 注册表动态装配客户端。
 */

import type { LocalInferenceBridge, ModelClient } from "../domain/model-client.ts";
import type { AiProtocolEndpointSettings, AiSettings } from "../domain/types.ts";
import { LocalSlmClient } from "./local-slm-client.ts";
import { defaultCloudProviderRegistry } from "./provider-registry.ts";
import type { CloudProviderRegistry } from "./provider-registry.ts";

export interface ModelClientFactoryDeps {
  readonly fetchImpl?: typeof fetch;
  readonly localBridge?: LocalInferenceBridge;
}

export interface CreateModelClientDeps extends ModelClientFactoryDeps {
  /** 路由器承诺的目标端；缺省时兼容旧调用按双开关推断 */
  readonly target?: "cloud" | "local";
  /** 可选自定义 Provider 注册表（默认使用全局单例） */
  readonly registry?: CloudProviderRegistry;
}

/**
 * 根据全局 `AiSettings` 与目标端创建解耦的 `ModelClient` 实例。
 */
export function createModelClient(
  settings: AiSettings,
  deps: CreateModelClientDeps = {},
): ModelClient {
  const target =
    deps.target === "local" ||
    (deps.target === undefined && !settings.cloudEnabled && settings.localModel.enabled)
      ? "local"
      : "cloud";

  if (target === "local") {
    if (!deps.localBridge) {
      throw new Error("当前平台未注入本地模型推理桥接器 (localBridge)。");
    }
    return new LocalSlmClient(settings.localModel.modelId, deps.localBridge);
  }

  const registry = deps.registry ?? defaultCloudProviderRegistry;
  const providerId = String(settings.provider);
  const descriptor = registry.get(providerId);
  if (!descriptor) {
    throw new Error(`未注册的云端 AI 提供商：${providerId}`);
  }
  // 自定义 Provider 的端点槽位通过字符串索引读取，缺失时回退描述符默认地址。
  const endpoint = (settings.endpoints as Readonly<Record<string, AiProtocolEndpointSettings>>)[
    providerId
  ] ?? {
    baseUrl: descriptor.defaultBaseUrl,
    model: "",
    apiKey: "",
  };
  return descriptor.createClient(endpoint, { fetchImpl: deps.fetchImpl });
}
