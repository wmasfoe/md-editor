/**
 * @file ai-destination-change.ts
 * @description 保存 AI 设置前的「后台任务首度切往云端」检测（纯函数，便于单测）。
 *
 * 仅当已保存配置开启了 `backgroundProcessing`，且本次保存让自动停笔建议
 * （`unified-edit`）或自动文档提炼（`distill`）首次从非云端目标变为云端目标，
 * 且云端端点经四态路由器确认就绪时，才需要用户确认。
 */

import { resolveTaskRoute, type AiSettings } from "@md-editor/ai";

export interface BackgroundDestinationChange {
  /** 云端端点 origin（用于确认框文案）。 */
  readonly origin: string;
}

function automaticRouteTargetsCloud(
  settings: AiSettings,
  task: "unified-edit" | "distill",
): boolean {
  const route = resolveTaskRoute(settings, {
    task,
    trigger: "automatic",
    allowLocal: true,
  });
  return route.ok && route.target === "cloud";
}

export function resolveCloudEndpointOrigin(settings: AiSettings): string {
  const baseUrl = settings.endpoints[settings.provider]?.baseUrl?.trim() ?? "";
  if (!baseUrl) return settings.provider;
  try {
    return new URL(baseUrl).origin;
  } catch {
    return baseUrl;
  }
}

export function resolveBackgroundDestinationChange(
  previous: AiSettings,
  next: AiSettings,
): BackgroundDestinationChange | null {
  if (!previous.features.backgroundProcessing || !next.features.backgroundProcessing) {
    return null;
  }
  // 纯净函数重复计算：调用方可能传入未经 normalize 的草稿，统一按新契约读取路由。
  const tasks = ["unified-edit", "distill"] as const;
  const cloudNewlyTakesOver = tasks.some(
    (task) => !automaticRouteTargetsCloud(previous, task) && automaticRouteTargetsCloud(next, task),
  );
  if (!cloudNewlyTakesOver) return null;
  return { origin: resolveCloudEndpointOrigin(next) };
}
