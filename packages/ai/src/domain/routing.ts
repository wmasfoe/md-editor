/**
 * @file domain/routing.ts
 * @module @md-editor/ai
 * @description
 * 四态承诺路由器：先按双开关承诺选定唯一执行端，再校验功能开关与就绪度。
 *
 * 铁律：
 * - 绝不允许静默跨端降级（云端未就绪绝不偷偷改走本地，本地不支持/未下载绝不回退云端）；
 * - 前台写作优先云端（双开时云端为主笔），文档提炼优先本地（本地不出本机且无需后台授权）；
 * - 写作画像强依赖本地模型开启，纯云端配置永远不携带画像。
 */

import { localModelSupportsTask } from "./local-capabilities.ts";
import { isLoopbackHttpEndpoint } from "./settings.ts";
import type { AiLocalModelDescriptor, AiSettings, AiTaskKind } from "./types.ts";

export type AiTaskTrigger = "manual" | "automatic" | "probe";
export type AiRouteTarget = "cloud" | "local";

export type AiRouteBlockReason =
  | "ai-disabled"
  | "feature-disabled"
  | "background-disabled"
  | "local-unsupported"
  | "local-model-unavailable"
  | "local-capability-unsupported"
  | "cloud-endpoint-incomplete";

export interface AiTaskRouteRequest {
  readonly task: AiTaskKind;
  readonly trigger: AiTaskTrigger;
  /** 仅连接测试（probe）使用的显式目标覆盖 */
  readonly targetOverride?: AiRouteTarget;
  readonly allowLocal?: boolean;
  readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
}

export type AiTaskRouteResult =
  | {
      readonly ok: true;
      readonly target: AiRouteTarget;
      readonly includeDocumentContext: boolean;
      readonly includeStyleProfile: boolean;
    }
  | {
      readonly ok: false;
      readonly target: AiRouteTarget | "none";
      readonly reasonCode: AiRouteBlockReason;
      readonly message: string;
    };

type RoutedTaskKind = "editing" | "continuation" | "unified-edit" | "distill" | "style-analysis";

const MESSAGE_AI_DISABLED = "请先在设置中开启 AI 功能。";
const MESSAGE_FEATURE_CONTINUATION = "请先在设置中开启 AI 续写功能。";
const MESSAGE_FEATURE_EDITING = "请先在设置中开启语法标点修复功能。";
const MESSAGE_FEATURE_EITHER = "请先开启 AI 续写或语法标点修复。";
const MESSAGE_BACKGROUND_DISABLED = "请先在设置中开启后台处理功能。";
const MESSAGE_STYLE_LEARNING_DISABLED = "请先在设置中开启写作风格学习。";
const MESSAGE_LOCAL_UNSUPPORTED =
  "当前运行环境不支持离线本地模型，请切换至云端协议或使用原生桌面端。";
const MESSAGE_LOCAL_NOT_ENABLED = "请先在设置中启用本地模型。";
const MESSAGE_LOCAL_NOT_AVAILABLE = "本地模型尚未下载，当前还不能使用 AI。";
const MESSAGE_ENDPOINT_MISSING_URL = "请先配置 AI Endpoint。";
const MESSAGE_ENDPOINT_MISSING_MODEL = "请先配置 AI 模型名称。";
const MESSAGE_ENDPOINT_MISSING_KEY = "请先配置 API Key。";

function fail(
  target: AiRouteTarget | "none",
  reasonCode: AiRouteBlockReason,
  message: string,
): AiTaskRouteResult {
  return { ok: false, target, reasonCode, message };
}

function normalizeRoutedTask(task: AiTaskKind): RoutedTaskKind {
  if (task === "gec") return "editing";
  if (task === "completion") return "continuation";
  if (
    task === "editing" ||
    task === "continuation" ||
    task === "unified-edit" ||
    task === "distill" ||
    task === "style-analysis"
  ) {
    return task;
  }
  // 未来新增任务时默认按统一编辑能力处理，避免静默走错路由。
  return "unified-edit";
}

/**
 * 校验云端协议槽位是否完整可用；返回具体缺失字段提示，就绪返回 null。
 */
function cloudEndpointReadinessMessage(settings: AiSettings): string | null {
  const endpoint = settings.endpoints[settings.provider];
  if (!endpoint) {
    return MESSAGE_ENDPOINT_MISSING_URL;
  }
  const baseUrl = endpoint.baseUrl.trim();
  if (!baseUrl) {
    return MESSAGE_ENDPOINT_MISSING_URL;
  }
  if (!endpoint.model.trim()) {
    return MESSAGE_ENDPOINT_MISSING_MODEL;
  }
  if (!endpoint.apiKey.trim() && !isLoopbackHttpEndpoint(baseUrl)) {
    return MESSAGE_ENDPOINT_MISSING_KEY;
  }
  return null;
}

