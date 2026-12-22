/**
 * @file domain/local-capabilities.ts
 * @module @md-editor/ai
 * @description
 * 端侧本地模型能力矩阵解析器（Capability Catalog 驱动，避免在业务层写死模型 ID）。
 *
 * 解析优先级：
 * 1. 调用方显式传入的 `catalog`（未来新基座 / 运行时下发目录）中同 ID 且声明了 `capabilities` 的条目；
 * 2. 内置 `BUILTIN_LOCAL_MODELS` 目录声明；
 * 3. 未知新模型默认视为支持完整任务集，避免升级基座后被旧版路由误阻断；
 *    但命中 `isLiteLocalModel` 的轻量模型按 Lite 能力集处理。
 */

import {
  BUILTIN_LOCAL_MODELS,
  FULL_LOCAL_MODEL_CAPABILITIES,
  LITE_LOCAL_MODEL_CAPABILITIES,
  isLiteLocalModel,
} from "./settings.ts";
import type { AiLocalModelDescriptor, AiTaskKind } from "./types.ts";

/** 本地模型能力解析器契约（便于宿主注入自定义目录或未来远端能力清单） */
export interface LocalModelCapabilityResolver {
  /** 解析指定模型 ID 支持的任务能力列表 */
  resolveLocalModelCapabilities(
    modelId: string,
    catalog?: readonly AiLocalModelDescriptor[],
  ): readonly AiTaskKind[];
  /** 判断指定模型是否支持某一任务 */
  localModelSupportsTask(
    modelId: string,
    task: AiTaskKind,
    catalog?: readonly AiLocalModelDescriptor[],
  ): boolean;
}

/**
 * 将历史运行时任务别名（`gec` / `completion`）折叠为能力矩阵使用的规范任务名。
 */
export function normalizeCapabilityTaskKind(task: AiTaskKind): AiTaskKind {
  if (task === "gec") {
    return "editing";
  }
  if (task === "completion") {
    return "continuation";
  }
  return task;
}

/**
 * 解析指定本地模型的能力矩阵。
 */
export function resolveLocalModelCapabilities(
  modelId: string,
  catalog?: readonly AiLocalModelDescriptor[],
): readonly AiTaskKind[] {
  const normalizedId = modelId.trim();

  // 1. 显式目录优先（允许宿主为未来新基座声明能力）
  const catalogEntry = catalog?.find((descriptor) => descriptor.id.trim() === normalizedId);
  if (catalogEntry?.capabilities !== undefined) {
    return catalogEntry.capabilities;
  }

  // 2. 回退内置目录
  const builtinEntry = BUILTIN_LOCAL_MODELS.find(
    (descriptor) => descriptor.id.trim() === normalizedId,
  );
  if (builtinEntry?.capabilities !== undefined) {
    return builtinEntry.capabilities;
  }

  // 3. 命中轻量模型标识时按 Lite 能力集处理，其余未知新模型默认完整支持
  if (isLiteLocalModel(normalizedId)) {
    return LITE_LOCAL_MODEL_CAPABILITIES;
  }
  return FULL_LOCAL_MODEL_CAPABILITIES;
}

/**
 * 判断指定本地模型是否支持某一任务。
 */
export function localModelSupportsTask(
  modelId: string,
  task: AiTaskKind,
  catalog?: readonly AiLocalModelDescriptor[],
): boolean {
  const capabilities = resolveLocalModelCapabilities(modelId, catalog);
  const normalizedTask = normalizeCapabilityTaskKind(task);
  return capabilities.includes(normalizedTask) || capabilities.includes(task);
}

/** 默认本地能力解析器实现（与独立函数共享同一逻辑） */
export const defaultLocalModelCapabilityResolver: LocalModelCapabilityResolver = {
  resolveLocalModelCapabilities,
  localModelSupportsTask,
};
