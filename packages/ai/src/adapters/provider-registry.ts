/**
 * @file adapters/provider-registry.ts
 * @module @md-editor/ai
 * @description
 * 云侧 Provider 注册表抽象：把"协议描述元数据 + 客户端构造"从工厂中解耦，
 * 便于未来在不动写作编排层的前提下接入新的云端 Provider 或分层 Harness 适配。
 */

import {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_GOOGLE_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
} from "../domain/settings.ts";
import type { AiProtocolEndpointSettings, AiProtocolId } from "../domain/types.ts";
import type { ModelClient } from "../domain/model-client.ts";
import { AnthropicClient } from "./anthropic-client.ts";
import { GoogleClient } from "./google-client.ts";
import { OpenAIClient } from "./openai-client.ts";

/** 云端 Provider 描述符：界面元数据 + 协议客户端构造器 */
export interface CloudProviderDescriptor {
  readonly id: AiProtocolId | (string & {});
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly defaultModelPlaceholder: string;
  readonly apiKeyPlaceholder: string;
  readonly createClient: (
    endpoint: AiProtocolEndpointSettings,
    deps?: { readonly fetchImpl?: typeof fetch },
  ) => ModelClient;
}

/**
 * 云端 Provider 注册表：支持运行时注册、按 ID 解析与枚举全部可用 Provider。
 */
export class CloudProviderRegistry {
  private readonly descriptors = new Map<string, CloudProviderDescriptor>();

  public constructor(initial: readonly CloudProviderDescriptor[] = []) {
    for (const descriptor of initial) {
      this.register(descriptor);
    }
  }

  /** 注册（或以同 ID 覆盖）一个云端 Provider 描述符 */
  public register(descriptor: CloudProviderDescriptor): void {
    this.descriptors.set(descriptor.id, descriptor);
  }

  /** 按 Provider ID 查找描述符 */
  public get(id: string): CloudProviderDescriptor | undefined {
    return this.descriptors.get(id);
  }

  /** 列出当前已注册的全部 Provider（按注册顺序） */
  public list(): readonly CloudProviderDescriptor[] {
    return Array.from(this.descriptors.values());
  }
}

/** 内置三大标准云端协议描述符 */
export const BUILTIN_CLOUD_PROVIDERS: readonly CloudProviderDescriptor[] = [
  {
    id: "openai",
    label: "OpenAI",
    defaultBaseUrl: DEFAULT_OPENAI_BASE_URL,
    defaultModelPlaceholder: "gpt-4.1-mini",
    apiKeyPlaceholder: "sk-...",
    createClient: (endpoint, deps) => new OpenAIClient(endpoint, { fetchImpl: deps?.fetchImpl }),
  },
  {
    id: "anthropic",
    label: "Anthropic",
    defaultBaseUrl: DEFAULT_ANTHROPIC_BASE_URL,
    defaultModelPlaceholder: "claude-sonnet-4-5",
    apiKeyPlaceholder: "sk-ant-...",
    createClient: (endpoint, deps) => new AnthropicClient(endpoint, { fetchImpl: deps?.fetchImpl }),
  },
  {
    id: "google",
    label: "Google Gemini",
    defaultBaseUrl: DEFAULT_GOOGLE_BASE_URL,
    defaultModelPlaceholder: "gemini-2.5-flash",
    apiKeyPlaceholder: "AIza...",
    createClient: (endpoint, deps) => new GoogleClient(endpoint, { fetchImpl: deps?.fetchImpl }),
  },
];

/** 默认全局云端 Provider 注册表单例 */
export const defaultCloudProviderRegistry = new CloudProviderRegistry(BUILTIN_CLOUD_PROVIDERS);