function localCapabilityMessage(task: RoutedTaskKind): string {
  return `当前本地模型不支持该任务 (${task})，请切换至更高档位模型。`;
}

function checkLocalProbeReadiness(
  settings: AiSettings,
  allowLocal: boolean,
): AiTaskRouteResult | null {
  if (!allowLocal) {
    return fail("local", "local-unsupported", MESSAGE_LOCAL_UNSUPPORTED);
  }
  if (!settings.localModel.enabled) {
    return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_ENABLED);
  }
  if (settings.localModel.status !== "available") {
    return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_AVAILABLE);
  }
  return null;
}

function resolveProbeRoute(
  settings: AiSettings,
  request: AiTaskRouteRequest,
  allowLocal: boolean,
): AiTaskRouteResult {
  let target: AiRouteTarget;
  if (request.targetOverride === "cloud" || request.targetOverride === "local") {
    target = request.targetOverride;
  } else if (settings.cloudEnabled) {
    target = "cloud";
  } else if (allowLocal && settings.localModel.enabled) {
    target = "local";
  } else {
    return fail("none", "ai-disabled", MESSAGE_AI_DISABLED);
  }

  if (target === "cloud") {
    const readiness = cloudEndpointReadinessMessage(settings);
    if (readiness) {
      return fail("cloud", "cloud-endpoint-incomplete", readiness);
    }
    return {
      ok: true,
      target: "cloud",
      includeDocumentContext: false,
      includeStyleProfile: false,
    };
  }

  const localFailure = checkLocalProbeReadiness(settings, allowLocal);
  if (localFailure) {
    return localFailure;
  }
  return {
    ok: true,
    target: "local",
    includeDocumentContext: false,
    includeStyleProfile: false,
  };
}

function resolveForegroundRoute(
  settings: AiSettings,
  task: Exclude<RoutedTaskKind, "distill" | "style-analysis">,
  trigger: AiTaskTrigger,
  request: AiTaskRouteRequest,
  allowLocal: boolean,
): AiTaskRouteResult {
  // 1. 先按双开关承诺选定执行端（双开前台优先云端）
  let target: AiRouteTarget;
  if (settings.cloudEnabled) {
    target = "cloud";
  } else if (allowLocal && settings.localModel.enabled) {
    target = "local";
  } else {
    return fail("none", "ai-disabled", MESSAGE_AI_DISABLED);
  }

  // 2. 检查功能开关（手动触发不受 backgroundProcessing 限制）
  if (task === "editing" && !settings.features.editing) {
    return fail(target, "feature-disabled", MESSAGE_FEATURE_EDITING);
  }
  if (task === "continuation" && !settings.features.continuation) {
    return fail(target, "feature-disabled", MESSAGE_FEATURE_CONTINUATION);
  }
  if (task === "unified-edit" && !settings.features.editing && !settings.features.continuation) {
    return fail(target, "feature-disabled", MESSAGE_FEATURE_EITHER);
  }
  if (trigger === "automatic" && !settings.features.backgroundProcessing) {
    return fail(target, "background-disabled", MESSAGE_BACKGROUND_DISABLED);
  }

  // 3. 检查所选端就绪度：失败直接阻断，绝不切换另一端
  if (target === "cloud") {
    const readiness = cloudEndpointReadinessMessage(settings);
    if (readiness) {
      return fail("cloud", "cloud-endpoint-incomplete", readiness);
    }
  } else {
    if (!allowLocal) {
      return fail("local", "local-unsupported", MESSAGE_LOCAL_UNSUPPORTED);
    }
    if (!settings.localModel.enabled) {
      return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_ENABLED);
    }
    if (settings.localModel.status !== "available") {
      return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_AVAILABLE);
    }
    if (!localModelSupportsTask(settings.localModel.modelId, task, request.localModelCatalog)) {
      return fail("local", "local-capability-unsupported", localCapabilityMessage(task));
    }
  }

  return {
    ok: true,
    target,
    // 双开混合模式下允许把本地提炼的 documentContext 直接作为云端写作辅助上下文
    includeDocumentContext: true,
    includeStyleProfile: Boolean(
      allowLocal && settings.localModel.enabled && settings.styleLearning.enabled,
    ),
  };
}

