/**
 * @file style/gate.ts
 * @module @md-editor/ai/style
 * @description
 * 画像闸门：决定一次写作请求能否附带画像。
 *
 * 闸门依据宿主传入的设置、合并画像与本次请求的执行端判断：
 * - 写作画像强依赖本地学习能力：本地模型未启用或风格学习关闭时一律禁止附带画像，
 *   纯云端配置即使残留旧 `cloudConsent` 也绝不外发历史写作偏好；
 * - 执行端为云端时校验绑定到 provider + 服务地址 origin 的云端授权；
 * - 执行端为本地时按能力矩阵校验模型是否支持 `style-analysis`（Lite 不支持）。
 */

import { localModelSupportsTask } from "../domain/local-capabilities.ts";
import { resolveTaskRoute, type AiRouteTarget } from "../domain/routing.ts";
import type { AiSettings, AiStyleLearningSettings } from "../domain/types.ts";
import type { MergedStyleProfile } from "./types.ts";

export type StyleGateDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "disabled" | "empty" | "lite-model" | "cloud-consent-required";
    };

/** 当前云端端点的授权范围：provider + 服务地址的 origin */
export function styleCloudScope(settings: AiSettings): { provider: string; origin: string } {
  const endpoint = settings.endpoints[settings.provider];
  return { provider: settings.provider, origin: originOf(endpoint?.baseUrl ?? "") };
}

export function evaluateStyleGate(
  settings: AiSettings,
  styleLearning: AiStyleLearningSettings,
  profile: MergedStyleProfile | undefined,
  target?: AiRouteTarget,
): StyleGateDecision {
  // 画像由本地模型学习并维护；本地未开启时无论写作走哪一端都绝不允许附带。
  if (!settings.localModel.enabled || !styleLearning.enabled) {
    return { allowed: false, reason: "disabled" };
  }
  if (!profile || profile.rules.length === 0) {
    return { allowed: false, reason: "empty" };
  }

  const resolvedTarget = target ?? deriveRouteTarget(settings);
  if (resolvedTarget === "local") {
    // 本地请求必须由支持 style-analysis 的模型承载；Lite 的 FIM 续写与 GEC 没有可靠指令注入位置。
    return localModelSupportsTask(settings.localModel.modelId, "style-analysis")
      ? { allowed: true }
      : { allowed: false, reason: "lite-model" };
  }

  const scope = styleCloudScope(settings);
  const consent = styleLearning.cloudConsent;
  const consented =
    consent !== null && consent.provider === scope.provider && consent.origin === scope.origin;
  return consented ? { allowed: true } : { allowed: false, reason: "cloud-consent-required" };
}

/** 通过闸门时返回画像本身，否则返回 undefined */
export function gateStyleProfile(
  settings: AiSettings,
  styleLearning: AiStyleLearningSettings,
  profile: MergedStyleProfile | undefined,
  target?: AiRouteTarget,
): MergedStyleProfile | undefined {
  return evaluateStyleGate(settings, styleLearning, profile, target).allowed ? profile : undefined;
}

/**
 * 未显式传入执行端时按四态路由器推导（前台写作默认目标），保证旧调用向后兼容。
 */
function deriveRouteTarget(settings: AiSettings): AiRouteTarget {
  const route = resolveTaskRoute(settings, { task: "continuation", trigger: "manual" });
  if (route.target === "cloud" || route.target === "local") {
    return route.target;
  }
  return settings.cloudEnabled ? "cloud" : "local";
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.trim();
  }
}