function resolveDistillRoute(
  settings: AiSettings,
  trigger: AiTaskTrigger,
  request: AiTaskRouteRequest,
  allowLocal: boolean,
): AiTaskRouteResult {
  // 1. 先选端：文档提炼本地优先（不出本机）；本地未开启时才看云端
  let target: AiRouteTarget;
  if (allowLocal && settings.localModel.enabled) {
    target = "local";
  } else if (settings.cloudEnabled) {
    target = "cloud";
  } else {
    return fail("none", "ai-disabled", MESSAGE_AI_DISABLED);
  }

  // 2. 就绪度与触发门控：本地提炼无需 backgroundProcessing 授权，未就绪绝不回退云端
  if (target === "local") {
    if (settings.localModel.status !== "available") {
      return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_AVAILABLE);
    }
    if (
      !localModelSupportsTask(settings.localModel.modelId, "distill", request.localModelCatalog)
    ) {
      return fail("local", "local-capability-unsupported", localCapabilityMessage("distill"));
    }
    return {
      ok: true,
      target: "local",
      includeDocumentContext: false,
      includeStyleProfile: false,
    };
  }

  if (trigger === "automatic" && !settings.features.backgroundProcessing) {
    return fail("cloud", "background-disabled", MESSAGE_BACKGROUND_DISABLED);
  }
  const readiness = cloudEndpointReadinessMessage(settings);
  if (readiness) {
    return fail("cloud", "cloud-endpoint-incomplete", readiness);
  }
  return {
    ok: true,
    target: "cloud",
    includeDocumentContext: false,
    includeStyleProfile: false,
  };
}

function resolveStyleAnalysisRoute(
  settings: AiSettings,
  request: AiTaskRouteRequest,
  allowLocal: boolean,
): AiTaskRouteResult {
  if (!settings.cloudEnabled && !settings.localModel.enabled) {
    return fail("none", "ai-disabled", MESSAGE_AI_DISABLED);
  }
  if (!allowLocal) {
    return fail("local", "local-unsupported", MESSAGE_LOCAL_UNSUPPORTED);
  }
  if (!settings.localModel.enabled) {
    return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_ENABLED);
  }
  if (!settings.styleLearning.enabled) {
    return fail("local", "feature-disabled", MESSAGE_STYLE_LEARNING_DISABLED);
  }
  if (settings.localModel.status !== "available") {
    return fail("local", "local-model-unavailable", MESSAGE_LOCAL_NOT_AVAILABLE);
  }
  if (
    !localModelSupportsTask(
      settings.localModel.modelId,
      "style-analysis",
      request.localModelCatalog,
    )
  ) {
    return fail("local", "local-capability-unsupported", localCapabilityMessage("style-analysis"));
  }
  return {
    ok: true,
    target: "local",
    includeDocumentContext: false,
    includeStyleProfile: false,
  };
}

/**
 * 解析一次 AI 任务请求的唯一执行端与上下文策略。
 *
 * @param settings 归一化后的 AI 设置
 * @param request 任务、触发方式与可选能力目录
 */
export function resolveTaskRoute(
  settings: AiSettings,
  request: AiTaskRouteRequest,
): AiTaskRouteResult {
  const allowLocal = request.allowLocal !== false;
  const task = normalizeRoutedTask(request.task);

  if (request.trigger === "probe") {
    return resolveProbeRoute(settings, request, allowLocal);
  }
  if (task === "distill") {
    return resolveDistillRoute(settings, request.trigger, request, allowLocal);
  }
  if (task === "style-analysis") {
    return resolveStyleAnalysisRoute(settings, request, allowLocal);
  }
  return resolveForegroundRoute(settings, task, request.trigger, request, allowLocal);
}

export interface AiCompletionReadinessOptions {
  readonly allowLocal?: boolean;
  readonly trigger?: AiTaskTrigger;
  readonly targetOverride?: AiRouteTarget;
  readonly localModelCatalog?: readonly AiLocalModelDescriptor[];
}

/**
 * 兼容旧调用方的就绪度查询包装器：内部直接委托 {@link resolveTaskRoute}。
 *
 * @returns 若被阻断返回用户友好提示文案；就绪则返回 `null`。
 */
export function getAiCompletionReadiness(
  settings: AiSettings,
  intent: "continuation" | "editing" | "both" | "distill" = "both",
  options: AiCompletionReadinessOptions = {},
): string | null {
  const task: AiTaskKind =
    intent === "continuation"
      ? "continuation"
      : intent === "editing"
        ? "editing"
        : intent === "distill"
          ? "distill"
          : "unified-edit";
  const route = resolveTaskRoute(settings, {
    task,
    trigger: options.trigger ?? "manual",
    targetOverride: options.targetOverride,
    allowLocal: options.allowLocal,
    localModelCatalog: options.localModelCatalog,
  });
  return route.ok ? null : route.message;
}
